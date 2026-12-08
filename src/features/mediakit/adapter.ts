import { invoke } from '@tauri-apps/api/core';
import { isPublicReferenceUrl } from '@/features/channels/domain/referenceErrors';
import type { ChannelAdapter, ChannelError, JobInput, JsonValue, Output, PollResult, SubmitResult } from '@/features/channels/runtime/types';
import { mediaKitTool, type MediaKitToolId } from './catalog';

type Payload = Record<string, unknown>;
const object = (value: unknown): Payload => value && typeof value === 'object' && !Array.isArray(value) ? value as Payload : {};
const payloadResult = (payload: Payload): Payload => payload.result && typeof payload.result === 'object' ? object(payload.result) : payload;
export const recapReceiptMessage = (scriptId: unknown) => `解说提交回执待确认，请在云端按剧本业务号核对任务记录：${scriptId}`;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value);
function acceptedReceipt(payload: Payload): Payload | undefined {
  if (payload.success !== true || !validId(payload.task_id) || (payload.request_id !== undefined && !validId(payload.request_id))) return undefined;
  return { success: true, task_id: payload.task_id, ...(payload.request_id ? { request_id: payload.request_id } : {}) };
}

export function mediaKitFailure(payload: Payload): ChannelError | undefined {
  const error = object(payload.error);
  if (payload.success !== false && !error.message && !error.code && typeof payload.error !== 'string') return undefined;
  const message = String(error.message || error.code || payload.error || payload.message || 'MediaKit 处理失败').slice(0, 1000);
  return { category: 'upstream', message, retryable: false };
}
function mediaOutput(kind: 'video' | 'image' | 'audio', url: unknown, metadata?: Record<string, JsonValue>): Output {
  if (typeof url !== 'string' || !isPublicReferenceUrl(url)) throw new Error('处理结果缺少有效下载地址');
  return { kind, source: { type: 'url', url }, ...(metadata ? { metadata } : {}) };
}
export function mediaKitOutputs(id: MediaKitToolId, payload: Payload): Output[] {
  const error = mediaKitFailure(payload); if (error) throw new Error(error.message);
  const result = payloadResult(payload);
  const nestedError = mediaKitFailure(result); if (nestedError) throw new Error(nestedError.message);
  if (id === 'separate-voice') {
    if (!result.voice_audio_url || !result.background_audio_url) throw new Error('分离结果缺少人声或背景音音轨');
    return [mediaOutput('audio', result.voice_audio_url, { label: '人声' }), mediaOutput('audio', result.background_audio_url, { label: '背景音' })];
  }
  if (id === 'segment-scenes') {
    if (!Array.isArray(result.segments) || !result.segments.length) throw new Error('场景切分结果为空');
    const segments = result.segments.map(object).sort((a, b) => Number(a.start_time) - Number(b.start_time));
    if (segments.some(segment => !Number.isFinite(segment.start_time) || !Number.isFinite(segment.end_time) || Number(segment.end_time) <= Number(segment.start_time))) throw new Error('切片结果时间码无效');
    return [{ kind: 'text', text: JSON.stringify({ ...result, segments }, null, 2) },
      ...segments.flatMap((segment, index) => segment.segment_video_url ? [mediaOutput('video', segment.segment_video_url, {
        label: `片段 ${index + 1}`, startSeconds: Number(segment.start_time), endSeconds: Number(segment.end_time),
      })] : [])];
  }
  if (id === 'analyze-video-storyline') {
    if (!Array.isArray(result.storyline_clips) || !Array.isArray(result.storyline_highlights)) throw new Error('剧情分析结果格式无效');
    return [{ kind: 'text', text: JSON.stringify(result, null, 2) }];
  }
  if (id === 'drama-recap' && Array.isArray(result.video_urls) && result.video_urls.length) {
    if (Number(result.failed_count) > 0) throw new Error('部分解说成片失败；已保存任务号，请检查原任务结果');
    return result.video_urls.map((url, index) => mediaOutput('video', url, { label: `解说视频 ${index + 1}` }));
  }
  const kind = mediaKitTool(id).media;
  return [mediaOutput(kind, result[kind === 'image' ? 'image_url' : 'video_url'])];
}

