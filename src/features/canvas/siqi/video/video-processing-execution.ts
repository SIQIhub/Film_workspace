import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useChannelStore } from '@/features/channels/store/channelStore';
import type { JsonValue, JobInput } from '@/features/channels/runtime/types';
import { isPublicReferenceUrl } from '@/features/channels/domain/referenceErrors';
import { resolveParamValue } from '@/features/channels/domain/template';
import { resolveModelMode } from '@/features/channels/application/modelModes';
import { submitChannelJob, subscribeChannelJob, waitForChannelJob, getChannelJob } from '@/features/channels/runtime/channelExecution';
import { canvasNodeFactory } from '../../application/canvasServices';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import { requireVideoTarget, type VideoActionTarget } from '../../application/videoToolbarOperations';
import { captureGenerationContext } from '../../application/generation/canvasMutations';
import { publishGenerationJobResults } from '../../application/generation/publishJobResults';
import { acquireGenerationSubmitLock, generationSubmitLockKey } from '../../application/generationSubmitLock';
import { buildVideoProcessingCatalog, type VideoProcessingEntry, type VideoDepthParams } from './video-processing-adapter';
import { videoEnhanceResolutionShortEdge, type VideoEnhanceParams } from './video-enhance-source';
import { readVideoProcessingMetadata } from './video-processing-metadata';

export type VideoProcessingRequest = { operation: 'enhance'; params: VideoEnhanceParams } | { operation: 'depth'; params: VideoDepthParams };
export interface ProcessingSource { url: string; durationSeconds?: number | null; width?: number; height?: number }

/** Source video_processing.go admission: one original, strict duration/parameters, never a generation fallback. */
export function assembleVideoProcessingJob(entry: VideoProcessingEntry, request: VideoProcessingRequest, source: ProcessingSource): JobInput {
  const processing = entry.model.processing;
  if (!processing || processing.operation !== request.operation) throw new Error('所选模型不支持此视频处理操作');
  if (!entry.usable) throw new Error('视频处理渠道未配置 API Key');
  if (!isPublicReferenceUrl(source.url)) throw new Error('此处理接口需要公网视频地址；当前视频仅保存在本机，尚未配置视频素材托管');
  const duration = source.durationSeconds;
  if (!duration || !Number.isFinite(duration) || duration <= 0) throw new Error('无法读取源视频时长，请重新导入原片');
  const maxSeconds = Math.min(processing.maxSourceSeconds, request.operation === 'depth' ? 600 : 180);
  if (duration > maxSeconds) throw new Error(`源视频超过 ${maxSeconds} 秒上限，请先截取片段`);
  const params: Record<string, JsonValue> = { client_token: crypto.randomUUID() };
  if (request.operation === 'enhance') {
    if (!source.width || !source.height) throw new Error('无法读取源视频尺寸，请重新导入原片');
    const short = Math.min(source.width, source.height), long = Math.max(source.width, source.height);
    if (short < 360 || short > 1080 || long > 1920) throw new Error('增强源视频短边需为 360–1080，长边不超过 1920');
    params.resolution = request.params.resolution.toLowerCase();
    if (videoEnhanceResolutionShortEdge(String(params.resolution)) < short) throw new Error('目标分辨率低于源视频');
    if (processing.fpsPolicy === 'user_select') {
      const fps = request.params.fps;
      if (!fps || !Number.isInteger(fps) || !(processing.fpsOptions ?? []).includes(fps)) throw new Error('请选择渠道允许的输出帧率');
      params.fps = fps;
    }
    if (request.params.bitrate !== undefined) {
      if (!Number.isInteger(request.params.bitrate) || request.params.bitrate < 10 || request.params.bitrate > 150000) throw new Error('精确码率需为 10–150000 kbps 的整数');
      params.bitrate = request.params.bitrate;
    } else if (request.params.bitrateLevel) {
      if (!['low', 'medium', 'high'].includes(request.params.bitrateLevel)) throw new Error('码率档位无效');
      params.bitrate_level = request.params.bitrateLevel;
    }
  }
  const mode = resolveModelMode(entry.model);
  if (mode.operation !== 'video.generate') throw new Error('处理模式未声明视频输出');
  for (const spec of mode.params) resolveParamValue(spec, params[spec.key]);
  const slots = mode.slots.filter(slot => slot.kind === 'video');
  if (entry.model.modes && (slots.length !== 1 || slots[0].max < 1)) throw new Error('处理模式需要单个源视频槽位');
  return { jobId: '', channelId: entry.profile.id, modelId: entry.model.id,
    ...(entry.model.modes ? { modeId: mode.mode.id } : {}), operation: 'video.generate',
    prompt: request.operation === 'depth' ? '相对深度视频' : `画质增强（${params.resolution}）`, params, count: 1,
    refs: [{ kind: 'video', assetId: 'processing-original', path: source.url, mime: 'video/mp4', ...(entry.model.modes ? { slot: slots[0].key } : {}) }] };
}

function assertNoUnresolvedProcessing(sourceId: string, operation: VideoProcessingRequest['operation']): void {
  const unresolved = useCanvasStore.getState().nodes.find(node => {
    const processing = node.data.videoProcessing as { sourceNodeId?: string; operation?: string } | undefined;
    return processing?.sourceNodeId === sourceId && processing.operation === operation
      && ['queued','submitting','running','materializing','unknown','recoverable_wait'].includes(String(node.data.generationJobState));
  });
  if (unresolved) throw new Error('该原片已有未确认的处理任务，请从原结果节点取回任务，不能再次提交');
}

