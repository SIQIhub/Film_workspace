import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { syncGeneratedBibleAssets, type GeneratedBibleAsset } from '@/features/bible/bibleStore';
import type { BibleEntry } from '@/features/bible/types';
import { buildChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { selectAudioChannelMode } from '@/features/canvas/application/generation/channelAudioGeneration';
import { captureGenerationContext } from '@/features/canvas/application/generation/canvasMutations';
import { checkPublishedAssetFaces } from '@/features/canvas/application/generation/publishJobResults';
import { buildImageModelCatalog } from '@/features/canvas/application/modelCatalog';
import {
  runNodeAssetExtractSkill,
  runNodeShotVideoPromptsSkill,
  runNodeStoryboardScriptSkill,
} from '@/features/canvas/application/nodeSkillRunner';
import { buildVideoModelCatalog, resolveVideoModelConfig } from '@/features/canvas/application/videoModelCatalog';
import { requireAssetVisualReview } from '@/features/qa/application/assetVisualReview';
import { buildChannelAudioModelCatalog } from '@/features/channels/application/audioModelCatalog';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { openClipWorkspacePanel } from '@/features/clip/clipEvents';
import { getOscClipEditingHost } from '@/features/clip/application/oscClipEditingHost';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useSettingsStore } from '@/stores/settingsStore';

import {
  extractStyleNodeInfo, isStyleAnnotationNode,
  resolveStoryboardGridColumns,
  stripLegacyRoleMarkup,
} from './prompts/productionPrompts';

import { canvasCommandRegistry } from './canvasCommandService';
import { readContainerChildGenerationIds } from './canvasCommandContainers';
import { canvasNodeFactory } from './canvasServices';
import { CANVAS_COMMAND_VERSION } from '../domain/canvasCommands';
import {
  CANVAS_NODE_TYPES,
  isAudioNode,
  isAiAudioNode,
  isEmptySceneAsset,
  isExportImageNode,
  isGroupNode,
  isImageEditNode,
  isJsonCardNode,
  isPanoramaNode,
  isTextAnnotationNode,
  isUploadNode,
  isVideoNode,
  isAiVideoNode,
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeData,
} from '../domain/canvasNodes';
import { inspectCharacterGroup, resolveContainerKind } from '../domain/containerGroupInspector';
import { characterGraphReferences, isCharacterCard, refreshCharacterGraphReference } from '@/features/characters/application/characterGraphReferences';
import { resolveNodeDisplayName } from '../domain/nodeDisplay';
import { batchData } from '../siqi/batch/hostGraph';
import { buildStoryboardBatchTableData } from '../siqi/batch/hostStoryboardImport';
import { mapBatchStoryboardRows } from '../siqi/batch/hostStoryboard';
import { createStoryboardRow, type StoryboardRow } from '../siqi/batch/storyboard-model';

function workflowReferenceEdge(id: string, source: string, target: string): CanvasEdge {
  return {
    id, source, target, sourceHandle: 'source', targetHandle: 'target',
    type: 'disconnectableEdge', data: { provenance: 'reference' },
  };
}

function getWorkflowSource(sourceNodeId: string) {
  const state = useCanvasStore.getState();
  const sourceNode = state.nodes.find(node => node.id === sourceNodeId);
  if (!sourceNode) throw new Error('源节点不存在');
  const byId = new Map(state.nodes.map(node => [node.id, node]));
  return { state, sourceNode, byId };
}

function saveProjectSnapshot() {
  const state = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(state.nodes, state.edges, state.currentViewport, state.history);
}

const activeWorkflowStages = new Set<string>();
async function runWorkflowStage<T>(stage: string, sourceId: string, run: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([useProjectStore.getState().currentProjectId, stage, sourceId]);
  if (activeWorkflowStages.has(key)) throw new Error('该步骤正在执行，请等待原任务结束');
  activeWorkflowStages.add(key);
  try { return await run(); }
  finally { activeWorkflowStages.delete(key); }
}

function getAbsolutePos(node: CanvasNode, byId: Map<string, CanvasNode>): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

function getNodeBoxSize(node: CanvasNode): { width: number; height: number } {
  const style = node.style as { width?: unknown; height?: unknown } | undefined;
  return {
    width: node.measured?.width ?? node.width ?? (typeof style?.width === 'number' ? style.width : 340),
    height: node.measured?.height ?? node.height ?? (typeof style?.height === 'number' ? style.height : 240),
  };
}

function pickUsableChatModelId(preferredModelId?: string): string | null {
  const catalog = buildChatModelCatalog(getChannelCatalogProviders());
  if (preferredModelId) {
    const match = catalog.find((entry) => entry.id === preferredModelId && entry.usable);
    if (match) return match.id;
  }
  return catalog.find((entry) => entry.usable)?.id ?? null;
}

function pickTtsModelId(): string | undefined {
  return buildChannelAudioModelCatalog(useChannelStore.getState().channels)
    .find(model => model.usable && selectAudioChannelMode(model.modes, 'tts'))?.id;
}

/**
 * Automatically creates or updates a connected upstream `画风节点` (`textAnnotation` with `annotationKind: 'style'`)
 * when the user selects or changes `visualStyle` on a StoryboardScript node.
 */
export { extractStyleNodeInfo, isStyleAnnotationNode };

export function syncStoryboardVisualStyleNode(
  scriptNodeId: string,
  styleName: string,
  stylePromptOverride?: string,
  materialId?: string,
): string | null {
  const state = useCanvasStore.getState();
  const graph = prepareStoryboardVisualStyle(state, scriptNodeId, styleName, stylePromptOverride, materialId);
  if (!graph) return null;
  state.commitGraphTransaction({ ...graph, expectedRevision: state.revision, selectedNodeId: graph.nodes.length > state.nodes.length ? scriptNodeId : state.selectedNodeId });
  saveProjectSnapshot();
  return graph.styleNodeId;
}

export function prepareStoryboardVisualStyle(
  graph: { nodes: CanvasNode[]; edges: CanvasEdge[] },
  scriptNodeId: string,
  styleName: string,
  stylePromptOverride?: string,
  materialId?: string,
): { nodes: CanvasNode[]; edges: CanvasEdge[]; styleNodeId: string | null } | null {
  const trimmedName = styleName.trim();
  const scriptNode = graph.nodes.find((n) => n.id === scriptNodeId);
  if (!scriptNode) return null;

  if (!trimmedName) {
    return { nodes: graph.nodes.map(node => node.id === scriptNodeId ? { ...node, data: { ...node.data, visualStyle: '' } } : node), edges: graph.edges, styleNodeId: null };
  }

  const libMatch = useMaterialLibraryStore.getState().entries.find(
    entry => entry.enabled && entry.kind === 'style' && (materialId ? entry.id === materialId : entry.name === trimmedName),
  );
  const resolvedPrompt = (stylePromptOverride && stylePromptOverride.trim())
    || libMatch?.prompt
    || `画面风格设定：${trimmedName}。保持全片统一色调、光影质感、构图语言与材质风格。`;

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const existingStyleNode = graph.edges
    .filter((e) => e.target === scriptNodeId)
    .map((e) => byId.get(e.source))
    .find((n): n is CanvasNode => Boolean(n && isStyleAnnotationNode(n)));

  const styleData = {
    displayName: `画风 · ${trimmedName}`,
    annotationKind: 'style',
    visualStyleNode: true,
    visualStyleLabel: trimmedName,
    visualStyleMaterialId: libMatch?.id,
    visualStyleBoundPrompt: libMatch?.prompt,
    content: resolvedPrompt,
  };
  const styleNode = existingStyleNode
    ? { ...existingStyleNode, data: { ...existingStyleNode.data, ...styleData } }
    : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.textAnnotation, { x: scriptNode.position.x, y: scriptNode.position.y - 220 }, styleData);
  const nodes = graph.nodes.map((node) => {
    if (node.id === existingStyleNode?.id) return styleNode;
    if (node.id !== scriptNodeId) return node;
    const data = { ...node.data, visualStyle: trimmedName };
    if (!existingStyleNode && node.type === CANVAS_NODE_TYPES.batchTable && !node.data.batchTable) {
      return { ...node, data: { ...data, batchTable: { operation: 'creative', concurrency: 5,
        contentKind: 'storyboard', storyboardTitle: String(node.data.displayName || '分镜脚本'), globalPrompt: '',
        referenceColumns: [], textColumns: [], rows: [], storyboardRows: [] } } as CanvasNodeData };
    }
    return { ...node, data };
  });
  return {
    styleNodeId: styleNode.id,
    nodes: existingStyleNode ? nodes : [...nodes, styleNode],
    edges: existingStyleNode ? graph.edges : [
      ...graph.edges,
      workflowReferenceEdge(`e-style-${styleNode.id}-${scriptNodeId}`, styleNode.id, scriptNodeId),
    ],
  };
}

function resolveInheritedVisualStyle(
  candidateTargetIds: readonly string[],
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  fallbackStyle = '',
): { styleLabel: string; stylePrompt: string; styleNode?: CanvasNode } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const targetSet = new Set(candidateTargetIds.filter(Boolean));
  const styleNode = edges
    .filter((e) => targetSet.has(e.target))
    .map((e) => byId.get(e.source))
    .find((n): n is CanvasNode => Boolean(n && isStyleAnnotationNode(n)));

  if (styleNode) {
    const info = extractStyleNodeInfo(styleNode);
    return {
      styleLabel: info.styleLabel || fallbackStyle,
      stylePrompt: info.stylePrompt,
      styleNode,
    };
  }
  return {
    styleLabel: fallbackStyle,
    stylePrompt: fallbackStyle,
  };
}

