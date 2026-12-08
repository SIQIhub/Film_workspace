import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from './canvasServices';
import { createNodeMediaEditor, processMediaEdit, MediaEditError, type MediaEditOptions, type ProcessedMedia } from './media';
import { generatedVideoVersions, resolveVideoNodeResult } from './videoNodeResult';
import { CANVAS_NODE_TYPES, isVideoNode, isAiVideoNode, type AiVideoNodeData, type CanvasNode } from '../domain/canvasNodes';
import { resolveVideoCatalogInputSchema, type VideoCatalogEntry, type VideoModelConfigValue } from './videoModelCatalog';
import { pickVideoModelConfig } from './videoModelSelection';
import { prepareVideoNodeDataFromFile } from './videoUpload';
import { acquireGenerationSubmitLock, generationSubmitLockKey } from './generationSubmitLock';
import { collectInputReferences } from './graphReferenceResolver';
import { buildVideoRemakePrompt } from '../siqi/video/video-remake-prompt';
import { batchData } from '../siqi/batch/hostGraph';
import { mapBatchStoryboardRows } from '../siqi/batch/hostStoryboard';
import { storyboardAssetKind } from '../siqi/batch/storyboard-assets';
import { canvasPromptSummaryText } from '../siqi/canvas-resource-references';
import { videoReferenceDurationError } from '../siqi/video/video-reference-validation';

export type VideoActionTarget = { anchorId: string; sourceId: string; original: string; projectId: string | null };
export function requireVideoTarget(target: VideoActionTarget) {
  const state = useCanvasStore.getState();
  const owner = resolveVideoNodeResult(target.anchorId, state.nodes, state.edges);
  if (!owner || owner.id !== target.sourceId || (owner.data.localVideoUrl || owner.data.videoUrl) !== target.original || useProjectStore.getState().currentProjectId !== target.projectId) throw new Error('视频原件或画布已改变，请重新打开工具');
  return owner;
}