/** Uses the existing durable channel job and canvas result recovery; stopping observation never cancels the provider task. */
export async function executeVideoProcessing(target: VideoActionTarget, request: VideoProcessingRequest,
  options: { signal?: AbortSignal; onProgress?(fraction: number): void } = {}): Promise<string> {
  options.signal?.throwIfAborted();
  const source = requireVideoTarget(target);
  assertNoUnresolvedProcessing(source.id, request.operation);
  const entry = buildVideoProcessingCatalog(useChannelStore.getState().channels).find(row => row.id === request.params.model);
  if (!entry) throw new Error('视频处理渠道已移除，请重新选择');
  const url = [source.data.videoUrl, source.data.localVideoUrl].find(value => value && isPublicReferenceUrl(value)) || target.original;
  if (!isPublicReferenceUrl(url)) throw new Error('此处理接口需要公网视频地址；当前视频仅保存在本机，尚未配置视频素材托管');
  const metadata = source.data.durationSeconds && typeof source.data.naturalWidth === 'number' && typeof source.data.naturalHeight === 'number'
    ? { durationSeconds: source.data.durationSeconds, width: source.data.naturalWidth, height: source.data.naturalHeight }
    : await readVideoProcessingMetadata(target.original, options.signal);
  const input = assembleVideoProcessingJob(entry, request, { url, ...metadata });
  const release = acquireGenerationSubmitLock(generationSubmitLockKey(target.sourceId, `video-processing-${request.operation}`));
  if (!release) throw new Error('该视频处理正在提交或执行');
  const context = captureGenerationContext(target.sourceId);
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  const stopForContextChange = () => { if (!context.isCurrent()) controller.abort(new Error('原画布已关闭，停止本机等待')); };
  const unsubscribeProject = useProjectStore.subscribe(stopForContextChange);
  const unsubscribeCanvas = useCanvasStore.subscribe(stopForContextChange);
  let jobId: string | undefined;
  let resultId: string | undefined;
  let unsubscribe = () => {};
  const save = () => {
    if (!context.isCurrent()) return;
    const graph = useCanvasStore.getState();
    useProjectStore.getState().saveCurrentProject(graph.nodes, graph.edges, graph.currentViewport, graph.history);
  };
  const patch = (data: Record<string, unknown>) => {
    if (context.isCurrent() && resultId && useCanvasStore.getState().nodes.some(node => node.id === resultId)) {
      useCanvasStore.getState().updateNodeData(resultId, data); save();
    }
  };
  try {
    requireVideoTarget(target);
    assertNoUnresolvedProcessing(source.id, request.operation);
    jobId = await submitChannelJob(entry.profile, input, undefined, controller.signal, { onCreated: id => {
      if (!context.isCurrent()) throw new Error('原画布已关闭，未提交处理任务');
      requireVideoTarget(target);
      assertNoUnresolvedProcessing(source.id, request.operation);
      const state = useCanvasStore.getState();
      const result = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, state.findNodePosition(source.id, 384, 240), {
      displayName: `${String(source.data.displayName || '视频')} · ${request.operation === 'depth' ? '相对深度' : '画质增强'}`,
      videoUrl: null, localVideoUrl: null, aspectRatio: source.data.aspectRatio, sourcePrompt: input.prompt,
      isGenerating: true, generationStartedAt: Date.now(), generationJobState: 'queued', generationJobPhase: 'prepare',
      generationJobId: id, generationLastJobId: id, generationProviderId: entry.profile.id,
      videoProcessing: { operation: request.operation, model: request.params.model, sourceNodeId: source.id, params: request.params },
    });
    if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes: [...state.nodes, result],
      edges: [...state.edges, { id: crypto.randomUUID(), source: source.id, target: result.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge', data: { provenance: 'generationResult' } }],
      selectedNodeId: source.id }) === null) throw new Error('画布已更新，请重试');
      resultId = result.id; jobId = id; save();
    } });
    if (!resultId) throw new Error('处理结果节点未绑定，未报告成功');
    const observe = (job: ReturnType<typeof getChannelJob>) => {
      const pending = ['queued', 'submitting', 'running', 'materializing'].includes(job.status);
      patch({ generationJobState: job.status, generationJobPhase: job.phase, generationSafeRecoveryAvailable: job.resumable,
        ...(pending ? {} : { isGenerating: false }), generationError: job.error || null });
      options.onProgress?.(job.status === 'succeeded' ? 1 : job.status === 'materializing' ? 0.9 : 0.1);
    };
    unsubscribe = subscribeChannelJob(jobId, observe);
    observe(getChannelJob(jobId));
    const job = await waitForChannelJob(jobId);
    if (!context.isCurrent()) return resultId;
    if (job.status !== 'succeeded') throw new Error(job.error || '处理尚未完成；可通过结果节点取回原任务，不会重新提交');
    if (useCanvasStore.getState().nodes.some(node => node.id === resultId)) await publishGenerationJobResults(resultId, job);
    save();
    return resultId;
  } catch (error) {
    const job = jobId ? getChannelJob(jobId) : undefined;
    patch({ isGenerating: false, generationJobState: job?.status || 'failed', generationSafeRecoveryAvailable: job?.resumable || false,
      generationError: controller.signal.aborted ? '已停止本机等待；已提交的上游任务可从结果节点取回' : error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    unsubscribe(); unsubscribeProject(); unsubscribeCanvas(); context.dispose(); release(); options.signal?.removeEventListener('abort', abort);
  }
}