export function collectUpstreamScriptContext(targetNodeId: string, nodes: CanvasNode[], edges: CanvasEdge[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incomingSources = edges
    .filter((edge) => edge.target === targetNodeId)
    .map((edge) => byId.get(edge.source))
    .filter((node): node is CanvasNode => Boolean(node));

  const texts: string[] = [];
  let detectedStyle = '';
  let detectedStylePrompt = '';
  const characters: Array<{ name: string; description: string }> = [];

  for (const src of incomingSources) {
    if (isStyleAnnotationNode(src)) {
      const info = extractStyleNodeInfo(src);
      detectedStyle = info.styleLabel;
      detectedStylePrompt = info.stylePrompt;
    } else if (isCharacterCard(src)) {
      if (src.data.enabled === false) continue;
      const text = characterGraphReferences(src).find(ref => ref.kind === 'text');
      if (text?.content) characters.push({ name: text.title, description: text.content });
    } else if (isTextAnnotationNode(src)) {
      const content = typeof src.data.content === 'string' ? src.data.content.trim() : '';
      if (content) texts.push(content);
    } else if (src.type === CANVAS_NODE_TYPES.aiText) {
      const textBody = (typeof src.data.content === 'string' && src.data.content.trim())
        || (typeof src.data.rawContent === 'string' && src.data.rawContent.trim())
        || (typeof src.data.prompt === 'string' && src.data.prompt.trim())
        || '';
      if (textBody) texts.push(textBody);
    } else if (isJsonCardNode(src)) {
      if (src.data.rawContent?.trim()) texts.push(src.data.rawContent.trim());
    } else if (isGroupNode(src)) {
      const groups = resolveContainerKind(src) === 'character-group' ? [src]
        : nodes.filter(child => child.parentId === src.id && isGroupNode(child) && resolveContainerKind(child) === 'character-group');
      for (const group of groups) {
        const { description, image, voice } = inspectCharacterGroup(nodes, group.id);
        if (description?.text || image?.imageUrl || voice?.audioUrl || voice?.localAudioUrl || voice?.characterVoiceId) {
          characters.push({ name: resolveNodeDisplayName(group.type, group.data), description: description?.text || '' });
        }
      }
    }
  }

  return {
    texts, detectedStyle, detectedStylePrompt, characters,
    hasStoryInput: texts.length > 0 || characters.length > 0,
    sourceNodeIds: incomingSources.map(node => node.id),
  };
}

/**
 * Storyboard Script generator for `分镜脚本` (`batch-table` with `contentKind === 'storyboard'`).
 * Routes through `runNodeStoryboardScriptSkill` (`nodeSkillRunner.ts`).
 */
export async function generateStoryboardScriptForNode(
  scriptNodeId: string,
  promptOverride?: string,
  workflowStage = false,
): Promise<number> {
  const initial = useCanvasStore.getState();
  const projectId = useProjectStore.getState().currentProjectId;
  const node = initial.nodes.find((item) => item.id === scriptNodeId);
  if (!node || node.type !== CANVAS_NODE_TYPES.batchTable) {
    throw new Error('分镜脚本节点不存在');
  }
  if (node.data.isGeneratingScript) throw new Error('分镜脚本正在生成');
  const existingTable = batchData(node)?.batchTable;
  const userPrompt = (promptOverride ?? (typeof node.data.scriptPrompt === 'string' ? node.data.scriptPrompt : existingTable?.globalPrompt) ?? '').trim();
  initial.updateNodeData(scriptNodeId, { isGeneratingScript: true, scriptPrompt: userPrompt });

  try {
    const incoming = new Set(initial.edges.filter(edge => edge.target === scriptNodeId).map(edge => edge.source));
    const cards = initial.nodes.filter(isCharacterCard).filter(card => incoming.has(card.id) && card.data.enabled !== false);
    await Promise.all(cards.map(card => refreshCharacterGraphReference(card.data, [])));
    const upstream = collectUpstreamScriptContext(scriptNodeId, initial.nodes, initial.edges);
    if (!userPrompt && !upstream.hasStoryInput) throw new Error('请先输入分镜脚本描述，或连接上游剧本/角色节点');
    let resolvedTitle = existingTable?.storyboardTitle || '分镜脚本';
    let resolvedVisualStyle = upstream.detectedStyle
      || (typeof node.data.visualStyle === 'string' ? node.data.visualStyle.trim() : '');
    let resolvedMusicStyle = typeof node.data.musicStyle === 'string' ? node.data.musicStyle : '';
    const aspectRatio = (typeof node.data.aspectRatio === 'string' && node.data.aspectRatio) || '16:9';

    const chatModelId = pickUsableChatModelId();
    const roleContext = upstream.characters.length
      ? `【已连接角色设定】\n${upstream.characters.map((c) => `- ${c.name}：${c.description}`).join('\n')}`
      : '';
    const sourceText = [...upstream.texts, roleContext].filter(Boolean).join('\n\n');
    const styleAnchor = upstream.detectedStylePrompt || resolvedVisualStyle;
    const entryMode = node.data.scriptEntryMode;
    const entryLabel = entryMode === 'from-script' ? '剧本生成分镜脚本' : entryMode === 'from-character' ? '角色生成分镜脚本'
      : entryMode === 'one-sentence' ? '一句话生成分镜脚本' : '';
    const skillOut = await runNodeStoryboardScriptSkill({
      sourceText,
      userPrompt: [entryLabel, userPrompt].filter(Boolean).join('\n'),
      visualStyle: styleAnchor,
      aspectRatio,
      targetDurationSec: typeof node.data.targetDurationSec === 'number' ? node.data.targetDurationSec : undefined,
      modelId: chatModelId,
      ...(workflowStage ? { onRepair: () => reserveStoryboardRepair(scriptNodeId, projectId) } : {}),
    });
    if (skillOut.title?.trim()) resolvedTitle = skillOut.title.trim();
    if (!resolvedVisualStyle && skillOut.visualStyle?.trim()) resolvedVisualStyle = skillOut.visualStyle.trim();
    if (!resolvedMusicStyle && skillOut.musicStyle?.trim()) resolvedMusicStyle = skillOut.musicStyle.trim();
    const previousRows = new Map((existingTable ? mapBatchStoryboardRows(existingTable) : []).map(row => [row.shotNumber, row.id]));
    const parsedRows = skillOut.rows.map((r, i) => {
      const cleanPlot = stripLegacyRoleMarkup(r.plotDescription);
      const cleanLighting = stripLegacyRoleMarkup(r.lightingAndAtmosphere || '电影自然光');
      const cleanMotion = stripLegacyRoleMarkup(r.motion || '平稳推进');
      const cleanDialogue = stripLegacyRoleMarkup(r.dialogue || '');
      const cleanAudio = stripLegacyRoleMarkup(r.audioEffects || '');
      return createStoryboardRow(r.shotNumber || i + 1, {
        id: previousRows.get(r.shotNumber || i + 1) ?? globalThis.crypto.randomUUID(),
        durationSeconds: r.durationSeconds || 6,
        plotDescription: cleanPlot,
        shotSize: cleanLighting.split(/[·\s]/)[0] || '中景',
        lightingAndAtmosphere: cleanLighting,
        camera: '中景',
        motion: cleanMotion,
        dialogue: cleanDialogue,
        audioEffects: cleanAudio,
        imageGenerationPrompt: [resolvedVisualStyle ? `${resolvedVisualStyle}风格` : '', cleanPlot, cleanLighting].filter(Boolean).join('，'),
        videoMotionPrompt: [resolvedVisualStyle ? `${resolvedVisualStyle}风格` : '', cleanPlot, `运镜：${cleanMotion}`].filter(Boolean).join('；'),
      });
    });

    const table = buildStoryboardBatchTableData({
      title: resolvedTitle,
      rows: parsedRows,
      sourceNodeIds: upstream.sourceNodeIds.length ? upstream.sourceNodeIds : undefined,
    });

    const latest = useCanvasStore.getState();
    if (useProjectStore.getState().currentProjectId !== projectId || !latest.nodes.some((item) => item.id === scriptNodeId)) {
      throw new Error('原项目或分镜节点已关闭，未写入分镜');
    }
    if (!parsedRows.length) throw new Error('本次没有生成有效的分镜行');
    const expandedDims = { width: 720, height: 480 };
    const nextNodes = latest.nodes.map((candidate) => {
      if (candidate.id !== scriptNodeId) return candidate;
      return {
        ...candidate,
        width: expandedDims.width,
        height: expandedDims.height,
        measured: { width: expandedDims.width, height: expandedDims.height },
        style: { ...(candidate.style ?? {}), width: expandedDims.width, height: expandedDims.height },
        data: {
          ...candidate.data,
          displayName: resolvedTitle,
          isGeneratingScript: false,
          scriptPrompt: userPrompt,
          visualStyle: resolvedVisualStyle,
          aspectRatio,
          musicStyle: resolvedMusicStyle,
          batchTable: table,
        } as CanvasNodeData,
      };
    });

    latest.commitGraphTransaction({
      expectedRevision: latest.revision,
      nodes: nextNodes,
      edges: latest.edges,
      selectedNodeId: scriptNodeId,
    });
    saveProjectSnapshot();
    return parsedRows.length;
  } catch (error) {
    if (useProjectStore.getState().currentProjectId === projectId) {
      useCanvasStore.getState().updateNodeData(scriptNodeId, { isGeneratingScript: false });
      saveProjectSnapshot();
    }
    throw error;
  }
}

async function reserveStoryboardRepair(nodeId: string, projectId: string | null) {
  const graph = useCanvasStore.getState();
  const node = graph.nodes.find(candidate => candidate.id === nodeId);
  const project = useProjectStore.getState();
  if (!node || project.currentProjectId !== projectId) throw new Error('已离开原分镜，未发送修复请求');
  if (node.data.storyboardRepairUsed) throw new Error('此分镜已使用一次集中修复，请确认当前结果后继续');
  graph.updateNodeData(nodeId, { storyboardRepairUsed: true });
  if (projectId) await project.waitForProjectPersistence(projectId, true);
}

export async function runScriptToStoryboard(sourceNodeId: string): Promise<string> {
  const { state, sourceNode, byId } = getWorkflowSource(sourceNodeId);
  if (!String(sourceNode.data.content ?? sourceNode.data.rawContent ?? '').trim()) throw new Error('请先输入剧本原文');
  const existingScript = state.edges
    .filter((edge) => edge.source === sourceNodeId)
    .map((edge) => byId.get(edge.target))
    .find((node) => {
      if (!node || node.type !== CANVAS_NODE_TYPES.batchTable) return false;
      const bt = batchData(node)?.batchTable;
      return bt?.contentKind === 'storyboard';
    });

  if (existingScript) {
    if (existingScript.data.isGeneratingScript) throw new Error('分镜脚本正在生成');
    if (!batchData(existingScript)?.batchTable.rows.length) {
      const { targetDurationSec, aspectRatio, visualStyle } = sourceNode.data;
      state.updateNodeData(existingScript.id, {
        ...(typeof targetDurationSec === 'number' ? { targetDurationSec } : {}),
        ...(typeof aspectRatio === 'string' ? { aspectRatio } : {}),
        ...(typeof visualStyle === 'string' ? { visualStyle } : {}),
      });
      await generateStoryboardScriptForNode(existingScript.id, '', true);
    }
    useCanvasStore.getState().setSelectedNode(existingScript.id);
    return existingScript.id;
  }

  const inheritedStyle = resolveInheritedVisualStyle([sourceNodeId], state.nodes, state.edges, String(sourceNode.data.visualStyle ?? ''));

  const srcPos = getAbsolutePos(sourceNode, byId);
  const srcSize = getNodeBoxSize(sourceNode);
  const scriptPos = { x: srcPos.x + srcSize.width + 140, y: srcPos.y };
  const scriptNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.batchTable, scriptPos, {
    displayName: '分镜脚本',
    visualStyle: inheritedStyle.styleLabel,
    aspectRatio: typeof sourceNode.data.aspectRatio === 'string' ? sourceNode.data.aspectRatio : '16:9',
    targetDurationSec: sourceNode.data.targetDurationSec,
    musicStyle: '',
    batchTable: {
      operation: 'creative',
      concurrency: 5,
      contentKind: 'storyboard',
      storyboardTitle: '分镜脚本',
      referenceColumns: [],
      textColumns: [],
      rows: [],
      storyboardRows: [],
    },
  } as Partial<CanvasNodeData>);

  const nextNodes = [
    ...state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
    scriptNode,
  ];
  const nextEdges: CanvasEdge[] = [
    ...state.edges,
    workflowReferenceEdge(`e-${sourceNodeId}-${scriptNode.id}`, sourceNodeId, scriptNode.id),
    ...(inheritedStyle.styleNode ? [workflowReferenceEdge(`e-style-${inheritedStyle.styleNode.id}-${scriptNode.id}`, inheritedStyle.styleNode.id, scriptNode.id)] : []),
  ];
  state.commitGraphTransaction({
    expectedRevision: state.revision,
    nodes: nextNodes,
    edges: nextEdges,
    selectedNodeId: scriptNode.id,
  });
  saveProjectSnapshot();

  await generateStoryboardScriptForNode(scriptNode.id, '', true);
  return scriptNode.id;
}

