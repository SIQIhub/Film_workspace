import { isTauri } from '@tauri-apps/api/core';
import { normalizeGenerationJobResults, type GenerationJobStatus, type GenerationJobResult } from '@/commands/ai';
import { detectImageFacesNative } from '@/commands/faceDetect';
import { useCanvasStore, type CanvasNode, type CanvasNodeData } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, EXPORT_RESULT_NODE_DEFAULT_WIDTH, EXPORT_RESULT_NODE_LAYOUT_HEIGHT, isEmptySceneAsset } from '../../domain/canvasNodes';
import { captureGenerationContext, generationCanvasMutations } from './canvasMutations';
import { persistAssetMedia } from '@/features/assets/application/assetMediaStorage';
import { onGenerationSucceeded } from '@/features/qa/application/qaEventTriggers';

const IN_PLACE_GENERATOR_NODE_TYPES = new Set<string>([
  CANVAS_NODE_TYPES.imageEdit,
  CANVAS_NODE_TYPES.aiVideo,
  CANVAS_NODE_TYPES.aiAudio,
  CANVAS_NODE_TYPES.aiText,
  CANVAS_NODE_TYPES.panorama,
]);

export const DEDICATED_RESULT_NODE_TYPES = new Set<string>([
  CANVAS_NODE_TYPES.exportImage,
  CANVAS_NODE_TYPES.video,
  CANVAS_NODE_TYPES.audio,
  CANVAS_NODE_TYPES.jsonCard,
  CANVAS_NODE_TYPES.panorama,
  CANVAS_NODE_TYPES.blueprint,
]);

export function isGenerationResultNode(node: CanvasNode): boolean {
  return DEDICATED_RESULT_NODE_TYPES.has(node.type) || IN_PLACE_GENERATOR_NODE_TYPES.has(node.type);
}
function hasJob(node: CanvasNode, jobId: string): boolean {
  const data = node.data as Record<string, unknown>;
  return (data.generationJobId || data.generationLastJobId) === jobId;
}
function nodeType(kind: GenerationJobResult['kind']) {
  return kind === 'image' ? CANVAS_NODE_TYPES.exportImage : kind === 'video' ? CANVAS_NODE_TYPES.video
    : kind === 'audio' ? CANVAS_NODE_TYPES.audio : kind === 'model' ? CANVAS_NODE_TYPES.blueprint : CANVAS_NODE_TYPES.jsonCard;
}
function resultPatch(result: GenerationJobResult, existing?: CanvasNode): Partial<CanvasNodeData> {
  if (result.kind === 'image') return { imageUrl: result.source, previewImageUrl: result.source };
  if (result.kind === 'video') return { videoUrl: result.source, localVideoUrl: result.source };
  if (result.kind === 'audio') return { audioUrl: result.source, localAudioUrl: result.source, audioFormat: result.metadata?.format, audioMetadata: result.metadata, ...(typeof result.metadata?.duration === 'number' ? { durationSeconds: result.metadata.duration } : {}) };
  if (result.kind === 'model') {
    const importedModelId = result.importedModelId ?? result.source;
    const items = (existing?.data as { items?: { importedModelId?: string }[] } | undefined)?.items;
    if (items?.some((item) => item.importedModelId === importedModelId)) return {};
    return { items: [{ id: `model:${importedModelId}`, label: '模型', x: 0, y: 0, color: '#b8b8b8', importedModelId }] };
  }
  return { content: result.source, rawContent: result.source, parsedJson: null, isStreaming: false };
}

const faceChecks = new Map<string, { source: string; jobId: unknown; context: ReturnType<typeof captureGenerationContext>; pending: Promise<void> }>();

