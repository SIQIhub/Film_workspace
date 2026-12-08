import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { createCharacterCardCommand } from '@/features/characters/application/characterReferences';
import { canvasNodeFactory } from '../../application/canvasServices';
import { collectInputReferences, graphReferenceKey } from '../../application/graphReferenceResolver';
import { processMediaEdit } from '../../application/media';
import { resolveVideoNodeResult } from '../../application/videoNodeResult';
import { pickVideoModelConfig } from '../../application/videoModelSelection';
import type { VideoCatalogEntry } from '../../application/videoModelCatalog';
import { CANVAS_NODE_TYPES, isAiVideoNode, type CanvasEdge } from '../../domain/canvasNodes';
import { batchData } from './hostGraph';
import { mapBatchStoryboardRows } from './hostStoryboard';
import { storyboardKeyframeTime } from './canvas-batch-storyboard';
import type { StoryboardRow } from './storyboard-model';

/** Source canvas-project-domain.storyboardRowVideoPrompt; creation never enqueues generation. */
export function storyboardVideoPrompt(row: StoryboardRow): string {
  const base = (row.videoMotionPrompt || row.plotDescription || '').trim();
  if (!base) return '';
  const sound = (value: string) => /^(?:[-—/]|无|暂无|无台词|无旁白|无对白|无音效|（无）|\(无\))$/.test(value.trim()) ? '' : value.trim();
  const dialogue = sound(row.dialogue), audio = sound(row.audioEffects);
  return [base, dialogue && !base.includes(dialogue) ? `台词/旁白：${dialogue}` : '', audio && !base.includes(audio) ? `音效：${audio}` : ''].filter(Boolean).join('\n');
}

function bindingIds(row: StoryboardRow): string[] {
  return row.assetBindings.flatMap(binding => binding && typeof binding === 'object' && 'nodeId' in binding && typeof binding.nodeId === 'string' ? [binding.nodeId] : []);
}
function characterIds(row: StoryboardRow): string[] {
  return row.characters.flatMap(character => {
    if (!character || typeof character !== 'object') return [];
    const value = character as Record<string, unknown>;
    const id = value.characterId || value.characterAssetId;
    return typeof id === 'string' && id ? [id] : [];
  });
}
const ownedEdge = (edge: CanvasEdge, tableId: string, rowId: string) => edge.data?.storyboardTableId === tableId && edge.data?.storyboardRowId === rowId;