const activeAssetOrganizers = new Map<string, { refresh: boolean; result: Promise<string> }>();

function assetOrganizerKey(sourceNodeId: string) {
  return JSON.stringify([useProjectStore.getState().currentProjectId, sourceNodeId]);
}

export function runCanvasAssetOrganize(sourceNodeId: string, { refresh = false } = {}): Promise<string> {
  const key = assetOrganizerKey(sourceNodeId);
  const existing = activeAssetOrganizers.get(key);
  if (existing) return existing.refresh === refresh ? existing.result
    : Promise.reject(new Error('正在使用不同的整理选项，原任务结束后可重新操作'));
  const context = captureGenerationContext(sourceNodeId);
  const result = Promise.resolve().then(() => {
    if (!context.isCurrent()) throw new Error('原节点已离开当前画布，已停止整理资产');
    return organizeCanvasAssets(sourceNodeId, { refresh }, context.isCurrent);
  }).finally(() => {
    context.dispose();
    activeAssetOrganizers.delete(key);
  });
  activeAssetOrganizers.set(key, { refresh, result });
  return result;
}

/** Only the UI that starts the confirmation reports its outcome. */
export function confirmAssetOrganize(sourceNodeId: string): Promise<string> | undefined {
  if (activeAssetOrganizers.get(assetOrganizerKey(sourceNodeId))?.refresh) return;
  return runCanvasAssetOrganize(sourceNodeId, { refresh: true });
}