/** Reuses the visible result; an empty generator receives one owned result node. */
export async function replaceNodeVideo(anchorId: string, file?: File) {
  const initial = useCanvasStore.getState();
  const anchor = initial.nodes.find(node => node.id === anchorId);
  if (!isAiVideoNode(anchor) && !isVideoNode(anchor)) throw new Error('视频节点已不存在');
  const owner = resolveVideoNodeResult(anchorId, initial.nodes, initial.edges);
  const projectId = useProjectStore.getState().currentProjectId;
  const latest = generatedVideoVersions(anchorId, initial.nodes, initial.edges).latest;
  if (anchor.data.isGenerating || latest?.data.isGenerating) throw new Error('请等待视频生成结束');
  const upload = async (selected: File) => {
    const prepared = await prepareVideoNodeDataFromFile(selected);
    const release = acquireGenerationSubmitLock(generationSubmitLockKey(anchorId, 'generation-service'));
    if (!release) throw new Error('视频正在提交，请稍后上传');
    try {
      const state = useCanvasStore.getState();
      const current = state.nodes.find(node => node.id === anchorId);
      const currentOwner = resolveVideoNodeResult(anchorId, state.nodes, state.edges);
      const currentLatest = generatedVideoVersions(anchorId, state.nodes, state.edges).latest;
      if (!current || useProjectStore.getState().currentProjectId !== projectId || current.data.isGenerating || currentLatest?.data.isGenerating
        || currentLatest?.id !== latest?.id || currentOwner?.id !== owner?.id
        || (currentOwner?.data.localVideoUrl || currentOwner?.data.videoUrl) !== (owner?.data.localVideoUrl || owner?.data.videoUrl)) throw new Error('视频或画布已改变，请重新选择');
      const data = { ...prepared, sourcePrompt: '', sourceFileName: selected.name, isGenerating: false, generationError: null,
        generationJobId: null, generationJobState: undefined, generationJobPhase: null, generationStartedAt: null,
        generationElapsedMs: null, generationReferenceFailure: null, generationSafeRecoveryAvailable: false,
        generationLastJobId: owner?.data.generationLastJobId || owner?.data.generationJobId || null };
      if (owner || isVideoNode(current)) state.updateNodeData(owner?.id || current.id, data);
      else {
        const result = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, { x: current.position.x + (current.width || 384) + 100, y: current.position.y }, data);
        if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes: [...state.nodes, result], edges: [...state.edges,
          { id: crypto.randomUUID(), source: anchorId, target: result.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge', data: { provenance: 'generationResult' } }], selectedNodeId: anchorId }) === null) throw new Error('画布已更新，请重试');
      }
      const saved = useCanvasStore.getState();
      useProjectStore.getState().saveCurrentProject(saved.nodes, saved.edges, saved.currentViewport, saved.history);
    } finally { release(); }
  };
  if (file) return upload(file);
  return new Promise<void>((resolve, reject) => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'video/*';
    input.oncancel = () => resolve();
    input.onchange = () => { const selected = input.files?.[0]; if (!selected) resolve(); else void upload(selected).then(resolve, reject); };
    input.click();
  });
}
export async function extractVideoFrames(target: VideoActionTarget, timesMs: number[], options: MediaEditOptions = {}) {
  const times = [...new Set(timesMs.filter(time => Number.isFinite(time) && time >= 0))].sort((a,b) => a-b);
  if (!times.length || times.length > 30) throw new Error('请选择 1–30 帧');
  requireVideoTarget(target);
  const run = createNodeMediaEditor({ persist: persistAssetBlobOutput,
    process: async (source, _operation, opts) => {
      const outputs: ProcessedMedia['outputs'] = [];
      for (let index = 0; index < times.length; index++) {
        const result = await processMediaEdit(source, { kind: 'video.captureFrame', timeSeconds: times[index] / 1000 }, { ...opts, onProgress: fraction => opts.onProgress?.((index + fraction) / times.length) });
        outputs.push(...result.outputs.map(item => ({ ...item, sourceRange: { startSeconds: times[index] / 1000, endSeconds: times[index] / 1000 } })));
      }
      return { outputs, processing: 'image-transform' };
    } });
  return run(target.sourceId, { kind: 'video.captureFrame', timeSeconds: times[0] / 1000 }, { ...options, verifySource: () => requireVideoTarget(target) });
}
const persistAssetBlobOutput = async (output: ProcessedMedia['outputs'][number], signal?: AbortSignal) => {
  if (signal?.aborted) throw new MediaEditError('aborted');
  return persistAssetBlob(output.blob);
};
export async function extractVideoAudioRange(target: VideoActionTarget, startSeconds: number, endSeconds: number, options: MediaEditOptions = {}) {
  requireVideoTarget(target);
  const run = createNodeMediaEditor({ persist: persistAssetBlobOutput,
    process: async (source, _operation, opts) => {
      const trimmed = await processMediaEdit(source, { kind: 'video.trim', startSeconds, endSeconds }, { ...opts, onProgress: fraction => opts.onProgress?.(fraction * 0.6) });
      const clip = trimmed.outputs.find(row => row.kind === 'video');
      if (!clip) throw new MediaEditError('processing-failed');
      const url = URL.createObjectURL(clip.blob);
      try {
        const audio = await processMediaEdit(url, { kind: 'video.separateAudio' }, { ...opts, onProgress: fraction => opts.onProgress?.(0.6 + fraction * 0.4) });
        return { ...audio, outputs: audio.outputs.filter(row => row.kind === 'audio').map(row => ({ ...row, sourceRange: { startSeconds, endSeconds } })) };
      } finally { URL.revokeObjectURL(url); }
    } });
  return run(target.sourceId, { kind: 'video.separateAudio' }, { ...options, verifySource: () => requireVideoTarget(target) });
}

