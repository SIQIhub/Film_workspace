import { isTauri } from '@tauri-apps/api/core';
import { appDataDir, join } from '@tauri-apps/api/path';
import { persistImageSource, persistVideoSource, saveAudioSourceToPath } from '@/commands/image';
import { getMediaKitStatus } from '@/commands/mediakit';
import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';
import { blobToDataUrl } from '@/features/canvas/application/imageData';
import { readMediaBlob } from '@/features/canvas/application/media/resources';
import { secretStore } from '@/features/secrets/secretStore';
import { MEDIAKIT_SECRET_REF } from './credential';
import { preflightMediaKit } from './preflight';
import { getChannelJob, submitChannelJob, subscribeChannelJob, waitForChannelJob } from '@/features/channels/runtime/channelExecution';
import type { JobInput, JsonValue } from '@/features/channels/runtime/types';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { resolveVideoNodeResult } from '@/features/canvas/application/videoNodeResult';
import { resolveImageNodeResult } from '@/features/canvas/application/imageNodeResult';
import { captureGenerationContext } from '@/features/canvas/application/generation/canvasMutations';
import { publishGenerationJobResults } from '@/features/canvas/application/generation/publishJobResults';
import { acquireGenerationSubmitLock, generationSubmitLockKey } from '@/features/canvas/application/generationSubmitLock';
import { MEDIAKIT_CHANNEL_ID, mediaKitParams, mediaKitProfile, mediaKitTool, type MediaKitInputs, type MediaKitToolId } from './catalog';