async function organizeCanvasAssets(
  sourceNodeId: string,
  { refresh }: { refresh?: boolean },
  isCurrent: () => boolean,
): Promise<string> {
  const projectId = useProjectStore.getState().currentProjectId;
  const { state, sourceNode, byId } = getWorkflowSource(sourceNodeId);
  const linked = state.edges.find(edge => edge.source === sourceNodeId && resolveContainerKind(byId.get(edge.target)) === 'asset-organizer');
  const owned = state.nodes.filter(node => resolveContainerKind(node) === 'asset-organizer' && node.data.sourceScriptNodeId === sourceNodeId);
  if (!linked && owned.length > 1) throw new Error('当前分镜已有多个资产整理组，请连接要继续使用的那一组');
  const groupId = linked?.target ?? owned[0]?.id;
  if (groupId && !refresh) {
    state.setSelectedNode(groupId);
    return groupId;
  }
  const assertCurrent = () => {
    const graph = useCanvasStore.getState();
    const group = graph.nodes.find(node => node.id === groupId);
    const linkedNow = graph.edges.find(edge => edge.source === sourceNodeId
      && resolveContainerKind(graph.nodes.find(node => node.id === edge.target)) === 'asset-organizer');
    if (!isCurrent() || (groupId && resolveContainerKind(group) !== 'asset-organizer')
      || (linked && linkedNow?.id !== linked.id) || (linkedNow && linkedNow.target !== groupId)) {
      throw new Error('原分镜或资产组已离开当前画布，停止写入资产整理结果');
    }
  };
  const srcPos = getAbsolutePos(sourceNode, byId);
  const srcSize = getNodeBoxSize(sourceNode);

  const upstreamNodes = state.edges
    .filter((e) => e.target === sourceNode.id)
    .map((e) => byId.get(e.source))
    .filter((n): n is CanvasNode => Boolean(n));

  const storedStyle = typeof sourceNode.data.visualStyle === 'string' ? sourceNode.data.visualStyle.trim() : '';
  const inheritedStyle = resolveInheritedVisualStyle(
    [sourceNode.id, ...upstreamNodes.map((u) => u.id)],
    state.nodes,
    state.edges,
    storedStyle || '电影级写实光影',
  );
  const visualStyle = inheritedStyle.styleLabel || '电影级写实光影';
  const aspectRatio = (typeof sourceNode.data.aspectRatio === 'string' && sourceNode.data.aspectRatio.trim()) || '16:9';

  const rawTexts: string[] = [];
  const table = batchData(sourceNode)?.batchTable;
  if (table && table.contentKind === 'storyboard' && table.rows.length > 0) {
    try {
      const scriptRows = mapBatchStoryboardRows(table);
      for (const r of scriptRows) {
        rawTexts.push(
          `镜头${r.shotNumber}（${r.durationSeconds || 5}s）：${r.plotDescription}`
          + (r.dialogue ? ` | 台词：${r.dialogue}` : '')
          + (r.lightingAndAtmosphere ? ` | 光影：${r.lightingAndAtmosphere}` : ''),
        );
      }
    } catch {
      // ignore malformed rows
    }
  } else if (isTextAnnotationNode(sourceNode) && typeof sourceNode.data.content === 'string') {
    rawTexts.push(sourceNode.data.content);
  } else if (isJsonCardNode(sourceNode) && typeof sourceNode.data.rawContent === 'string') {
    rawTexts.push(sourceNode.data.rawContent);
  } else if (typeof sourceNode.data.prompt === 'string') {
    rawTexts.push(sourceNode.data.prompt);
  }

  for (const up of upstreamNodes) {
    if (!isStyleAnnotationNode(up) && isTextAnnotationNode(up) && typeof up.data.content === 'string') {
      rawTexts.push(up.data.content);
    }
  }

  const combinedText = rawTexts.filter(Boolean).join('\n\n').trim();
  if (sourceNode.type === CANVAS_NODE_TYPES.batchTable && !table?.rows.length) throw new Error('请先完成分镜脚本，再整理资产');
  if (!combinedText) throw new Error('请先输入剧本或完成分镜脚本');
  const chatModelId = pickUsableChatModelId();
  const firstImageModel = buildImageModelCatalog({
    customProviders: getChannelCatalogProviders(),
    dreaminaStatus: useSettingsStore.getState().dreaminaStatus,
  }).find((entry) => entry.usable);

  const skillResult = await runNodeAssetExtractSkill({
    projectId,
    scriptText: combinedText,
    visualStyle: inheritedStyle.stylePrompt || visualStyle,
    imageModelId: firstImageModel?.modelId ?? null,
    modelId: chatModelId,
    syncToBible: false,
  });
  assertCurrent();
  const characters = skillResult.characters.map((ch) => {
    const fullName = ch.stateLabel && ch.stateLabel !== '默认造型' && !ch.name.includes(ch.stateLabel)
      ? `${ch.name}_${ch.stateLabel}`
      : ch.name;
    const pureDialogue = stripLegacyRoleMarkup(ch.sampleDialogue || `我是${ch.name}，一切准备就绪。`)
      .replace(/^[\u4e00-\u9fa5A-Za-z0-9_·\s]{1,12}[：:]\s*/, '')
      .replace(/^[“「"]|[”」"]$/g, '')
      .trim();
    return {
      name: fullName,
      voiceOnly: Boolean(ch.voiceOnly || ch.name === '旁白' || ch.name === 'AI'),
      description: stripLegacyRoleMarkup(ch.description).slice(0, 100),
      imagePrompt: stripLegacyRoleMarkup(
        ch.imagePrompt || `16:9纯白背景四视图角色设定板（头面部正面特写、正面全身、左侧面全身、背面全身），${ch.name}，${ch.description}，${visualStyle}`,
      ),
      voiceTimbrePrompt: ch.voiceTimbrePrompt?.trim() || '自然清晰角色人声，富有表现力',
      sampleDialogue: pureDialogue || `我是${ch.name}，一切准备就绪。`,
      stateLabel: ch.stateLabel,
    };
  });
  const scenesAndProps = [
    ...skillResult.scenes.map((sc) => ({
      name: sc.name,
      kind: 'scene' as const,
      prompt: stripLegacyRoleMarkup(sc.prompt),
    })),
    ...skillResult.props.map((pr) => ({
      name: pr.name,
      kind: 'prop' as const,
      prompt: stripLegacyRoleMarkup(pr.prompt),
    })),
  ];
  if (characters.length + scenesAndProps.length === 0) throw new Error('本次没有整理出有效的角色、场景或道具');

  const characterKey = (character: (typeof characters)[number]) => `${character.voiceOnly ? 'voice' : 'character'}:${character.name}`;
  const bibleAssets = new Map<string, GeneratedBibleAsset>([
    ...characters.filter(char => !char.voiceOnly).map<[string, GeneratedBibleAsset]>(char => [characterKey(char), {
      kind: 'character', title: char.name,
      body: `${char.description}\n\n四视图提示词：${char.imagePrompt}\n音色设定：${char.voiceTimbrePrompt}`,
      tags: ['资产整理', char.stateLabel],
    }]),
    ...scenesAndProps.map<[string, GeneratedBibleAsset]>(asset => [`${asset.kind}:${asset.name}`, {
      kind: asset.kind, title: asset.name, body: asset.prompt, tags: ['资产整理'],
    }]),
  ]);
  const currentGraph = useCanvasStore.getState();
  const priorKeys = currentGraph.nodes.find(node => node.id === groupId)?.data.organizedAssetKeys;
  const assetKeys = new Set<string>(Array.isArray(priorKeys) ? priorKeys.filter((key): key is string => typeof key === 'string') : []);
  const currentMembers = new Set(groupId ? currentGraph.nodes.filter(node => node.parentId === groupId)
    .map(node => node.data.organizedAssetKey) : []);
  for (const key of assetKeys) if (!currentMembers.has(key)) bibleAssets.delete(key);
  const entries = projectId ? await syncGeneratedBibleAssets(projectId, bibleAssets, assertCurrent) : new Map<string, BibleEntry>();
  assertCurrent();
  const latest = useCanvasStore.getState();
  const priorGroup = latest.nodes.find(node => node.id === groupId);
  const priorSize = priorGroup ? getNodeBoxSize(priorGroup) : null;
  const members = priorGroup ? latest.nodes.filter(node => node.parentId === priorGroup.id) : [];
  const entriesById = new Map([...entries.values()].map(entry => [entry.id, entry]));
  const primaryVoiceByBaseName = new Map<string, string>();
  for (const member of members) {
    const entry = entriesById.get(String(member.data.bibleEntryId ?? ''));
    const kind = isGroupNode(member) && resolveContainerKind(member) === 'character-group'
      ? member.data.voiceOnly === true ? 'voice' : 'character'
      : isImageEditNode(member) ? member.data.assetType : undefined;
    if (kind !== 'voice' && kind !== 'character' && kind !== 'scene' && kind !== 'prop') continue;
    const key = entry?.assetKey ?? (typeof member.data.organizedAssetKey === 'string'
      ? member.data.organizedAssetKey : `${kind}:${resolveNodeDisplayName(member.type, member.data)}`);
    assetKeys.add(key);
    const slots = isGroupNode(member) ? member.data.containerSlots : undefined;
    if (slots?.voiceNodeId) primaryVoiceByBaseName.set(key.slice(key.indexOf(':') + 1).split(/[_·-]/)[0], slots.voiceNodeId);
  }
  const unseen = (key: string) => {
    if (assetKeys.has(key)) return false;
    assetKeys.add(key);
    return true;
  };
  const stableKey = (key: string) => entries.get(key)?.assetKey ?? key;
  const newCharacters = characters.filter(char => unseen(stableKey(characterKey(char))));
  const newScenes = scenesAndProps.filter(scene => unseen(stableKey(`${scene.kind}:${scene.name}`)));

  const regularChars = newCharacters.filter((c) => !c.voiceOnly);
  const voiceOnlyChars = newCharacters.filter((c) => c.voiceOnly);

  const CHAR_W = 459;
  const CHAR_H = 420;
  const VOICE_ONLY_W = 300;
  const VOICE_ONLY_H = 196;
  const CHAR_GAP_Y = 24;
  const SCENE_W = 360;
  const SCENE_H = 224;
  const SCENE_COLS = newScenes.length > 3 ? 2 : 1;
  const SCENE_GAP_X = 24;
  const SCENE_GAP_Y = 24;
  const TOP_STRIP_OFFSET = 44;

  const col1X = (priorSize?.width ?? 0) + 28;
  const col1Width = regularChars.length > 0 ? CHAR_W : 0;
  const col2X = col1Width > 0 ? col1X + col1Width + 32 : col1X;
  const col2Width = voiceOnlyChars.length > 0 ? VOICE_ONLY_W : 0;
  const rightOriginX = col2Width > 0
    ? col2X + col2Width + 32
    : col1Width > 0
      ? col1X + col1Width + 32
      : col1X;
  const sceneRows = Math.ceil(newScenes.length / SCENE_COLS);
  const col1TotalH = regularChars.length * CHAR_H + Math.max(0, regularChars.length - 1) * CHAR_GAP_Y;
  const col2TotalH = voiceOnlyChars.length * VOICE_ONLY_H + Math.max(0, voiceOnlyChars.length - 1) * CHAR_GAP_Y;

  const totalWidth = Math.max(
    520,
    rightOriginX + SCENE_COLS * SCENE_W + Math.max(0, SCENE_COLS - 1) * SCENE_GAP_X + 32,
  );
  const totalHeight = Math.max(
    380,
    TOP_STRIP_OFFSET + Math.max(
      col1TotalH,
      col2TotalH,
      sceneRows * SCENE_H + Math.max(0, sceneRows - 1) * SCENE_GAP_Y,
    ) + 32,
  );

  const organizerPos = { x: srcPos.x + srcSize.width + 140, y: srcPos.y };
  const organizerNode = priorGroup ? { ...priorGroup } : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.group, organizerPos, {
    displayName: '资产整理',
    label: '资产整理',
    containerKind: 'asset-organizer',
    sourceScriptNodeId: sourceNodeId,
    visualStyle,
  } as Partial<CanvasNodeData>);
  organizerNode.data = { ...organizerNode.data, sourceScriptNodeId: sourceNodeId, organizedAssetKeys: [...assetKeys], visualStyle };
  if (!priorGroup || newCharacters.length || newScenes.length) {
    organizerNode.width = totalWidth;
    organizerNode.height = Math.max(totalHeight, priorSize?.height ?? 0);
    organizerNode.style = { ...organizerNode.style, width: organizerNode.width, height: organizerNode.height };
  }
  organizerNode.selected = true;

  const defaultUsableAudioModelId = pickTtsModelId() ?? '';

  const additions: CanvasNode[] = [];
  let cursorRegularY = TOP_STRIP_OFFSET;
  let cursorVoiceOnlyY = TOP_STRIP_OFFSET;

  newCharacters.forEach((char) => {
    const isVoiceOnly = char.voiceOnly;
    const cardW = isVoiceOnly ? VOICE_ONLY_W : CHAR_W;
    const cardH = isVoiceOnly ? VOICE_ONLY_H : CHAR_H;
    const cgPos = isVoiceOnly
      ? { x: col2X, y: cursorVoiceOnlyY }
      : { x: col1X, y: cursorRegularY };
    if (isVoiceOnly) cursorVoiceOnlyY += cardH + CHAR_GAP_Y;
    else cursorRegularY += cardH + CHAR_GAP_Y;

    const key = characterKey(char);
    const bible = entries.get(key);
    const [description = char.description, imagePrompt = char.imagePrompt, voiceTimbre = char.voiceTimbrePrompt] =
      bible?.body.split(/\n\n四视图提示词：|\n音色设定：/) ?? [];
    const cgNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.group, cgPos, {
      displayName: bible?.title ?? char.name,
      label: bible?.title ?? char.name,
      containerKind: 'character-group',
      characterDescriptionMarkdown: description,
      organizedAssetKey: stableKey(key),
      bibleEntryId: bible?.id,
      bibleEntryUpdatedAt: bible?.updatedAt,
      ...(isVoiceOnly ? { voiceOnly: true } : {}),
    } as Partial<CanvasNodeData>);
    cgNode.parentId = organizerNode.id;
    cgNode.extent = 'parent';
    cgNode.width = cardW;
    cgNode.height = cardH;
    cgNode.style = { width: cardW, height: cardH };

    const descNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.textAnnotation, { x: 12, y: 36 }, {
      displayName: `${char.name} · 角色设定`,
      content: description,
      containerSlot: 'description',
    } as Partial<CanvasNodeData>);
    descNode.parentId = cgNode.id;
    descNode.extent = 'parent';

    const baseRoleName = char.name.split(/[_·-]/)[0];
    const masterVoiceId = primaryVoiceByBaseName.get(baseRoleName);

    const imgNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, { x: 12, y: 140 }, {
      displayName: `${char.name} · 形象`,
      prompt: imagePrompt,
      requestAspectRatio: '16:9',
      assetType: 'character',
      containerSlot: 'image',
      ...(masterVoiceId ? { voiceAssociationSourceId: masterVoiceId, characterVoiceId: masterVoiceId } : {}),
    } as Partial<CanvasNodeData>);
    imgNode.parentId = cgNode.id;
    imgNode.extent = 'parent';

    const voiceNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiAudio, { x: 12, y: 280 }, {
      displayName: `${char.name} · 音色`,
      prompt: char.sampleDialogue,
      voiceTimbreDescription: voiceTimbre,
      modelId: defaultUsableAudioModelId,
      subType: 'tts',
      audioComposerMode: 'tts',
      containerSlot: 'voice',
      ...(masterVoiceId ? { sharedVoiceSubordinate: true, sourceReferenceAudioId: masterVoiceId } : {}),
    } as Partial<CanvasNodeData>);
    voiceNode.parentId = cgNode.id;
    voiceNode.extent = 'parent';

    if (!masterVoiceId) {
      primaryVoiceByBaseName.set(baseRoleName, voiceNode.id);
    }

    cgNode.data = {
      ...cgNode.data,
      containerSlots: {
        descriptionNodeId: descNode.id,
        imageNodeId: imgNode.id,
        voiceNodeId: voiceNode.id,
      },
    } as CanvasNodeData;

    additions.push(cgNode, descNode, imgNode, voiceNode);
  });

  newScenes.forEach((scene, idx) => {
    const col = idx % SCENE_COLS;
    const row = Math.floor(idx / SCENE_COLS);
    const scenePos = {
      x: rightOriginX + col * (SCENE_W + SCENE_GAP_X),
      y: TOP_STRIP_OFFSET + row * (SCENE_H + SCENE_GAP_Y),
    };
    const key = `${scene.kind}:${scene.name}`;
    const bible = entries.get(key);
    const sceneNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, scenePos, {
      displayName: bible?.title ?? scene.name,
      prompt: bible?.body ?? scene.prompt,
      requestAspectRatio: scene.kind === 'prop' ? '1:1' : aspectRatio,
      assetType: scene.kind,
      organizedAssetKey: stableKey(key),
      bibleEntryId: bible?.id,
      bibleEntryUpdatedAt: bible?.updatedAt,
      ...(scene.kind === 'scene' && /(?:^|[。；:：])\s*无人空镜|\bno people, no human figures, no silhouettes\b/i.test(scene.prompt)
        ? { tags: ['无人空镜'] } : {}),
    } as Partial<CanvasNodeData>);
    sceneNode.parentId = organizerNode.id;
    sceneNode.extent = 'parent';
    sceneNode.width = SCENE_W;
    sceneNode.height = SCENE_H;
    sceneNode.style = { width: SCENE_W, height: SCENE_H };
    additions.push(sceneNode);
  });

  const nextNodes = [
    ...latest.nodes.map((n) => n.id === organizerNode.id ? organizerNode : n.selected ? { ...n, selected: false } : n),
    ...(priorGroup ? [] : [organizerNode]),
    ...additions,
  ];
  const alreadyConnected = latest.edges.some(edge => edge.source === sourceNodeId && edge.target === organizerNode.id);
  const nextEdges: CanvasEdge[] = alreadyConnected ? latest.edges : [
    ...latest.edges,
    workflowReferenceEdge(`e-${sourceNodeId}-${organizerNode.id}`, sourceNodeId, organizerNode.id),
  ];

  latest.commitGraphTransaction({
    expectedRevision: latest.revision,
    nodes: nextNodes,
    edges: nextEdges,
    selectedNodeId: organizerNode.id,
  });
  saveProjectSnapshot();
  void canvasCommandRegistry.execute({
    type: 'viewport.focus',
    version: CANVAS_COMMAND_VERSION,
    input: { nodeIds: [organizerNode.id], select: true },
  }, 'ui');
  return organizerNode.id;
}