export function videoSourceGenerator(anchorId: string) {
  const { nodes, edges } = useCanvasStore.getState();
  const anchor = nodes.find(node => node.id === anchorId);
  if (isAiVideoNode(anchor)) return anchor;
  const candidates = [...new Set(edges.filter(edge => edge.target === anchorId).map(edge => edge.source))].flatMap(id => {
    const node = nodes.find(node => node.id === id);
    return isAiVideoNode(node) && generatedVideoVersions(node.id, nodes, edges).ready.some(result => result.id === anchorId) ? [node] : [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** SIQI's generation-settings action opens the saved draft, not a video-remake workflow. */
export function openVideoGenerationSettings(target: VideoActionTarget) {
  const source = requireVideoTarget(target);
  const state = useCanvasStore.getState();
  const assertEditable = (node: Pick<CanvasNode, 'data' | 'draggable'>) => {
    if (node.data.imagePositionLocked || node.draggable === false) throw new Error('请先解锁节点');
    if (node.data.isGenerating || node.data.fileUpload) throw new Error('请等待视频生成或上传结束');
  };
  assertEditable(source);
  const generator = videoSourceGenerator(target.anchorId);
  const associated = state.nodes.filter(isAiVideoNode).filter(node => node.data.videoSettingsSourceNodeId === source.id);
  if (!generator && associated.length > 1) throw new Error('关联了多个生成草稿，请直接选择要编辑的草稿');
  const existing = generator || associated[0];
  if (existing) {
    assertEditable(existing);
    if (generatedVideoVersions(existing.id, state.nodes, state.edges).latest?.data.isGenerating) throw new Error('请等待视频生成结束');
    state.setSelectedNodeIds([existing.id]);
    state.setSelectedNode(existing.id);
    return existing.id;
  }

  // Keep the association on the new draft so opening settings never mutates the original media/history.
  const data: Partial<AiVideoNodeData> = {
    prompt: typeof source.data.prompt === 'string' ? source.data.prompt : source.data.sourcePrompt || '',
    videoSettingsSourceNodeId: source.id,
  };
  const config = source.data.modelConfig;
  if (config && typeof config === 'object' && 'entryId' in config && typeof config.entryId === 'string'
    && 'duration' in config && typeof config.duration === 'string' && 'resolution' in config && typeof config.resolution === 'string') {
    data.modelConfig = structuredClone(config as AiVideoNodeData['modelConfig']);
  }
  for (const key of ['channelModeId', 'referenceSlots', 'extraParams', 'cameraControl', 'selectedPromptPresetId',
    'videoReferenceMode', 'videoReferenceOrder', 'videoStartFrameNodeId', 'videoEndFrameNodeId',
    'videoEffectId', 'videoMotionIds', 'composerFontSize', 'composerAutoLink'] as const) {
    if (source.data[key] !== undefined) Object.assign(data, { [key]: structuredClone(source.data[key]) });
  }
  const draft = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, state.findNodePosition(source.id, 560, 315), data);
  const references = state.edges.filter(edge => edge.target === source.id && edge.source !== source.id
    && edge.data?.provenance !== 'generationResult' && state.nodes.some(node => node.id === edge.source))
    .map(edge => ({ ...structuredClone(edge), id: crypto.randomUUID(), target: draft.id, selected: false }));
  if (state.commitGraphTransaction({ expectedRevision: state.revision,
    nodes: [...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), { ...draft, selected: true }],
    edges: [...state.edges, ...references], selectedNodeId: draft.id }) === null) throw new Error('画布已更新，请重试');
  const next = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(next.nodes, next.edges, next.currentViewport, next.history);
  return draft.id;
}

export function createVideoReferenceDraft(sourceId: string, entry: VideoCatalogEntry, prompt: string, channelModeId?: string, inheritedConfig?: VideoModelConfigValue) {
  const state = useCanvasStore.getState();
  const source = state.nodes.find(node => node.id === sourceId);
  const modeId = entry.modes?.length ? channelModeId : undefined;
  if (!isVideoNode(source) || !(source.data.localVideoUrl || source.data.videoUrl) || !entry.usable || !resolveVideoCatalogInputSchema(entry, modeId).video.enabled) throw new Error('请先选择支持参考视频的可用模型');
  const durationIssue = videoReferenceDurationError(entry, [source.data.durationSeconds ? source.data.durationSeconds * 1000 : undefined], modeId);
  if (durationIssue) throw new Error(durationIssue);
  const data: Partial<AiVideoNodeData> = { prompt, modelConfig: pickVideoModelConfig(entry, inheritedConfig), videoReferenceMode: 'all',
    ...(modeId ? { channelModeId: modeId } : {}) };
  const draft = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, { x: source.position.x + (source.width || 384) + 100, y: source.position.y }, data);
  const edge = { id: crypto.randomUUID(), source: source.id, target: draft.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' };
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes: [...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), { ...draft, selected: true }], edges: [...state.edges, edge], selectedNodeId: draft.id }) === null) throw new Error('画布已更新，请重试');
  const next = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(next.nodes, next.edges, next.currentViewport, next.history);
  return draft.id;
}

// Source canvas-video-remake.sourceShotNotes; retain only the uniquely related table.
function videoSourceShotNotes(source: Pick<CanvasNode, 'id' | 'data'>, anchorId: string) {
  const { nodes, edges } = useCanvasStore.getState();
  const destinations = new Set(edges.filter(edge => edge.source === source.id || edge.source === anchorId).map(edge => edge.target));
  const tables = nodes.filter(node => destinations.has(node.id)).flatMap(node => {
    const table = batchData(node)?.batchTable;
    const sources = table?.storyboardSourceNodeIds;
    return table?.contentKind === 'storyboard' && sources?.some(id => id === source.id || id === anchorId)
      && sources.every(id => id === source.id || id === anchorId || storyboardAssetKind(nodes.find(node => node.id === id)) === 'image') ? [table] : [];
  });
  if (tables.length !== 1) return [];
  const durationMs = typeof source.data.durationSeconds === 'number' ? source.data.durationSeconds * 1000 : 0;
  return mapBatchStoryboardRows(tables[0]).flatMap(row => {
    const { sourceStartMs: start, sourceEndMs: end } = row;
    if (start === undefined || end === undefined || !(start >= 0 && end > start) || (durationMs && end > durationMs)) return [];
    const details = [row.shotSize, row.camera, row.motion, row.performanceBlocking || row.plotDescription, row.timeBeats, row.continuityOut]
      .map(value => canvasPromptSummaryText(value).replaceAll('@', '')).filter(Boolean);
    return details.length ? [{ start, line: `${start / 1000}–${end / 1000} 秒｜${[...new Set(details)].join('，')}` }] : [];
  }).sort((a, b) => a.start - b.start).map(note => note.line);
}