export interface MediaKitAdapterOptions {
  credential: string; submit: Payload;
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  onSubmitted(taskId: string, checkpoint: Payload): Promise<void>;
}
export class MediaKitAdapter implements ChannelAdapter {
  constructor(private readonly options: MediaKitAdapterOptions) {}
  private async call(command: string, args: Record<string, unknown>): Promise<Payload> {
    return object(await (this.options.invoke ?? invoke)(command, { ...args, credentialToken: this.options.credential }));
  }
  async submit(job: JobInput, signal?: AbortSignal): Promise<SubmitResult> {
    signal?.throwIfAborted();
    const tool = mediaKitTool(job.modelId);
    let params = { ...job.params };
    let command: string = tool.id;
    if (tool.id === 'drama-recap') {
      command = 'drama-script';
      params = { video_urls: params.video_urls, client_token: `${params.client_token}-script` };
    }
    const payload = await this.call('mediakit_execute', { tool: command, params });
    const failure = mediaKitFailure(payload);
    if (failure) return { state: 'failed', error: failure };
    if (tool.media === 'image') return { state: 'done', outputs: mediaKitOutputs(tool.id, payload) };
    const receipt = acceptedReceipt(payload);
    if (!receipt) return {
      state: 'unknown', error: { category: 'upstream', message: '提交响应没有任务号，请核对云端记录；不会自动重复提交', retryable: false },
    };
    const checkpoint = { ...receipt, ...(tool.id === 'drama-recap' ? { stage: 'script-accepted' } : {}) };
    this.options.submit = checkpoint;
    await this.options.onSubmitted(receipt.task_id as string, checkpoint);
    return { state: 'submitted', taskId: receipt.task_id as string };
  }
  async poll(job: JobInput, taskId: string, signal?: AbortSignal): Promise<PollResult> {
    signal?.throwIfAborted();
    if (this.options.submit.stage === 'recap-submitting') throw new Error(recapReceiptMessage(this.options.submit.drama_script_task_id));
    const payload = await this.call('mediakit_query', { taskId });
    const state = String(payload.status || '').toLowerCase();
    if (['failed', 'cancelled', 'canceled'].includes(state)) return { state: 'failed', error: mediaKitFailure(payload) ?? {
      category: 'upstream', message: state === 'failed' ? 'MediaKit 云端处理失败' : 'MediaKit 云端任务已取消', retryable: false,
    } };
    const failure = mediaKitFailure(payload); if (failure) return { state: 'failed', error: { ...failure, retryable: true } };
    if (!['completed', 'succeeded', 'success'].includes(state)) {
      if (!['pending', 'queued', 'preparing', 'running', 'processing', 'submitted'].includes(state)) throw new Error('任务查询未返回可识别的状态，保留任务号等待重新查询');
      return { state: 'pending' };
    }
    const legacyScript = this.options.submit.stage === 'script';
    if (job.modelId === 'drama-recap' && (legacyScript || this.options.submit.stage === 'script-accepted')) {
      const scriptId = payloadResult(payload).drama_script_task_id;
      if (!validId(scriptId)) throw new Error('剧本还原结果缺少有效业务任务号');
      const { video_urls: _sources, ...recapParams } = job.params;
      const pending = { ...this.options.submit, task_id: taskId, stage: 'recap-submitting', drama_script_task_id: scriptId, script_task_id: taskId };
      await this.options.onSubmitted(taskId, pending);
      this.options.submit = pending;
      signal?.throwIfAborted();
      const unconfirmed = recapReceiptMessage(scriptId);
      // Older clients recorded the same script stage before and after a lost recap receipt.
      if (legacyScript) throw new Error(unconfirmed);
      const next = await this.call('mediakit_execute', { tool: 'drama-recap', params: {
        ...recapParams, drama_script_task_id: scriptId, client_token: `${job.params.client_token}-recap`,
      } }).catch(() => { throw new Error(unconfirmed); });
      const receipt = acceptedReceipt(next);
      if (!receipt || mediaKitFailure(next)) throw new Error(unconfirmed);
      const checkpoint = { ...receipt, stage: 'recap', drama_script_task_id: scriptId, script_task_id: taskId };
      this.options.submit = checkpoint;
      await this.options.onSubmitted(receipt.task_id as string, checkpoint);
      return { state: 'pending' };
    }
    return { state: 'done', outputs: mediaKitOutputs(job.modelId as MediaKitToolId, payload) };
  }
}