/**
 * `[生成分镜提示词 →]` / `[生成分镜 →]` execution:
 * Builds a grid `分镜画面` (`StoryboardGroup`) container populated with `AiVideoNode` shot cards
 * derived from upstream `Script` and `AssetOrganizer` assets via `runNodeShotVideoPromptsSkill`.
 */
export function runCreateStoryboardGroup(sourceNodeId: string): Promise<string> {
  return runWorkflowStage('shots', sourceNodeId, async () => {
    const context = captureGenerationContext(sourceNodeId);
    try { return await createStoryboardGroup(sourceNodeId, context.isCurrent); }
    finally { context.dispose(); }
  });
}

async function createStoryboardGroup(sourceNodeId: string, isCurrent: () => boolean): Promise<string> {
  const projectId = useProjectStore.getState().currentProjectId;
  const { state, sourceNode, byId } = getWorkflowSource(sourceNodeId);
  const srcPos = getAbsolutePos(sourceNode, byId);
  const srcSize = getNodeBoxSize(sourceNode);

  let scriptNode: CanvasNode | undefined = sourceNode.type === CANVAS_NODE_TYPES.batchTable ? sourceNode : undefined;
  if (!scriptNode) {
    const explicitScriptId = typeof sourceNode.data.sourceScriptNodeId === 'string' ? sourceNode.data.sourceScriptNodeId : '';
    if (explicitScriptId) scriptNode = byId.get(explicitScriptId);
  }
  if (!scriptNode) {
    scriptNode = state.edges
      .filter((e) => e.target === sourceNode.id)
      .map((e) => byId.get(e.source))
      .find((n) => n?.type === CANVAS_NODE_TYPES.batchTable);
  }

  let rows: StoryboardRow[] = [];
  let baseVisualStyle = typeof sourceNode.data.visualStyle === 'string' && sourceNode.data.visualStyle.trim()
    ? sourceNode.data.visualStyle.trim()
    : '电影写实';
  let aspectRatio = '16:9';
  if (scriptNode) {
    if (typeof scriptNode.data.visualStyle === 'string' && scriptNode.data.visualStyle.trim()) {
      baseVisualStyle = scriptNode.data.visualStyle.trim();
    }
    if (typeof scriptNode.data.aspectRatio === 'string' && scriptNode.data.aspectRatio.trim()) {
      aspectRatio = scriptNode.data.aspectRatio.trim();
    }
    const table = batchData(scriptNode)?.batchTable;
    if (table && table.rows.length > 0) {
      try { rows = mapBatchStoryboardRows(table); } catch { rows = []; }
    }
  }

  const organizerNode = isGroupNode(sourceNode) && resolveContainerKind(sourceNode) === 'asset-organizer'
    ? sourceNode
    : state.edges
        .filter((e) => e.source === sourceNodeId || (scriptNode && e.source === scriptNode.id))
        .map((e) => byId.get(e.target))
        .find((n) => n && isGroupNode(n) && resolveContainerKind(n) === 'asset-organizer');
  if (!organizerNode) throw new Error('请先完成资产整理并生成必要的媒体');
  const enabledAssetNodes = state.nodes.filter(node => node.data.enabled !== false &&
    (!node.parentId || byId.get(node.parentId)?.data.voiceOnly !== true || isAudioNode(node) || isAiAudioNode(node)));
  const organizerChildren = enabledAssetNodes.filter(node => node.parentId === organizerNode.id);
  const roleGroups = organizerChildren.filter((n) => isGroupNode(n) && resolveContainerKind(n) === 'character-group');
  const sceneNodes = organizerChildren.filter((n) => isImageEditNode(n));
  const linkedShotGroups = (nodes: CanvasNode[], edges: CanvasEdge[]) => nodes.filter(node =>
    resolveContainerKind(node) === 'storyboard-group' && edges.some(edge =>
      (edge.source === organizerNode.id || edge.source === sourceNodeId) && edge.target === node.id));
  const groups = linkedShotGroups(state.nodes, state.edges);
  if (groups.length > 1) throw new Error('当前资产组连有多个分镜画面组，请确认要更新的分镜组。');
  const existing = groups[0];
  if (existing) state.setSelectedNode(existing.id);
  const wasLinkedToScript = state.edges.some(edge => edge.source === scriptNode?.id && edge.target === organizerNode.id);
  const currentSources = () => {
    if (!isCurrent()) throw new Error('已离开原项目，停止生成分镜画面');
    const graph = useCanvasStore.getState();
    const organizer = graph.nodes.find(node => node.id === organizerNode.id);
    const linked = linkedShotGroups(graph.nodes, graph.edges);
    if (organizer?.data.sourceScriptNodeId !== organizerNode.data.sourceScriptNodeId ||
      wasLinkedToScript !== graph.edges.some(edge => edge.source === scriptNode?.id && edge.target === organizerNode.id) ||
      linked.length !== groups.length || linked[0]?.id !== existing?.id ||
      (scriptNode && graph.nodes.find(node => node.id === scriptNode.id)?.data.batchTable !== scriptNode.data.batchTable)) {
      throw new Error('等待期间分镜表或资产组的连线已更新，已保留当前分镜。');
    }
    return graph;
  };

  const inheritedStyle = resolveInheritedVisualStyle(
    [sourceNodeId, ...(scriptNode ? [scriptNode.id] : []), ...(organizerNode ? [organizerNode.id] : [])],
    state.nodes,
    state.edges,
    baseVisualStyle,
  );
  const visualStyle = inheritedStyle.styleLabel || baseVisualStyle;

  const videoCatalog = buildVideoModelCatalog(getChannelCatalogProviders(), useSettingsStore.getState().dreaminaStatus);
  const resolvedDefaultVideoModel = resolveVideoModelConfig(videoCatalog.filter(model => model.supportedAspectRatios.includes(aspectRatio)));

  if (!rows.length) throw new Error('请先完成分镜脚本，再生成分镜画面');
  const assets = expandPlayableLeafNodes([organizerNode.id], enabledAssetNodes);
  if (!assets.length) throw new Error('请先完成资产整理并生成必要的媒体');
  const pending = assets.filter(node => node.data.sharedVoiceSubordinate !== true && !readWorkflowMedia(node));
  if (pending.length) throw new Error(`请先完成以下资产：${pending.map(node => resolveNodeDisplayName(node.type, node.data)).join('、')}`);
  const needFaceCheck = assets.filter(node => node.data.assetType === 'character' || isEmptySceneAsset(node.data));
  await Promise.all(needFaceCheck.map(node => checkPublishedAssetFaces(node.id, readWorkflowMedia(node)!)));
  const current = useCanvasStore.getState();
  if (!isCurrent()) throw new Error('已离开原项目，停止生成分镜画面');
  for (const prior of needFaceCheck) {
    const asset = current.nodes.find(node => node.id === prior.id);
    const source = readWorkflowMedia(prior);
    const name = resolveNodeDisplayName(prior.type, prior.data);
    if (!asset || readWorkflowMedia(asset) !== source || asset.data.isGenerating || asset.data.qaFaceCheckedSource !== source) throw new Error(`「${name}」的当前图片尚无质检结果`);
    if (asset.data.qaFaceIssue || asset.data.qaFaceCheckError) throw new Error(`「${name}」未通过质检：${asset.data.qaFaceIssue || asset.data.qaFaceCheckError}`);
    if (typeof asset.data.detectedFaceCount !== 'number') throw new Error(`「${name}」的当前图片尚无质检结果`);
  }

  const reviewSignature = await requireAssetVisualReview(organizerNode.id, projectId);
  const reviewedGraph = currentSources();
  const roleNames = roleGroups.map((cg) => resolveNodeDisplayName(cg.type, cg.data));
  const sceneNames = sceneNodes.map((sn) => resolveNodeDisplayName(sn.type, sn.data));
  const availableAssetNames = [...roleNames, ...sceneNames];
  const promptInput = {
    shotsInput: rows.map((r, i) => ({
      shotNumber: r.shotNumber || i + 1,
      durationSeconds: r.durationSeconds || 5,
      plotDescription: r.plotDescription,
      lightingAndAtmosphere: r.lightingAndAtmosphere || r.shotSize || '自然电影光',
      motion: r.motion || '平稳推进',
      dialogue: r.dialogue || '',
      audioEffects: r.audioEffects || '',
    })),
    availableAssetNames,
    visualStyle: inheritedStyle.stylePrompt || visualStyle,
    targetVideoModelId: videoCatalog.find(entry => entry.id === resolvedDefaultVideoModel?.entryId)?.modelId ?? null,
    modelId: pickUsableChatModelId(),
  };
  const promptPlan = JSON.stringify(promptInput);
  const priorShots = rows.map((row, i) => {
    if (!existing) return undefined;
    const number = row.shotNumber || i + 1;
    const matches = reviewedGraph.nodes.filter(node => node.parentId === existing.id && isAiVideoNode(node)
      && (node.data.sourceBatchRowId ? node.data.sourceBatchRowId === row.id : node.data.storyboardShotNumber === number)
      && (!node.data.sourceBatchTableId || node.data.sourceBatchTableId === scriptNode?.id));
    if (matches.length !== 1) throw new Error(`分镜 ${number} 在已有画面组中没有唯一对应的镜头，已保留原分镜。`);
    return matches[0];
  });
  const reviewedGroup = reviewedGraph.nodes.find(node => node.id === existing?.id);
  if (reviewedGroup?.data.sourceAssetReviewSignature === reviewSignature && reviewedGroup.data.shotPromptPlan === promptPlan
      && priorShots.every(node => String(node?.data.prompt ?? '').trim())) return reviewedGroup.id;
  for (const shot of priorShots) {
    if (!shot) continue;
    if (shot.data.isGenerating) throw new Error(`分镜 ${shot.data.storyboardShotNumber} 正在生成，请在原任务结束后更新提示词。`);
    if (shot.data.prompt && shot.data.prompt !== shot.data.workflowGeneratedPrompt) {
      throw new Error(`分镜 ${shot.data.storyboardShotNumber} 的现有提示词没有可覆盖的生成记录或经过人工编辑。请先备份并清空该镜提示词，再重新生成。`);
    }
  }
  const skillOut = await runNodeShotVideoPromptsSkill(promptInput);
  const promptsByShot = new Map(skillOut.shots.map(shot => [shot.shotNumber, shot]));

  const COLS = resolveStoryboardGridColumns(rows.length);
  const SHOT_W = 360;
  const SHOT_H = 220;
  const GAP_X = 24;
  const GAP_Y = 24;
  const SHOT_TOP_OFFSET = 48;
  const gridRows = Math.ceil(rows.length / COLS);
  const groupW = 32 * 2 + COLS * SHOT_W + Math.max(0, COLS - 1) * GAP_X;
  const groupH = SHOT_TOP_OFFSET + gridRows * SHOT_H + Math.max(0, gridRows - 1) * GAP_Y + 32;

  const sbGroupPos = { x: srcPos.x + srcSize.width + 160, y: srcPos.y };
  const sbGroup = existing ? { ...existing, data: { ...existing.data } } : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.group, sbGroupPos, {
    displayName: '分镜画面',
    label: '分镜画面',
    containerKind: 'storyboard-group',
    sortMode: 'shot',
    visualStyle,
    ...(scriptNode ? { linkedBatchTableIds: [scriptNode.id] } : {}),
  } as Partial<CanvasNodeData>);
  if (!existing) {
    sbGroup.width = groupW;
    sbGroup.height = groupH;
    sbGroup.style = { width: groupW, height: groupH };
  }
  sbGroup.selected = true;

  const shotReferenceEdges: CanvasEdge[] = [];

  const shotNodes: CanvasNode[] = rows.map((row, index) => {
    const col = index % COLS;
    const r = Math.floor(index / COLS);
    const shotNum = row.shotNumber || index + 1;
    const prompt = promptsByShot.get(shotNum);
    if (!prompt) throw new Error(`分镜 ${shotNum} 缺少生成的提示词`);
    const usesAsset = (node: CanvasNode) => prompt.usedAssets.includes(resolveNodeDisplayName(node.type, node.data));
    const effectiveRoles = roleGroups.filter(usesAsset);
    const effectiveScenes = sceneNodes.filter(usesAsset);

    const stylePrefix = visualStyle ? `${visualStyle}风格` : '';
    const roleRefIds: string[] = [];
    const roleRefByName = new Map<string, string>();
    const roleMentions = effectiveRoles.map((cg) => {
      const inspected = inspectCharacterGroup(enabledAssetNodes.filter(node => node.id === cg.id || node.parentId === cg.id), cg.id);
      const refId = cg.data.voiceOnly ? inspected.voice?.nodeId : inspected.image?.nodeId;
      if (!refId) throw new Error(`「${resolveNodeDisplayName(cg.type, cg.data)}」缺少当前可用的引用槽位`);
      roleRefIds.push(refId);
      roleRefByName.set(resolveNodeDisplayName(cg.type, cg.data), refId);
      return `@[node:${refId}]`;
    });
    const sceneRefByName = new Map<string, string>();
    const sceneMentions = effectiveScenes.map((sn) => {
      sceneRefByName.set(resolveNodeDisplayName(sn.type, sn.data), sn.id);
      return `@[node:${sn.id}]`;
    });

    const cleanedBody = prompt.videoPrompt
      .replace(/\{\{?visual_style:[^}]+\}\}?/gi, stylePrefix)
      .replace(/\{\{?(?:asset|role):([^}]+)\}\}?/gi, (_m, rawName: string) => {
        const clean = rawName.trim();
        const roleHit = roleRefByName.get(clean);
        if (roleHit) return `@[node:${roleHit}]`;
        const sceneHit = sceneRefByName.get(clean);
        if (sceneHit) return `@[node:${sceneHit}]`;
        return clean;
      })
      .trim();

    const headerMentions = [
      stylePrefix && !cleanedBody.includes(visualStyle) ? `${stylePrefix}，` : '',
      ...roleMentions.filter((m) => !cleanedBody.includes(m)),
      ...sceneMentions.filter((m) => !cleanedBody.includes(m)),
    ].filter(Boolean);

    const promptParts = [
      ...headerMentions,
      cleanedBody,
      row.dialogue && !cleanedBody.includes(row.dialogue) ? `台词/旁白：${row.dialogue}` : '',
      row.audioEffects && !cleanedBody.includes(row.audioEffects) ? `音效：${row.audioEffects}` : '',
    ].filter(Boolean);

    const shotDuration = String(row.durationSeconds || 5);
    const generatedPrompt = promptParts.join(' ');
    const prior = priorShots[index];
    const shotNode = prior ? { ...prior, data: { ...prior.data, prompt: generatedPrompt } } : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, {
      x: 32 + col * (SHOT_W + GAP_X),
      y: SHOT_TOP_OFFSET + r * (SHOT_H + GAP_Y),
    }, {
      displayName: `分镜 ${shotNum}`,
      prompt: generatedPrompt,
      videoReferenceMode: 'all',
      modelConfig: resolvedDefaultVideoModel
        ? {
            ...resolvedDefaultVideoModel,
            aspectRatio,
          }
        : {
            entryId: '',
            duration: shotDuration,
            resolution: '720p',
            aspectRatio,
            extraParams: {},
          },
    } as Partial<CanvasNodeData>);
    Object.assign(shotNode.data, {
      workflowGeneratedPrompt: generatedPrompt,
      storyboardShotNumber: shotNum,
      storyboardDurationSeconds: row.durationSeconds,
      ...(scriptNode ? { sourceBatchTableId: scriptNode.id, sourceBatchRowId: row.id } : {}),
    });
    if (!prior) {
      shotNode.parentId = sbGroup.id;
      shotNode.extent = 'parent';
      shotNode.width = SHOT_W;
      shotNode.height = SHOT_H;
      shotNode.style = { width: SHOT_W, height: SHOT_H };
    }

    const refSourceIds = new Set<string>();
    roleRefIds.forEach((id) => refSourceIds.add(id));
    effectiveScenes.forEach((sn) => refSourceIds.add(sn.id));
    for (const refSourceId of refSourceIds) {
      shotReferenceEdges.push(workflowReferenceEdge(`e-ref-${refSourceId}-${shotNode.id}`, refSourceId, shotNode.id));
    }

    return shotNode;
  });

  if (!isCurrent()) throw new Error('已离开原项目，停止写入分镜提示词');
  if (await requireAssetVisualReview(organizerNode.id, projectId) !== reviewSignature) {
    throw new Error('生成期间资产原图已更换，原提示词已保留。请在画布助手中复核这组资产。');
  }
  const latest = currentSources();
  for (const prior of priorShots) {
    if (prior && latest.nodes.find(node => node.id === prior.id)?.data !== prior.data) {
      throw new Error(`等待期间分镜 ${prior.data.storyboardShotNumber} 已更改，已保留最新内容。`);
    }
  }
  const reviewed = { sourceAssetReviewSignature: reviewSignature, shotPromptPlan: promptPlan };
  let nextNodes: CanvasNode[];
  let nextEdges: CanvasEdge[];
  if (existing) {
    const updates = new Map(shotNodes.map(shot => [shot.id, shot.data]));
    nextNodes = latest.nodes.map(node => {
      if (node.id === existing.id) return { ...node, data: { ...node.data, ...reviewed } };
      const data = updates.get(node.id);
      return data ? { ...node, data } : node;
    });
    const updatedReferenceIds = new Set(shotReferenceEdges.map(edge => edge.id));
    nextEdges = latest.edges.filter(edge => !updates.has(edge.target) || edge.id !== `e-ref-${edge.source}-${edge.target}` || updatedReferenceIds.has(edge.id));
  } else {
    Object.assign(sbGroup.data, reviewed, { memberOrder: shotNodes.map(n => n.id) });
    nextNodes = [...latest.nodes.map(n => n.selected ? { ...n, selected: false } : n), sbGroup, ...shotNodes];
    nextEdges = [...latest.edges, workflowReferenceEdge(`e-${organizerNode.id}-${sbGroup.id}`, organizerNode.id, sbGroup.id)];
  }
  nextEdges.push(...shotReferenceEdges.filter(ref => !nextEdges.some(edge => edge.source === ref.source && edge.target === ref.target)));

  const committed = latest.commitGraphTransaction({
    expectedRevision: latest.revision,
    nodes: nextNodes,
    edges: nextEdges,
    selectedNodeId: sbGroup.id,
  });
  if (committed === null) throw new Error('画布已更改，提示词未写入');
  saveProjectSnapshot();
  void canvasCommandRegistry.execute({
    type: 'viewport.focus',
    version: CANVAS_COMMAND_VERSION,
    input: { nodeIds: [sbGroup.id], select: true },
  }, 'ui');
  return sbGroup.id;
}