/** Source script materializer projected into existing batchTable + aiVideoNode, in one host transaction. */
export async function createBatchVideoDrafts(tableId: string, options: { catalog?: readonly VideoCatalogEntry[]; signal?: AbortSignal; onProgress?(fraction: number): void } = {}): Promise<string[]> {
  const initial = useCanvasStore.getState();
  const projectId = useProjectStore.getState().currentProjectId;
  const tableNode = initial.nodes.find(node => node.id === tableId);
  const data = batchData(tableNode), table = data?.batchTable;
  if (!tableNode || !table || table.contentKind !== 'storyboard') throw new Error('当前表格不是结构化分镜表');
  if (tableNode.draggable === false || data.enabled === false) throw new Error('请先解锁并启用分镜表');
  const rows = mapBatchStoryboardRows(table);
  if (!rows.length) throw new Error('当前表格没有启用的分镜行');
  const characters = useCharacterLibraryStore.getState().characters;
  const verify = () => {
    if (options.signal?.aborted) throw new Error('已取消创建视频脚本');
    if (useProjectStore.getState().currentProjectId !== projectId || useCanvasStore.getState().revision !== initial.revision
      || useCharacterLibraryStore.getState().characters !== characters) throw new Error('画布、原件或角色已改变，请重新创建视频脚本');
  };
  verify();
  let nodes = [...initial.nodes], edges = [...initial.edges];
  const sourceIds = [...new Set([...(table.storyboardSourceNodeIds || []), ...edges.filter(edge => edge.target === tableId && edge.data?.relation !== 'batch-output').map(edge => edge.source)])];
  const videoSource = sourceIds.map(id => resolveVideoNodeResult(id, nodes, edges)).find(Boolean);
  const original = videoSource && (videoSource.data.localVideoUrl || videoSource.data.videoUrl);
  const frameByTime = new Map<number, string>();
  const positions = initial.findNodePositions(tableId, rows.length, 384, 280);
  const videoIds: string[] = [];

  for (const [index, row] of rows.entries()) {
    verify();
    const existing = nodes.find(node => isAiVideoNode(node) && node.data.sourceBatchTableId === tableId && node.data.sourceBatchRowId === row.id);
    if (existing?.data.isGenerating || existing?.draggable === false || existing?.data.enabled === false) throw new Error(`镜头 ${row.shotNumber} 正在生成、已锁定或停用`);
    if (row.sourceStartMs !== undefined && row.sourceEndMs !== undefined && row.sourceEndMs <= row.sourceStartMs) throw new Error(`镜头 ${row.shotNumber} 的原片起止时间无效`);
    const time = storyboardKeyframeTime(row);
    if (time !== undefined && videoSource && typeof original === 'string') {
      if (typeof videoSource.data.durationSeconds === 'number' && (time > videoSource.data.durationSeconds * 1000 || (row.sourceEndMs ?? 0) > videoSource.data.durationSeconds * 1000)) throw new Error(`镜头 ${row.shotNumber} 的时间超出原片时长`);
      let frameId = frameByTime.get(time) || nodes.find(node => node.data.videoFrameSourceNodeId === videoSource.id && node.data.videoFrameSource === original && node.data.videoFrameTimeMs === time && node.data.imageUrl)?.id;
      if (!frameId) {
        const processed = await processMediaEdit(original, { kind: 'video.captureFrame', timeSeconds: time / 1000 }, { signal: options.signal, verifySource: verify });
        verify();
        const image = processed.outputs.find(output => output.kind === 'image');
        if (!image?.width || !image.height) throw new Error(`镜头 ${row.shotNumber} 抽帧失败`);
        const source = await persistAssetBlob(image.blob);
        verify();
        const frame = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, { x: positions[index].x - 300, y: positions[index].y }, {
          displayName: `镜头 ${row.shotNumber} · ${time / 1000}s`, imageUrl: source, previewImageUrl: null, aspectRatio: `${image.width}:${image.height}`,
          videoFrameSourceNodeId: videoSource.id, videoFrameSource: original, videoFrameTimeMs: time,
        });
        nodes.push(frame); frameId = frame.id;
      }
      frameByTime.set(time, frameId); row.imageNodeId = frameId;
    }
    const sourceRow = table.rows.find(candidate => candidate.id === row.id)!;
    const referenceIds = new Set([...sourceIds, ...sourceRow.inputNodeIds, ...(sourceRow.textNodeIds || []), ...bindingIds(row), ...(row.imageNodeId ? [row.imageNodeId] : [])].filter(Boolean));
    for (const characterId of characterIds(row)) {
      let card = nodes.find(node => node.data.characterId === characterId && node.data.variant === 'character');
      if (!card) {
        const character = characters.find(item => item.id === characterId);
        if (!character) throw new Error(`镜头 ${row.shotNumber} 引用的角色已不存在`);
        const command = createCharacterCardCommand(character, { x: tableNode.position.x - 380, y: tableNode.position.y + index * 300 });
        card = canvasNodeFactory.createNode(command.input.nodeType, command.input.position, { ...command.input.configuration });
        nodes.push(card);
      }
      referenceIds.add(card.id);
    }
    referenceIds.delete(tableId);
    referenceIds.delete(existing?.id || '');
    for (const id of referenceIds) if (!nodes.some(node => node.id === id)) throw new Error(`镜头 ${row.shotNumber} 的引用素材已不存在`);
    const currentConfig = existing && isAiVideoNode(existing) ? existing.data.modelConfig : undefined;
    const entry = options.catalog?.find(item => item.id === currentConfig?.entryId) || options.catalog?.find(item => item.usable);
    const config = existing && isAiVideoNode(existing) ? existing.data.modelConfig : entry ? pickVideoModelConfig(entry, undefined) : undefined;
    const prompt = storyboardVideoPrompt(row);
    if (!prompt) throw new Error(`镜头 ${row.shotNumber} 缺少视频提示词`);
    const nextData = {
      ...(existing?.data || {}), displayName: existing?.data.displayName || `${table.storyboardTitle || '视频脚本'} · 镜头 ${row.shotNumber}`,
      prompt, modelConfig: config ? { ...config, duration: String(row.durationSeconds) } : undefined,
      sourceBatchTableId: tableId, sourceBatchRowId: row.id, storyboardDurationSeconds: row.durationSeconds,
      storyboardRow: structuredClone(row), storyboardSourceNodeIds: sourceIds,
      videoReferenceMode: 'all' as const, videoStartFrameNodeId: row.imageNodeId, referenceSlots: undefined,
      sourceStartMs: row.sourceStartMs, sourceEndMs: row.sourceEndMs, keyframeTimeMs: time,
    };
    const draft = existing ? { ...existing, data: nextData } : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, positions[index], nextData);
    nodes = existing ? nodes.map(node => node.id === existing.id ? draft : node) : [...nodes, draft];
    row.videoNodeId = draft.id; videoIds.push(draft.id);
    // Prune only this materializer's references; manually attached edges are retained.
    edges = edges.filter(edge => !ownedEdge(edge, tableId, row.id) || edge.target !== draft.id || (edge.source === tableId || referenceIds.has(edge.source)));
    for (const id of [tableId, ...referenceIds]) {
      if (edges.some(edge => edge.source === id && edge.target === draft.id)) continue;
      edges.push({ id: crypto.randomUUID(), source: id, target: draft.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge',
        data: { relation: id === tableId ? 'storyboard-output' : 'storyboard-asset-reference', storyboardTableId: tableId, storyboardRowId: row.id } });
    }
    const references = collectInputReferences(draft.id, nodes, edges);
    const order = [...references.filter(ref => ref.sourceNodeId === row.imageNodeId), ...references.filter(ref => ref.sourceNodeId !== row.imageNodeId)].map(graphReferenceKey);
    nodes = nodes.map(node => node.id === draft.id ? { ...node, data: { ...node.data, videoReferenceOrder: order, storyboardRow: structuredClone(row) } } : node);
    options.onProgress?.((index + 1) / rows.length);
  }
  const updated = new Map(rows.map(row => [row.id, row]));
  const snapshots = (table.storyboardRows || []).map(row => row && typeof row === 'object' && 'id' in row && typeof row.id === 'string' ? updated.get(row.id) || row : row);
  const existingIds = new Set(snapshots.flatMap(row => row && typeof row === 'object' && 'id' in row ? [row.id] : []));
  nodes = nodes.map(node => node.id === tableId ? { ...node, data: { ...node.data, batchTable: { ...table, storyboardRows: [...snapshots, ...rows.filter(row => !existingIds.has(row.id))] } } } : node);
  verify();
  // Keep the table selected so a second click synchronizes the same stable row identities.
  if (initial.commitGraphTransaction({ expectedRevision: initial.revision, nodes, edges, selectedNodeId: tableId }) === null) throw new Error('画布已更新，请重试');
  const saved = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(saved.nodes, saved.edges, saved.currentViewport, saved.history);
  return videoIds;
}
