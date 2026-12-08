import type { ChannelProfileV2, OperationSpec } from '@/features/channels/domain/profile';
import type { JsonValue } from '@/features/channels/runtime/types';
import inputFormats from './input-formats.json';

export const MEDIAKIT_TIMEOUT_MINUTES = 180;
export const MEDIAKIT_CHANNEL_ID = 'volcengine-mediakit';
export const MEDIAKIT_BASE_URL = 'https://mediakit.cn-beijing.volces.com';
export type MediaKitToolId = 'enhance-video-generative' | 'erase-video-subtitle' | 'erase-video-subtitle-pro'
  | 'martencode-video' | 'segment-scenes' | 'analyze-video-storyline' | 'matte-greenscreen-video'
  | 'matte-portrait-video' | 'drama-recap' | 'face-swap-video' | 'lip-sync'
  | 'enhance-image' | 'erase-image' | 'remove-image-background' | 'separate-voice';
export interface MediaKitField {
  key: string; label: string; type: 'select' | 'number' | 'boolean' | 'text';
  options?: readonly string[]; min?: number; max?: number; step?: number;
}
export interface MediaKitTool {
  id: MediaKitToolId; label: string; media: 'video' | 'image' | 'audio';
  batch?: boolean; extra?: 'image' | 'audio' | 'videos'; report?: boolean;
  defaults: Record<string, JsonValue>; fields: MediaKitField[];
}
const select = (key: string, label: string, options: string[]): MediaKitField => ({ key, label, type: 'select', options });
const number = (key: string, label: string, min: number, max: number, step = 1): MediaKitField => ({ key, label, type: 'number', min, max, step });
const flag = (key: string, label: string): MediaKitField => ({ key, label, type: 'boolean' });
const mattingFields = [select('format', '输出格式', ['WEBM', 'MOV', 'MP4']), select('background_color', 'MP4 背景色', ['black', 'white', 'green'])];