function expandPlayableLeafNodes(seedIds: string[], nodes: CanvasNode[]): CanvasNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const result: CanvasNode[] = [];
  const seen = new Set<string>();
  const visit = (node: CanvasNode | undefined) => {
    if (!node || seen.has(node.id)) return;
    if (isGroupNode(node)) {
      const order = Array.isArray(node.data.memberOrder) ? (node.data.memberOrder as string[]) : [];
      const children = nodes.filter((c) => c.parentId === node.id);
      const sorted = order.length
        ? [...children].sort((a, b) => {
            const ia = order.indexOf(a.id);
            const ib = order.indexOf(b.id);
            return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib);
          })
        : children;
      sorted.forEach(visit);
      return;
    }
    if (
      isVideoNode(node)
      || isAiVideoNode(node)
      || isUploadNode(node)
      || isImageEditNode(node)
      || isExportImageNode(node)
      || isAudioNode(node)
      || isAiAudioNode(node)
    ) {
      seen.add(node.id);
      result.push(node);
    }
  };
  seedIds.forEach((id) => visit(byId.get(id)));
  return result;
}

function readWorkflowMedia(node: CanvasNode): string | undefined {
  const { localVideoUrl, videoUrl, localAudioUrl, audioUrl, imageUrl } = node.data;
  const video = isVideoNode(node) || isAiVideoNode(node);
  const source = video ? localVideoUrl || videoUrl
    : isAudioNode(node) || isAiAudioNode(node) ? localAudioUrl || audioUrl : imageUrl;
  return typeof source === 'string' && source.trim() && !(video && /^(?:data:image|asset-media:image)|\.svg(?:[?#]|$)/i.test(source)) ? source : undefined;
}

export function runOneClickFilm(sourceId: string, targetDurationSec: number, aspectRatio: string, visualStyle: string): Promise<void> {
  return runWorkflowStage('film', sourceId, () => assembleFilm(sourceId, targetDurationSec, aspectRatio, visualStyle));
}

async function assembleFilm(sourceId: string, targetDurationSec: number, aspectRatio: string, visualStyle: string): Promise<void> {
  const projectId = useProjectStore.getState().currentProjectId;
  const { nodes, edges } = useCanvasStore.getState();
  const source = nodes.find(node => node.id === sourceId);
  if (!projectId || !source || !String(source.data.content ?? source.data.rawContent ?? '').trim()) throw new Error('请先保存完整剧本');
  visualStyle = visualStyle.trim();
  if (!Number.isFinite(targetDurationSec) || targetDurationSec <= 0 || !['16:9', '9:16', '1:1'].includes(aspectRatio) || !visualStyle.trim()) throw new Error('请确认目标时长、画幅和画风');
  if (!pickUsableChatModelId()) throw new Error('未配置可用的文字模型');
  const linkedStyle = resolveInheritedVisualStyle([sourceId], nodes, edges, '');
  if (linkedStyle.styleNode && linkedStyle.styleLabel !== visualStyle) throw new Error(`已连接画风「${linkedStyle.styleLabel}」，请确认使用该画风后继续`);
  const providers = getChannelCatalogProviders();
  const dreaminaStatus = useSettingsStore.getState().dreaminaStatus;
  if (!buildImageModelCatalog({ customProviders: providers, dreaminaStatus }).some(model => model.usable)) throw new Error('未配置可用的图片模型');
  if (!resolveVideoModelConfig(buildVideoModelCatalog(providers, dreaminaStatus).filter(model => model.supportedAspectRatios.includes(aspectRatio)))) {
    throw new Error('未配置支持此画幅的可用视频模型');
  }
  const checkProject = () => {
    if (useProjectStore.getState().currentProjectId !== projectId) throw new Error('已离开原项目，原任务可在项目内继续查询');
  };
  async function settleMedia(containerId: string) {
    checkProject();
    const nodes = useCanvasStore.getState().nodes;
    const ids = readContainerChildGenerationIds(nodes, containerId);
    const media = () => ids.map(id => useCanvasStore.getState().nodes.find(node => node.id === id));
    const missing = media().filter((node): node is CanvasNode => !!node && !node.data.isGenerating && !readWorkflowMedia(node));
    if (missing.some(isAiAudioNode) && !pickTtsModelId()) {
      throw new Error('未配置可用的音频模型，无法完成角色试听音频');
    }
    if (missing.length) {
      const result = await canvasCommandRegistry.execute({
        type: 'generation.submit', version: CANVAS_COMMAND_VERSION, input: { nodeIds: missing.map(node => node.id) },
      }, 'ui');
      if (!result.ok) throw new Error(result.error.message);
    }
    await new Promise<void>((resolve, reject) => {
      const inspect = () => {
        try {
          checkProject();
          const current = media();
          const failed = current.find(node => !node || (!node.data.isGenerating && !readWorkflowMedia(node)));
          if (failed || current.some(node => !node)) throw new Error(`未生成有效媒体${failed ? `：${resolveNodeDisplayName(failed.type, failed.data)}` : ''}`);
          if (current.some(node => node?.data.isGenerating)) return;
          cleanup(); resolve();
        } catch (error) { cleanup(); reject(error); }
      };
      const stopGraph = useCanvasStore.subscribe(inspect);
      const stopProject = useProjectStore.subscribe(inspect);
      const timer = setTimeout(() => { cleanup(); reject(new Error('等待生成结果超时，已提交的任务仍可继续查询')); }, 60 * 60_000);
      const cleanup = () => { clearTimeout(timer); stopGraph(); stopProject(); };
      inspect();
    });
  }
  useCanvasStore.getState().updateNodeData(sourceId, { targetDurationSec, aspectRatio, visualStyle });
  const storyboardId = await runScriptToStoryboard(sourceId);
  checkProject();
  const storyboardRows = () => {
    const script = useCanvasStore.getState().nodes.find(node => node.id === storyboardId);
    const table = script && batchData(script)?.batchTable;
    return table ? mapBatchStoryboardRows(table) : [];
  };
  const duration = () => storyboardRows().reduce((total, shot) => total + shot.durationSeconds, 0);
  const prior = useCanvasStore.getState().nodes.find(node => node.id === storyboardId);
  if (prior?.data.aspectRatio !== aspectRatio || prior?.data.visualStyle !== visualStyle) {
    throw new Error('既有分镜使用的画幅或画风与本次选择不同，请确认或调整既有分镜后继续');
  }
  if (Math.abs(duration() - targetDurationSec) > 20) {
    if (!prior.data.storyboardRepairUsed) {
      useCanvasStore.getState().updateNodeData(storyboardId, { targetDurationSec });
      await reserveStoryboardRepair(storyboardId, projectId);
      await generateStoryboardScriptForNode(storyboardId,
        `请集中调整一次分镜时长，当前 ${duration()} 秒，目标 ${targetDurationSec} 秒。保留既有镜头的内容、顺序和约束。\n${JSON.stringify(storyboardRows())}`, true);
    }
    if (Math.abs(duration() - targetDurationSec) > 20) throw new Error(`分镜共 ${duration()} 秒，与目标 ${targetDurationSec} 秒相差超过 20 秒，请确认分镜后继续`);
  }
  const assetId = await runCanvasAssetOrganize(storyboardId);
  await settleMedia(assetId);
  const shotsId = await runCreateStoryboardGroup(assetId);
  await settleMedia(shotsId);
  await addNodesToFilmPreview([shotsId]);
}

export async function syncNodesIntoClipHost(leafNodes: CanvasNode[]): Promise<void> {
  const host = getOscClipEditingHost();
  await host.ensureReady();
  const project = host.getProject();
  const existingSourceIds = new Set(project.mediaLibrary.items.map((m) => m.sourceNodeId).filter(Boolean));

  for (const leaf of leafNodes) {
    if (existingSourceIds.has(leaf.id)) continue;
    const url = readWorkflowMedia(leaf);
    if (!url) continue;
    const durationSeconds = typeof leaf.data.durationSeconds === 'number' && leaf.data.durationSeconds > 0
      ? leaf.data.durationSeconds
      : typeof leaf.data.storyboardDurationSeconds === 'number' && leaf.data.storyboardDurationSeconds > 0
        ? leaf.data.storyboardDurationSeconds
        : 4;
    const imported = host.executeTool('clip_import_from_canvas', {
      nodeId: leaf.id,
      url,
      durationSeconds,
      title: resolveNodeDisplayName(leaf.type, leaf.data),
    }) as { mediaId?: string };
    if (imported.mediaId) {
      host.executeTool('clip_add_clip', {
        mediaId: imported.mediaId,
        duration: durationSeconds,
      });
    }
  }
}

/**
 * Shared `[添加到成片]` / `[预览成片 →]` workflow:
 * Finds or creates a `成片预览` (`FilmPreview`) node on canvas, wires `Reference` edges,
 * and populates both its inline timeline segments and `OscClipEditingHost`.
 */
export async function addNodesToFilmPreview(sourceNodeIds: string[]): Promise<string> {
  const state = useCanvasStore.getState();
  const validIds = sourceNodeIds.filter((id) => state.nodes.some((n) => n.id === id && !(isVideoNode(n) && n.data.filmPreview === true)));
  if (validIds.length === 0) throw new Error('请选择要添加到成片的视频、图片、音频或分组节点');

  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  for (const id of validIds) {
    if (resolveContainerKind(byId.get(id)) !== 'storyboard-group') continue;
    const shots = expandPlayableLeafNodes([id], state.nodes).filter(node => isAiVideoNode(node) || isVideoNode(node));
    if (!shots.length || shots.some(node => !readWorkflowMedia(node))) throw new Error('请先完成全部分镜视频，再预览成片');
  }
  if (!expandPlayableLeafNodes(validIds, state.nodes).some(readWorkflowMedia)) throw new Error('所选节点没有可预览的媒体');
  let filmNode = state.nodes.find((n) => (isVideoNode(n) || isAiVideoNode(n)) && n.data.filmPreview === true);
  let nextNodes = [...state.nodes];

  if (!filmNode) {
    const anchors = validIds.map((id) => byId.get(id)!);
    const rightX = Math.max(...anchors.map((a) => getAbsolutePos(a, byId).x + getNodeBoxSize(a).width));
    const topY = Math.min(...anchors.map((a) => getAbsolutePos(a, byId).y));
    filmNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, { x: rightX + 160, y: topY }, {
      displayName: '成片预览',
      filmPreview: true,
    } as Partial<CanvasNodeData>);
    nextNodes.push(filmNode);
  }

  const nextEdges = [...state.edges];
  for (const srcId of validIds) {
    if (nextEdges.some((e) => e.source === srcId && e.target === filmNode!.id)) continue;
    nextEdges.push(workflowReferenceEdge(`e-${srcId}-${filmNode.id}`, srcId, filmNode.id));
  }

  const allConnectedIds = nextEdges
    .filter((e) => e.target === filmNode!.id)
    .map((e) => e.source);
  const leaves = expandPlayableLeafNodes(allConnectedIds, nextNodes).filter(readWorkflowMedia);
  await syncNodesIntoClipHost(leaves);

  const segments = leaves.map((leaf) => ({
    id: `seg-${leaf.id}`,
    nodeId: leaf.id,
    title: resolveNodeDisplayName(leaf.type, leaf.data),
    durationSeconds: typeof leaf.data.durationSeconds === 'number' && leaf.data.durationSeconds > 0
      ? leaf.data.durationSeconds
      : typeof leaf.data.storyboardDurationSeconds === 'number' && leaf.data.storyboardDurationSeconds > 0
        ? leaf.data.storyboardDurationSeconds
        : 4,
  }));

  nextNodes = nextNodes.map((n) => {
    if (n.id === filmNode!.id) {
      return {
        ...n,
        selected: true,
        data: { ...n.data, filmTimelineSegments: segments } as CanvasNodeData,
      };
    }
    return n.selected ? { ...n, selected: false } : n;
  });

  state.commitGraphTransaction({
    expectedRevision: state.revision,
    nodes: nextNodes,
    edges: nextEdges,
    selectedNodeId: filmNode.id,
  });
  saveProjectSnapshot();
  void canvasCommandRegistry.execute({
    type: 'viewport.focus',
    version: CANVAS_COMMAND_VERSION,
    input: { nodeIds: [filmNode.id], select: true },
  }, 'ui');
  return filmNode.id;
}

export async function openClipEditorForFilmNode(filmNodeId?: string): Promise<void> {
  if (filmNodeId) {
    const state = useCanvasStore.getState();
    const connectedIds = state.edges.filter((e) => e.target === filmNodeId).map((e) => e.source);
    const leaves = expandPlayableLeafNodes(connectedIds.length ? connectedIds : [filmNodeId], state.nodes);
    if (leaves.length > 0) await syncNodesIntoClipHost(leaves);
  }
  openClipWorkspacePanel();
}

/**
 * Spherical equirectangular-to-perspective capture for Panorama / 360° images.
 */
export async function capturePanoramaPerspectives(
  nodeId: string,
  mode: 'current' | 'four' | 'twelve',
): Promise<string[]> {
  const state = useCanvasStore.getState();
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('全景图节点不存在');
  const sourceUrl = typeof node.data.imageUrl === 'string' && node.data.imageUrl
    ? node.data.imageUrl
    : typeof node.data.previewImageUrl === 'string' && node.data.previewImageUrl
      ? node.data.previewImageUrl
      : '';
  if (!sourceUrl) throw new Error('当前节点暂无可截取的全景图片');

  const baseYaw = isPanoramaNode(node) && typeof node.data.initialYaw === 'number' ? node.data.initialYaw : 0;
  const basePitch = isPanoramaNode(node) && typeof node.data.initialPitch === 'number' ? node.data.initialPitch : 0;
  const fovDeg = isPanoramaNode(node) && typeof node.data.initialFov === 'number' ? node.data.initialFov : 75;

  const angles: Array<{ yaw: number; label: string }> = mode === 'current'
    ? [{ yaw: baseYaw, label: '当前视角' }]
    : mode === 'four'
      ? [
          { yaw: 0, label: '正前视角' },
          { yaw: 90, label: '右侧视角' },
          { yaw: 180, label: '正后视角' },
          { yaw: 270, label: '左侧视角' },
        ]
      : Array.from({ length: 12 }, (_, idx) => ({ yaw: idx * 30, label: `环绕 ${idx * 30}°` }));

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法加载全景原图进行视角投影'));
    el.src = sourceUrl;
  });

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = Math.min(2048, Math.max(1, img.naturalWidth || 1024));
  srcCanvas.height = Math.min(1024, Math.max(1, img.naturalHeight || 512));
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw new Error('Canvas 2D 上下文不可用');
  srcCtx.drawImage(img, 0, 0, srcCanvas.width, srcCanvas.height);
  const srcData = srcCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height).data;

  const outW = 640;
  const outH = 360;
  const fovRad = (fovDeg * Math.PI) / 180;
  const focal = (outW / 2) / Math.tan(fovRad / 2);
  const pitchRad = (basePitch * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const renderedSources: Array<{ url: string; label: string }> = [];
  for (const angle of angles) {
    const yawRad = (angle.yaw * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext('2d')!;
    const outImg = outCtx.createImageData(outW, outH);
    const dst = outImg.data;

    for (let py = 0; py < outH; py++) {
      const ny = (outH / 2 - py);
      for (let px = 0; px < outW; px++) {
        const nx = (px - outW / 2);
        const nz = focal;
        const len = Math.hypot(nx, ny, nz);
        let dx = nx / len;
        const dy = (ny / len) * cosP + (nz / len) * sinP;
        const dz = -(ny / len) * sinP + (nz / len) * cosP;
        const wx = dx * cosY + dz * sinY;
        const wz = -dx * sinY + dz * cosY;
        dx = wx;

        const lon = Math.atan2(dx, wz);
        const lat = Math.asin(Math.max(-1, Math.min(1, dy)));
        const u = ((lon / (2 * Math.PI)) + 0.5) * srcCanvas.width;
        const v = (0.5 - (lat / Math.PI)) * srcCanvas.height;
        const sx = ((Math.floor(u) % srcCanvas.width) + srcCanvas.width) % srcCanvas.width;
        const sy = Math.max(0, Math.min(srcCanvas.height - 1, Math.floor(v)));
        const sIdx = (sy * srcCanvas.width + sx) * 4;
        const dIdx = (py * outW + px) * 4;
        dst[dIdx] = srcData[sIdx];
        dst[dIdx + 1] = srcData[sIdx + 1];
        dst[dIdx + 2] = srcData[sIdx + 2];
        dst[dIdx + 3] = 255;
      }
    }
    outCtx.putImageData(outImg, 0, 0);
    const blob = await new Promise<Blob | null>((res) => outCanvas.toBlob(res, 'image/png'));
    let persistedUrl = '';
    if (blob) {
      try { persistedUrl = await persistAssetBlob(blob); } catch { /* fallback to data url */ }
    }
    if (!persistedUrl) persistedUrl = outCanvas.toDataURL('image/png');
    renderedSources.push({ url: persistedUrl, label: angle.label });
  }

  const latest = useCanvasStore.getState();
  const byId = new Map(latest.nodes.map((n) => [n.id, n]));
  const basePos = getAbsolutePos(node, byId);
  const baseSize = getNodeBoxSize(node);
  const cols = renderedSources.length === 1 ? 1 : renderedSources.length <= 4 ? 2 : 4;

  const createdNodes: CanvasNode[] = renderedSources.map((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    return canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, {
      x: basePos.x + baseSize.width + 120 + col * 340,
      y: basePos.y + row * 230,
    }, {
      displayName: `${resolveNodeDisplayName(node.type, node.data)} · ${item.label}`,
      imageUrl: item.url,
      previewImageUrl: item.url,
      aspectRatio: '16:9',
    } as Partial<CanvasNodeData>);
  });

  const createdEdges: CanvasEdge[] = createdNodes.map((targetNode) => ({
    id: `e-pano-${nodeId}-${targetNode.id}`,
    source: nodeId,
    target: targetNode.id,
    sourceHandle: 'source',
    targetHandle: 'target',
    type: 'disconnectableEdge',
    data: { provenance: 'process', operation: 'panorama-capture' },
  }));

  latest.commitGraphTransaction({
    expectedRevision: latest.revision,
    nodes: [...latest.nodes, ...createdNodes],
    edges: [...latest.edges, ...createdEdges],
    selectedNodeId: createdNodes[0]?.id ?? nodeId,
  });
  saveProjectSnapshot();
  return createdNodes.map((n) => n.id);
}