export async function checkPublishedAssetFaces(nodeId: string, source: string): Promise<void> {
  if (!isTauri()) return;
  const data = useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data;
  if (!data || data.imageUrl !== source || (data.assetType !== 'character' && !isEmptySceneAsset(data))) return;
  const jobId = data.generationLastJobId;
  const key = JSON.stringify([useProjectStore.getState().currentProjectId, nodeId]);
  const existing = faceChecks.get(key);
  if (existing?.source === source && existing.jobId === jobId && existing.context.isCurrent()) return existing.pending;
  if (data.qaFaceCheckedSource === source && typeof data.detectedFaceCount === 'number') return;
  const context = captureGenerationContext(nodeId);
  const mutations = generationCanvasMutations(typeof data.generationAgentTurnId === 'string' ? data.generationAgentTurnId : undefined, context);
  const update = (patch: Partial<CanvasNodeData>) => {
    const current = useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data;
    if (current?.imageUrl === source && current.generationLastJobId === jobId && !current.generationJobId) {
      mutations.updateNodeData(nodeId, { ...patch, qaFaceCheckedSource: source });
    }
  };
  const pending = detectImageFacesNative({ source })
    .then((out) => {
      const faceCount = out.faces.length;
      const qaFaceIssue = data.assetType === 'character' && faceCount === 0
        ? '未检测到清晰人脸，建议重抽'
        : isEmptySceneAsset(data) && faceCount > 0
          ? '无人空镜检测到人物穿帮'
          : null;
      update({ detectedFaceCount: faceCount, qaFaceIssue, qaFaceCheckError: null });
    })
    .catch(() => update({ detectedFaceCount: null, qaFaceIssue: null, qaFaceCheckError: '人脸检测失败，未取得质检结论' }))
    .finally(() => { context.dispose(); if (faceChecks.get(key)?.pending === pending) faceChecks.delete(key); });
  faceChecks.set(key, { source, jobId, context, pending });
  return pending;
}