// Names and parameter ranges are pinned to the official v0.2.2 manifest.
export const MEDIAKIT_TOOLS: readonly MediaKitTool[] = [
  { id: 'enhance-video-generative', label: '画质增强', media: 'video', batch: false, defaults: { resolution: '1080p', bitrate_level: 'medium' },
    fields: [select('resolution', '目标分辨率', ['720p', '1080p', '2k', '4k']), select('bitrate_level', '码率档位', ['low', 'medium', 'high'])] },
  { id: 'erase-video-subtitle', label: '字幕擦除', media: 'video', batch: true, defaults: {}, fields: [] },
  { id: 'martencode-video', label: '极智超清', media: 'video', batch: false, defaults: { container_format: 'MP4', video: { codec: 'h264', bitrate_mode: 'crf', bitrate_kbps: 2000, bitrate_crf: 25, scale_type: 0 } },
    fields: [select('container_format', '封装格式', ['MP4', 'FLV', 'MPEGTS']), select('video.codec', '视频编码', ['h264', 'h265']),
      select('video.bitrate_mode', '码率模式', ['crf', 'abr', 'cbr']), number('video.bitrate_kbps', '码率上限／目标（kbps）', 10, 50000),
      number('video.bitrate_crf', 'CRF（越低画质越高）', 0, 51), number('video.scale_type', '尺寸模式：0 原片／1 长短边／2 宽高', 0, 2),
      number('video.scale_short', '目标短边（模式 1）', 1, 4320), number('video.scale_long', '目标长边（模式 1）', 1, 4320),
      number('video.scale_width', '目标宽度（模式 2）', 1, 4320), number('video.scale_height', '目标高度（模式 2）', 1, 4320)] },
  { id: 'segment-scenes', label: '场景切分', media: 'video', batch: false, report: true, defaults: { return_segment_videos: true },
    fields: [flag('return_segment_videos', '生成片段视频'), number('min_duration', '最短片段（秒）', 0.1, 36000, 0.1), number('max_duration', '最大片段（秒）', 0.1, 36000, 0.1)] },
  { id: 'analyze-video-storyline', label: '剧情故事线分析', media: 'video', report: true, extra: 'videos', defaults: { enable_snapshot: false }, fields: [] },
  { id: 'matte-greenscreen-video', label: '视频绿幕抠图', media: 'video', batch: true, defaults: { format: 'WEBM', background_color: 'black' }, fields: mattingFields },
  { id: 'matte-portrait-video', label: '视频人像抠图', media: 'video', batch: true, defaults: { format: 'WEBM', background_color: 'green' }, fields: mattingFields },
  { id: 'drama-recap', label: '解说视频生成', media: 'video', extra: 'videos', defaults: { speaker_config: { voice_type: 'Yunxi' } },
    fields: [{ key: 'recap_text', label: '解说文案（留空自动生成）', type: 'text' }, select('speaker_config.voice_type', '配音音色', ['Yunxi', 'Yunjian', 'Yunfeng', 'Yunyi', 'Yunjie', 'Yunze', 'Yunye', 'Xiaoxiao', 'Xiaochen', 'Xiaohan', 'Xiaomo'])] },
  { id: 'face-swap-video', label: '视频人脸融合', media: 'video', batch: true, extra: 'image', defaults: {}, fields: [] },
  { id: 'lip-sync', label: '视频对口型', media: 'video', batch: true, extra: 'audio', defaults: { enable_video_loop: false }, fields: [flag('enable_video_loop', '循环画面匹配音频时长（关闭时按较短者裁齐）')] },
  { id: 'enhance-image', label: '画质增强', media: 'image', defaults: { tool_version: 'standard', multiple: 2 },
    fields: [select('tool_version', '增强版本', ['standard', 'professional']), number('multiple', '放大倍数', 1, 30, 0.01)] },
  { id: 'erase-image', label: '图像擦除修复', media: 'image', defaults: { tool_version: 'standard', standard_scene: 'full_screen_text_erase', output_format: 'png' },
    fields: [select('standard_scene', '擦除内容', ['full_screen_text_erase', 'full_screen_icon_erase'])] },
  { id: 'remove-image-background', label: '图像背景移除', media: 'image', defaults: { scene: 'general', output_format: 'png' }, fields: [select('scene', '主体类型', ['general', 'human', 'product'])] },
  { id: 'separate-voice', label: '人声背景音分离', media: 'audio', defaults: { scene: 'Audio', output_format: 'mp3' },
    fields: [select('scene', '分离场景', ['Audio', 'Music']), select('output_format', '音频格式', ['mp3', 'wav', 'aac', 'm4a', 'flac'])] },
];
export function mediaKitTool(id: string): MediaKitTool {
  if (id === 'erase-video-subtitle-pro') return { ...mediaKitTool('erase-video-subtitle'), id, defaults: { mode: 'Subtitle', model_version: 'v5', output_encode_mode: 'Quality' } };
  const tool = MEDIAKIT_TOOLS.find(item => item.id === id);
  if (!tool) throw new Error('不支持的 MediaKit 工具');
  return tool;
}
export function mediaKitFieldValue(values: Record<string, JsonValue>, key: string): JsonValue | undefined {
  let value: JsonValue | undefined = values;
  for (const part of key.split('.')) value = value && typeof value === 'object' && !Array.isArray(value) ? value[part] : undefined;
  return value;
}
export function setMediaKitField(values: Record<string, JsonValue>, key: string, value: JsonValue | undefined): Record<string, JsonValue> {
  const copy = structuredClone(values); const parts = key.split('.'); const last = parts.pop()!;
  let parent = copy;
  for (const part of parts) {
    if (!parent[part] || typeof parent[part] !== 'object' || Array.isArray(parent[part])) parent[part] = {};
    parent = parent[part] as Record<string, JsonValue>;
  }
  if (value === undefined) delete parent[last]; else parent[last] = value;
  return copy;
}
export interface MediaKitInputs { source: string; image?: string; audio?: string; additionalVideos?: string[] }
export function mediaKitInputExtensions(tool: MediaKitToolId, kind: MediaKitTool['media']): string[] {
  const overrides: Partial<Record<MediaKitToolId, Partial<Record<MediaKitTool['media'], string[]>>>> = inputFormats.overrides;
  return overrides[tool]?.[kind] ?? (kind === 'video' ? inputFormats.video : kind === 'image' ? ['png', 'jpg', 'jpeg', 'webp'] : ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg']);
}
export function mediaKitParams(id: MediaKitToolId, values: Record<string, JsonValue>, inputs: MediaKitInputs): Record<string, JsonValue> {
  const tool = mediaKitTool(id);
  if (!inputs.source.trim()) throw new Error('缺少原始素材');
  const params = { ...structuredClone(tool.defaults), ...structuredClone(values) };
  for (const field of tool.fields) {
    const value = mediaKitFieldValue(params, field.key);
    if (value === undefined || value === '') continue;
    if (field.type === 'select' && (typeof value !== 'string' || !field.options?.includes(value))) throw new Error(`${field.label}无效`);
    if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value) || value < field.min! || value > field.max!)) throw new Error(`${field.label}超出范围`);
    if (field.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${field.label}无效`);
  }
  if (tool.extra === 'videos') {
    const videos = [inputs.source, ...(inputs.additionalVideos ?? [])];
    if (videos.length > 30 || videos.some(source => !source.trim())) throw new Error('最多支持 30 个有效视频');
    params.video_urls = videos;
  } else params[tool.media === 'video' ? 'video_url' : tool.media === 'image' ? 'image_url' : 'audio_url'] = inputs.source;
  if (tool.extra === 'image') {
    if (!inputs.image?.trim()) throw new Error('请选择目标人脸图片');
    params.face_mappings = [{ target_face_url: inputs.image }];
  }
  if (tool.extra === 'audio') {
    if (!inputs.audio?.trim()) throw new Error('请选择驱动音频');
    params.audio_url = inputs.audio;
  }
  if (id.startsWith('matte-') && params.format !== 'MP4') delete params.background_color;
  if (id === 'enhance-image' && params.tool_version === 'standard' && Number(params.multiple) > 8) throw new Error('标准版放大倍数不能超过 8');
  if (id === 'segment-scenes' && params.min_duration !== undefined && params.max_duration !== undefined && Number(params.min_duration) > Number(params.max_duration)) throw new Error('最短片段不能长于最大片段');
  if (id === 'drama-recap') {
    const text = typeof params.recap_text === 'string' ? params.recap_text.trim() : '';
    params.drama_recap_config = { auto_generate_recap: !text };
    if (text) params.recap_text = text; else delete params.recap_text;
  }
  return params;
}
export function mediaKitProfile(id: MediaKitToolId): ChannelProfileV2 {
  const tool = mediaKitTool(id);
  const operation = tool.media === 'image' ? 'image.edit' : tool.media === 'audio' ? 'audio.generate' : 'video.generate';
  const endpoint: OperationSpec = { method: 'POST', path: `/api/v1/${tool.media === 'image' ? 'tools-sync' : 'tools'}/${id}`, body: 'json', template: {},
    response: tool.media === 'image' ? { mode: 'sync', outputs: [{ path: 'result.image_url', as: 'url', kind: 'image' }] }
      : { mode: 'async', taskIdPath: 'task_id', poll: { method: 'GET', path: '/api/v1/tasks/{{taskId}}', intervalSec: 5, timeoutMin: MEDIAKIT_TIMEOUT_MINUTES,
        statusPath: 'status', success: ['completed'], failure: ['failed', 'cancelled', 'canceled'], outputs: [{ path: 'result.video_url', as: 'url', kind: tool.media }] } } };
  return { version: 2, id: MEDIAKIT_CHANNEL_ID, name: 'AI MediaKit CLI', baseUrl: MEDIAKIT_BASE_URL, auth: { type: 'bearer' },
    operations: { [operation]: endpoint }, models: [{ id, label: tool.label, operations: [operation], params: [], refs: { [tool.media]: tool.extra === 'videos' ? 30 : 1, ...(tool.extra === 'image' ? { image: 1 } : {}), ...(tool.extra === 'audio' ? { audio: 1 } : {}) } }] };
}