/** Sanitize common user URL typos (e.g. `https://www,baidu.com` or `www。baidu。com` -> `https://www.baidu.com`). */
export function sanitizeWebLinkUrl(rawUrl: string): string {
  let cleaned = rawUrl
    .trim()
    .replace(/^https?[：:]\/\//i, (m) => m.replace('：', ':'))
    .replace(/[。，]/g, '.');
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  const schemeMatch = /^(https?:\/\/)([^/?#]+)(.*)$/i.exec(cleaned);
  if (schemeMatch) {
    cleaned = `${schemeMatch[1]}${schemeMatch[2].replace(/,/g, '.')}${schemeMatch[3]}`;
  }
  return cleaned;
}

/** Fetch webpage title, summary, body excerpt & X-Frame-Options-free HTML via Tauri Rust backend (with browser fallback). */
export async function fetchWebLinkMetadata(rawUrl: string): Promise<{
  normalizedUrl: string;
  hostname: string;
  title: string;
  description: string;
  textExcerpt?: string;
  renderableHtml?: string;
  previewImageUrl?: string;
  fetchFailed?: boolean;
}> {
  const normalizedUrl = sanitizeWebLinkUrl(rawUrl);
  let hostname = normalizedUrl;
  let pathTitle = '';
  try {
    const parsed = new URL(normalizedUrl);
    hostname = parsed.hostname;
    const seg = decodeURIComponent(parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean).pop() || '');
    if (seg) pathTitle = seg.replace(/[-_]+/g, ' ');
  } catch { /* ignore invalid URL */ }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const dto = await invoke<{
      finalUrl: string;
      title: string;
      description: string;
      textExcerpt: string;
      renderableHtml: string;
      previewImageUrl?: string;
    }>('fetch_web_page_preview', { url: normalizedUrl });
    if (dto && (dto.title || dto.renderableHtml)) {
      let finalHost = hostname;
      try { finalHost = new URL(dto.finalUrl || normalizedUrl).hostname; } catch { /* ignore */ }
      return {
        normalizedUrl: dto.finalUrl || normalizedUrl,
        hostname: finalHost,
        title: dto.title || finalHost,
        description: dto.description || dto.textExcerpt.slice(0, 140) || finalHost,
        textExcerpt: dto.textExcerpt,
        renderableHtml: dto.renderableHtml,
        previewImageUrl: dto.previewImageUrl || undefined,
      };
    }
  } catch {
    // Non-Tauri test/browser environment — fall back to browser fetch below
  }

  try {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 3500);
    const res = await fetch(normalizedUrl, { signal: controller.signal, mode: 'cors' });
    globalThis.clearTimeout(timer);
    if (res.ok) {
      const html = (await res.text()).slice(0, 64_000);
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
        ?? /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html);
      const descMatch = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html)
        ?? /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i.exec(html);
      const imgMatch = /<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/i.exec(html);
      const fetchedTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim();
      const fetchedDesc = descMatch?.[1]?.replace(/\s+/g, ' ').trim();
      let previewImageUrl: string | undefined;
      if (imgMatch?.[1]) {
        try { previewImageUrl = new URL(imgMatch[1].trim(), normalizedUrl).toString(); } catch { /* ignore */ }
      }
      if (fetchedTitle) {
        return {
          normalizedUrl,
          hostname,
          title: fetchedTitle,
          description: fetchedDesc || hostname,
          renderableHtml: html,
          previewImageUrl,
        };
      }
    }
  } catch {
    // Cross-origin sites without CORS headers fall back to CORS-enabled OpenGraph metadata endpoint below.
  }

  try {
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 4500);
    const mlRes = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(normalizedUrl)}`, {
      signal: controller.signal,
    });
    globalThis.clearTimeout(timer);
    if (mlRes.ok) {
      const json = (await mlRes.json()) as {
        status?: string;
        data?: { title?: string; description?: string; image?: { url?: string } };
      };
      const mlTitle = json.data?.title?.trim();
      const mlDesc = json.data?.description?.trim();
      const mlImage = json.data?.image?.url?.trim();
      if (mlTitle) {
        return {
          normalizedUrl,
          hostname,
          title: mlTitle,
          description: mlDesc || hostname,
          previewImageUrl: mlImage || undefined,
        };
      }
    }
  } catch {
    // Offline fallback below
  }

  return {
    normalizedUrl,
    hostname,
    title: pathTitle ? `${hostname} · ${pathTitle}` : hostname,
    description: '',
    fetchFailed: true,
  };
}