/** Already-materialized outputs are projected once per job, including mixed-media tail frames. */
export async function publishGenerationJobResults(anchorId: string, job: GenerationJobStatus, preparesPrimaryImage = false, recovery?: {
  nodes: readonly CanvasNode[];
  legacyResultIndexes?: ReadonlyMap<string, number>;
}): Promise<string[]> {
  let state = useCanvasStore.getState();
  const anchor = state.nodes.find((node) => node.id === anchorId);
  // A withdrawn/deleted placeholder is not permission to resurrect its results.
  if (!anchor) return [];
  if (!isGenerationResultNode(anchor)) throw new Error(`结果节点 ${anchorId} 类型已变化，未报告成功。`);
  if (!hasJob(anchor, job.job_id)) throw new Error('原节点已关联另一项任务，未写入旧结果');
  let results = normalizeGenerationJobResults(job).map(result => ({ ...result }));
  if (!results.length) throw new Error('结果已取回，但本机媒体路径为空，未报告成功。');
  const context = captureGenerationContext(anchorId);
  const initialJobId = anchor.data.generationJobId;
  const initialLastJobId = anchor.data.generationLastJobId;
  try {
    // A runtime blob URL is only a view of the job's bytes, never a durable canvas reference.
    for (const result of results) {
      if (result.kind === 'image' || result.kind === 'video' || result.kind === 'audio') {
        result.source = await persistAssetMedia(result.source, false, result.kind);
      }
    }
    state = useCanvasStore.getState();
    const current = state.nodes.find(node => node.id === anchorId);
    if (!context.isCurrent() || !current
      || current.data.generationJobId !== initialJobId
      || current.data.generationLastJobId !== initialLastJobId) {
      throw new Error('保存结果期间项目或结果节点已改变，未写入当前画布');
    }
    const agentTurnId = typeof anchor.data.generationAgentTurnId === 'string' ? anchor.data.generationAgentTurnId : undefined;
    const mutations = generationCanvasMutations(agentTurnId);
    const rawAssociated = state.nodes.filter((node) => isGenerationResultNode(node) && hasJob(node, job.job_id));
    const hasDedicatedAssociated = rawAssociated.some((node) => DEDICATED_RESULT_NODE_TYPES.has(node.type));
    const associated = hasDedicatedAssociated
      ? rawAssociated.filter((node) => DEDICATED_RESULT_NODE_TYPES.has(node.type) || Number.isInteger(node.data.batchIndex))
      : rawAssociated;
    const anchorData = anchor.data as Record<string, unknown>;
    const mediaKitScenes = anchorData.mediaKitTool === 'segment-scenes' ? results.filter(result => result.kind === 'video').map((result, index) => ({
      videoUrl: result.source, label: String(result.metadata?.label || `片段 ${index + 1}`),
      startSeconds: Number(result.metadata?.startSeconds), endSeconds: Number(result.metadata?.endSeconds),
    })) : undefined;
    // Keep downloaded clips durable on the report until the user selects which ones to add.
    if (mediaKitScenes) results = results.filter(result => result.kind === 'text');
    const sourceId = IN_PLACE_GENERATOR_NODE_TYPES.has(anchor.type)
      ? anchorId
      : state.edges.find((edge) => edge.target === anchorId)?.source;
    const batchId = typeof anchorData.batchId === 'string' ? anchorData.batchId : job.job_id;
    const requested = recovery && new Set(recovery.nodes.map(node => node.id));
    if (recovery?.nodes.some(previous => !state.nodes.some(node => node.id === previous.id && node.type === previous.type
      && node.data.generationJobId === previous.data.generationJobId && node.data.generationLastJobId === previous.data.generationLastJobId))) {
      throw new Error('保存结果期间项目或结果节点已改变，未写入当前画布');
    }
    const targets = requested ? associated.filter(node => requested.has(node.id)) : associated;
    const existingOnly = requested && associated.some(node => !requested.has(node.id) || !node.data.generationJobId);
    const indexOf = (node: CanvasNode) => {
      const index = results.length === 1 ? 0 : node.data.batchIndex ?? recovery?.legacyResultIndexes?.get(node.id);
      return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < results.length ? index : undefined;
    };
    const plan: { index: number; node?: CanvasNode }[] = [];
    if (existingOnly) {
      for (const node of targets) {
        const index = indexOf(node);
        if (index === undefined) throw new Error('无法核对原结果的序号，已保留画布素材。');
        plan.push({ index, node });
      }
      if (!plan.length) throw new Error('当前画布没有与原任务关联的结果节点。');
    } else {
      const existing = new Map<number, CanvasNode>();
      const unindexed = targets.filter(node => {
        const index = indexOf(node);
        if (index === undefined) return true;
        if (!existing.has(index)) existing.set(index, node);
        return false;
      });
      results.forEach((_, index) => plan.push({ index, node: existing.get(index) ?? unindexed.shift() }));
    }
    const nodeIds: string[] = [];
    for (const { index, node } of plan) {
      const result = results[index];
      const preserveExistingName = Boolean(
        node
        && IN_PLACE_GENERATOR_NODE_TYPES.has(node.type)
        && typeof node.data.displayName === 'string'
        && node.data.displayName.trim(),
      );
      const common: Partial<CanvasNodeData> = {
        isGenerating: false, generationJobState: 'succeeded', generationStartedAt: null,
        generationJobPhase: 'done', generationLastJobId: job.job_id, generationJobId: null,
        generationProviderId: null, generationClientSessionId: null,
        generationError: null, generationErrorDetails: null, generationRetryResultUrl: null,
        generationFailure: null,
        generationRetryRequestedAt: null, generationSafeRecoveryAvailable: false,
        generationJobUpdatedAt: job.updated_at ?? Date.now(),
        sourcePrompt: typeof anchorData.sourcePrompt === 'string' ? anchorData.sourcePrompt : '',
        ...(!preserveExistingName && typeof result.metadata?.label === 'string' ? { displayName: result.metadata.label } : {}),
        ...(mediaKitScenes ? { mediaKitScenes } : {}),
        ...(results.length > 1 ? { batchId, batchIndex: index, batchTotal: results.length } : {}),
        ...resultPatch(result, node),
      };
      if (!node) {
        const id = mutations.addNode(nodeType(result.kind), state.findNodePosition(anchorId, EXPORT_RESULT_NODE_DEFAULT_WIDTH, EXPORT_RESULT_NODE_LAYOUT_HEIGHT), common);
        if (sourceId) mutations.addEdge(sourceId, id, { provenance: 'generationResult' });
        nodeIds.push(id);
        continue;
      }
      const sameKind = node.type === nodeType(result.kind)
        || (result.kind === 'image' && (node.type === CANVAS_NODE_TYPES.panorama || node.type === CANVAS_NODE_TYPES.imageEdit))
        || (result.kind === 'video' && node.type === CANVAS_NODE_TYPES.aiVideo)
        || (result.kind === 'audio' && node.type === CANVAS_NODE_TYPES.aiAudio)
        || (result.kind === 'text' && node.type === CANVAS_NODE_TYPES.aiText);
      if (sameKind) {
        mutations.updateNodeData(node.id, common);
      } else {
        mutations.replaceNodeType(node.id, nodeType(result.kind), { ...node.data, ...common });
      }
      if (result.kind === 'image' && node.type === CANVAS_NODE_TYPES.imageEdit && !(preparesPrimaryImage && node.id === anchorId)) {
        void checkPublishedAssetFaces(node.id, result.source);
      }
      nodeIds.push(node.id);
    }
    onGenerationSucceeded(nodeIds, agentTurnId);
    return nodeIds;
  } finally { context.dispose(); }
}