export interface MediaKitTarget { anchorId: string; sourceId: string; original: string; projectId: string; media: 'video' | 'image' | 'audio' }
export function resolveMediaKitTarget(anchorId: string, media: MediaKitTarget['media']): MediaKitTarget {
  const state = useCanvasStore.getState();
  const anchor = state.nodes.find(node => node.id === anchorId);
  const owner = media === 'video' ? resolveVideoNodeResult(anchorId, state.nodes, state.edges)
    : media === 'image' ? resolveImageNodeResult(anchorId, state.nodes, state.edges) : state.nodes.find(node => node.id === anchorId && node.type === CANVAS_NODE_TYPES.audio);
  const original = media === 'video' ? owner?.data.localVideoUrl || owner?.data.videoUrl
    : media === 'image' ? owner?.data.imageUrl : owner?.data.localAudioUrl || owner?.data.audioUrl;
  const projectId = useProjectStore.getState().currentProjectId;
  if (!owner || !projectId || typeof original !== 'string' || !original || owner.data.isGenerating) throw new Error('当前节点没有可用的原始素材');
  if (owner.data.enabled === false || owner.draggable === false || anchor?.data.enabled === false || anchor?.draggable === false) throw new Error('节点已锁定或停用');
  return { anchorId, sourceId: owner.id, original, projectId, media };
}
export function requireMediaKitTarget(target: MediaKitTarget): void {
  const current = resolveMediaKitTarget(target.anchorId, target.media);
  if (current.projectId !== target.projectId || current.sourceId !== target.sourceId || current.original !== target.original) throw new Error('素材或画布已改变，请重新打开工具');
}
export async function importMediaKitAudio(source: string): Promise<string> {
  // The native writer creates the directory and appends the extension resolved from the source.
  return saveAudioSourceToPath(source, await join(await appDataDir(), 'audio', `mediakit-${crypto.randomUUID()}`));
}
export async function prepareMediaKitSource(source: string, kind: MediaKitTarget['media']): Promise<string> {
  // Remote / vendor URLs stay as-is; Rust checked_source accepts http(s)/mediakit/tos/vod.
  if (/^(https?:|mediakit:|tos:|vod:)/i.test(source)) return source;
  // Absolute local paths and canvas asset refs must land under app_data_dir media dirs before mediakit_execute.
  if (!/^(asset-media:|data:|blob:)/i.test(source)) {
    if (kind === 'image') return persistImageSource(source);
    if (kind === 'video') return persistVideoSource(source);
    return importMediaKitAudio(source);
  }
  const portable = source.startsWith('blob:') ? await blobToDataUrl(await readMediaBlob(source)) : await getAssetPortableSource(source);
  if (kind === 'image') return persistImageSource(portable);
  if (kind === 'video') return persistVideoSource(portable);
  return importMediaKitAudio(portable);
}
export async function prepareMediaKitJob(id: MediaKitToolId, values: Record<string, JsonValue>, inputs: MediaKitInputs): Promise<JobInput> {
  if (!isTauri()) throw new Error('AI MediaKit CLI 仅支持桌面端');
  const tool = mediaKitTool(id);
  mediaKitParams(id, values, inputs);
  const status = await getMediaKitStatus();
  if (!status.installed) throw new Error('请先在设置 → AI MediaKit CLI 中安装 CLI');
  if (!await secretStore.has(MEDIAKIT_SECRET_REF)) throw new Error('请先在设置 → AI MediaKit CLI 中保存 API Key');
  const prepared: MediaKitInputs = { source: await prepareMediaKitSource(inputs.source, tool.media) };
  if (inputs.image) prepared.image = await prepareMediaKitSource(inputs.image, 'image');
  if (inputs.audio) prepared.audio = await prepareMediaKitSource(inputs.audio, 'audio');
  if (inputs.additionalVideos) prepared.additionalVideos = await Promise.all(inputs.additionalVideos.map(source => prepareMediaKitSource(source, 'video')));
  const params = mediaKitParams(id, values, prepared);
  await preflightMediaKit(id, params, prepared);
  if (tool.media !== 'image') params.client_token = crypto.randomUUID();
  return { jobId: '', channelId: MEDIAKIT_CHANNEL_ID, modelId: id,
    operation: tool.media === 'video' ? 'video.generate' : tool.media === 'image' ? 'image.edit' : 'audio.generate',
    prompt: tool.label, params, refs: [], count: 1 };
}
export interface SubmitMediaKitOptions {
  /** Batch table owns the result edge; source identity still belongs to the original video. */
  resultAnchorId?: string;
  resultData?: Record<string, unknown>;
  onCreated?(jobId: string, nodeId: string): void | Promise<void>;
  verifySource?(): void;
  /** Validated, durable input captured when the batch was queued. */
  preparedInput?: JobInput;
}
export async function submitMediaKitCanvas(target: MediaKitTarget, id: MediaKitToolId, values: Record<string, JsonValue>,
  extra: Omit<MediaKitInputs, 'source'> = {}, options: SubmitMediaKitOptions = {}): Promise<{ jobId: string; nodeId: string }> {
  const verifySource = () => {
    requireMediaKitTarget(target);
    options.verifySource?.();
  };
  verifySource();
  const anchorId = options.resultAnchorId || target.sourceId;
  const release = acquireGenerationSubmitLock(generationSubmitLockKey(anchorId, `mediakit:${id}:${String(options.resultData?.batchItemId || target.sourceId)}`));
  if (!release) throw new Error('该任务正在提交');
  let context: ReturnType<typeof captureGenerationContext> | undefined;
  let resultNodeId = '';
  let jobId = '';
  const save = () => {
    if (useProjectStore.getState().currentProjectId !== target.projectId) return;
    const state = useCanvasStore.getState();
    useProjectStore.getState().saveCurrentProject(state.nodes, state.edges, state.currentViewport, state.history);
  };
  try {
    const input = options.preparedInput ?? await prepareMediaKitJob(id, values, { source: target.original, ...extra });
    verifySource();
    if (input.modelId !== id) throw new Error('处理任务与输入快照不一致');
    const state = useCanvasStore.getState();
    if (!state.nodes.some(node => node.id === anchorId)) throw new Error('结果归属节点已删除');
    if (!options.resultData?.batchItemId && state.nodes.some(node => node.data.mediaKitSourceNodeId === target.sourceId && node.data.mediaKitTool === id
      && ['queued', 'submitting', 'running', 'materializing', 'recoverable_wait', 'unknown'].includes(String(node.data.generationJobState)))) throw new Error('原片已有此工具的未确认任务，请先取回原任务');
    context = captureGenerationContext(anchorId);
    const tool = mediaKitTool(id);
    const contextForSubmit = context;
    const verifyBinding = () => {
      verifySource();
      const current = useCanvasStore.getState();
      const result = current.nodes.find(node => node.id === resultNodeId);
      if (!contextForSubmit.isCurrent() || useProjectStore.getState().currentProject?.id !== target.projectId
        || result?.data.generationJobId !== jobId
        || result.data.mediaKitSourceNodeId !== target.sourceId || result.data.mediaKitTool !== id
        || !current.edges.some(edge => edge.source === anchorId && edge.target === resultNodeId)) {
        throw new Error('结果节点归属已改变，未提交任务');
      }
    };
    jobId = await submitChannelJob(mediaKitProfile(id), input, undefined, undefined, { adapter: 'mediakit-cli', onCreated: async createdId => {
      verifySource();
      if (!contextForSubmit.isCurrent()) throw new Error('原画布已关闭，未提交任务');
      const current = useCanvasStore.getState();
      const type = tool.report ? CANVAS_NODE_TYPES.jsonCard : tool.media === 'image' ? CANVAS_NODE_TYPES.exportImage : tool.media === 'audio' ? CANVAS_NODE_TYPES.audio : CANVAS_NODE_TYPES.video;
      const result = canvasNodeFactory.createNode(type, current.findNodePosition(anchorId, 384, 240), {
        ...options.resultData, displayName: tool.label, isGenerating: true, generationStartedAt: Date.now(),
        generationJobState: 'queued', generationJobPhase: 'prepare', generationJobId: createdId, generationLastJobId: createdId,
        generationProviderId: MEDIAKIT_CHANNEL_ID, sourcePrompt: tool.label,
        mediaKitTool: id, mediaKitSourceNodeId: target.sourceId,
      });
      const committed = current.commitGraphTransaction({ expectedRevision: current.revision, nodes: [...current.nodes, result],
        edges: [...current.edges, { id: crypto.randomUUID(), source: anchorId, target: result.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge', data: { provenance: 'generationResult' } }], selectedNodeId: options.resultAnchorId ?? target.anchorId });
      if (committed === null) throw new Error('画布已改变，未提交任务');
      resultNodeId = result.id; jobId = createdId;
      await options.onCreated?.(createdId, result.id);
      verifyBinding();
      save();
      await useProjectStore.getState().waitForProjectPersistence(target.projectId);
      verifyBinding();
    }, beforeSubmit: verifyBinding });
    const ownedContext = context;
    const observe = () => {
      if (!ownedContext.isCurrent()) return;
      const state = useCanvasStore.getState();
      const node = state.nodes.find(item => item.id === resultNodeId);
      if (!node || node.data.generationJobId !== jobId) return;
      const job = getChannelJob(jobId);
      state.updateNodeData(resultNodeId, { generationJobState: job.status, generationJobPhase: job.phase,
        isGenerating: ['queued', 'submitting', 'running', 'materializing', 'succeeded'].includes(job.status), generationSafeRecoveryAvailable: job.resumable,
        generationError: job.error || null });
      save();
    };
    const stop = subscribeChannelJob(jobId, observe); observe();
    void waitForChannelJob(jobId).then(async job => {
      if (job.status === 'succeeded' && ownedContext.isCurrent()) await publishGenerationJobResults(resultNodeId, job);
      save();
    }).catch(cause => {
      if (ownedContext.isCurrent()) useCanvasStore.getState().updateNodeData(resultNodeId, { isGenerating: false, generationError: String(cause) });
    }).finally(() => { stop(); ownedContext.dispose(); });
    context = undefined;
    return { jobId, nodeId: resultNodeId };
  } catch (cause) {
    if (resultNodeId && useProjectStore.getState().currentProjectId === target.projectId
      && useCanvasStore.getState().nodes.find(node => node.id === resultNodeId)?.data.generationJobId === jobId) {
      const job = jobId ? getChannelJob(jobId) : undefined;
      useCanvasStore.getState().updateNodeData(resultNodeId, { isGenerating: false, generationJobState: job?.status ?? 'failed', generationError: cause instanceof Error ? cause.message : String(cause) }); save();
    }
    throw cause;
  } finally { context?.dispose(); release(); }
}