function remakeImageRole(node: CanvasNode | undefined): 'character' | 'environment' | 'prop' | 'style' | undefined {
  if (node?.data.workflowKind === 'styleboard') return 'style';
  const category = node?.data.assetCategory;
  if (node?.data.characterId || category === 'character') return 'character';
  return category === 'environment' || category === 'prop' || category === 'style' ? category : undefined;
}

/** Source buildVideoRemakeDraft: original video + upstream images, or one empty image slot. */
export function createVideoRemakeDraft(target: VideoActionTarget, catalog: readonly VideoCatalogEntry[]) {
  const source = requireVideoTarget(target);
  if (source.data.isGenerating || source.data.fileUpload) throw new Error('原视频尚不可用，无法创建复刻草稿');
  const state = useCanvasStore.getState();
  const anchor = state.nodes.find(node => node.id === target.anchorId);
  const generator = videoSourceGenerator(target.anchorId);
  if (anchor?.data.isGenerating || generator?.data.isGenerating || (generator && generatedVideoVersions(generator.id, state.nodes, state.edges).latest?.data.isGenerating)) throw new Error('请等待视频生成结束');
  const references = collectInputReferences(generator?.id || target.anchorId, state.nodes, state.edges).filter(ref => ref.kind === 'image' && ref.imageUrl);
  let images = [...new Set(references.map(ref => ref.sourceNodeId))].flatMap(id => { const node = state.nodes.find(item => item.id === id); return node ? [node] : []; });
  const slot = images.length ? undefined : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit,
    { x: source.position.x, y: source.position.y + (source.height || 288) + 96 }, { displayName: '复刻参考图', prompt: '' });
  if (slot) images = [slot];
  const imageCount = references.length || 1;
  const supportsRemake = (row: VideoCatalogEntry, modeId?: string) => {
    const schema = resolveVideoCatalogInputSchema(row, modeId);
    return schema.images.enabled && schema.images.max >= imageCount && schema.video.enabled && schema.video.max >= 1;
  };
  const models = catalog.filter(row => row.usable && (row.modes?.length ? row.modes.some(mode => supportsRemake(row, mode.mode.id)) : supportsRemake(row)));
  const preferred = generator?.data.modelConfig?.entryId;
  const entry = models.find(row => row.id === preferred) || models[0];
  if (!entry) throw new Error('请配置支持同时引用图片和视频的模型');
  const modes = entry.modes?.filter(row => supportsRemake(entry, row.mode.id));
  const mode = modes?.find(row => row.mode.id === generator?.data.channelModeId) || modes?.[0];
  if (entry.modes?.length && !mode) throw new Error('请配置支持同时引用图片和视频的模型模式');
  const modelConfig = pickVideoModelConfig(entry, generator?.data.modelConfig);
  const duration = String(Math.round(source.data.durationSeconds || 0));
  if (entry.supportedDurations.includes(duration)) modelConfig.duration = duration;
  if (source.data.aspectRatio && entry.supportedAspectRatios.includes(source.data.aspectRatio)) modelConfig.aspectRatio = source.data.aspectRatio;
  const shotNotes = videoSourceShotNotes(source, generator?.id || target.anchorId);
  const prompt = buildVideoRemakePrompt(images.map((node, index) => ({ label: `@图片${index + 1}`, role: remakeImageRole(node) })), shotNotes);
  const draft = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo,
    { x: source.position.x + (source.width || 384) + 96, y: source.position.y },
    { displayName: `视频复刻 · ${source.data.displayName || '视频'}`, prompt, modelConfig, videoReferenceMode: 'all', videoRemake: true, ...(mode ? { channelModeId: mode.mode.id } : {}) });
  const nodes = [...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), ...(slot ? [slot] : []), { ...draft, selected: true }];
  const edges = [...state.edges, ...[source, ...images].map(node => ({ id: crypto.randomUUID(), source: node.id, target: draft.id, type: 'disconnectableEdge', sourceHandle: 'source', targetHandle: 'target' }))];
  const actual = collectInputReferences(draft.id, nodes, edges).filter(ref => ref.kind === 'image');
  draft.data.prompt = buildVideoRemakePrompt(actual.length ? actual.map(ref => ({ label: ref.token, role: remakeImageRole(nodes.find(node => node.id === ref.sourceNodeId)) })) : [{ label: '@图片1' }], shotNotes);
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes: nodes.map(node => node.id === draft.id ? { ...node, data: draft.data } : node), edges, selectedNodeId: draft.id }) === null) throw new Error('画布已更新，请重试');
  const saved = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(saved.nodes, saved.edges, saved.currentViewport, saved.history);
  return draft.id;
}
