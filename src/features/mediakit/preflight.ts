import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
import { loadImageElement, resolveImageDisplayUrl } from '@/features/canvas/application/imageData';
import { readMediaBlob } from '@/features/canvas/application/media/resources';
import type { JsonValue } from '@/features/channels/runtime/types';
import { mediaKitInputExtensions, mediaKitTool, type MediaKitInputs, type MediaKitToolId } from './catalog';
import inputFormats from './input-formats.json';

interface VideoMetadata { width: number; height: number; duration: number; format: string; transfer?: string | null }
export function validateMediaKitVideo(id: MediaKitToolId, video: VideoMetadata): void {
  const short = Math.min(video.width, video.height), long = Math.max(video.width, video.height);
  if (![short, long, video.duration].every(value => Number.isFinite(value) && value > 0)) throw new Error('无法读取原片尺寸或时长');
  if (id === 'enhance-video-generative') {
    if (short < 360 || short > 1080 || long > 1920) throw new Error('画质增强要求原片短边 360–1080、长边不超过 1920 像素');
    if (['pq', 'hlg', 'smpte2084', 'arib-std-b67'].includes(video.transfer ?? '')) throw new Error('画质增强仅支持 SDR 原片');
  }
  if (id.startsWith('erase-video-subtitle') && (short > 1440 || long > 2560)) throw new Error('字幕擦除原片不能超过 2K');
  if (id === 'face-swap-video' && (video.format !== 'MP4' || video.duration > 600 || short > 1080 || long > 1920)) throw new Error('人脸融合要求 MP4 原片，时长不超过 10 分钟、分辨率不超过 1080P');
  if (id === 'lip-sync' && (video.format !== 'MP4' || video.duration > 1800 || ['pq', 'hlg', 'smpte2084', 'arib-std-b67'].includes(video.transfer ?? ''))) throw new Error('对口型要求 SDR 的 MP4 原片，时长不超过 30 分钟');
  if (id === 'analyze-video-storyline' && (short > 1080 || long > 1920)) throw new Error('剧情分析原片分辨率不能超过 1080P');
  if (id === 'drama-recap' && video.duration > 7200) throw new Error('解说视频的单个原片不能超过 120 分钟');
}
export function validateMediaKitImage(id: MediaKitToolId, values: Record<string, JsonValue>, width: number, height: number, size: number): void {
  const short = Math.min(width, height), long = Math.max(width, height);
  if (size > 10 * 1024 * 1024) throw new Error('图片不能超过 10 MB');
  if (!short || !long || !size) throw new Error('图片原件无效');
  if (id === 'enhance-image') {
    const pro = values.tool_version === 'professional';
    if (short < (pro ? 256 : 16) || short > (pro ? 2048 : 1440) || long > (pro ? 2048 : 2160)) throw new Error('输入图片尺寸超出所选增强版本的范围');
    if (long * Number(values.multiple ?? 2) > (pro ? 10240 : 6144)) throw new Error('放大后的图片尺寸超出所选增强版本的上限，请降低倍数');
  }
  if (id === 'erase-image' && (width < 10 || height < 10 || width > 2560 || height > 1440)) throw new Error('擦除修复要求图片宽度 10–2560、高度 10–1440 像素');
  if (id === 'remove-image-background' && (short > 4320 || long > 7680)) throw new Error('背景移除要求图片短边不超过 4320、长边不超过 7680 像素');
}
async function readVideo(source: string): Promise<VideoMetadata> {
  const bunny = await import('mediabunny');
  const url = resolveImageDisplayUrl(await getAssetDisplaySource(source));
  const input = new bunny.Input({ source: new bunny.UrlSource(url, { requestInit: { credentials: 'omit' }, maxCacheSize: 8 * 1024 * 1024, getRetryDelay: () => null }), formats: bunny.ALL_FORMATS.filter(format => format !== bunny.HLS) });
  const timer = setTimeout(() => input.dispose(), 30000);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('没有视频轨道');
    const [width, height, duration, format, color] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), input.computeDuration(), input.getFormat(), track.getColorSpace()]);
    return { width, height, duration, format: format.name, transfer: color.transfer };
  } catch { throw new Error('本机无法读取原片的视频轨道、尺寸或时长，无法完成此工具的预检。请使用本机可读取的原片'); }
  finally { clearTimeout(timer); input.dispose(); }
}
export async function preflightMediaKit(id: MediaKitToolId, values: Record<string, JsonValue>, inputs: MediaKitInputs): Promise<void> {
  const tool = mediaKitTool(id);
  function checkFormat(source: string, kind: 'video' | 'audio' | 'image') {
    const remote = /^(?:https?|vod|tos|mediakit):\/\//i.test(source);
    const path = remote ? new URL(source).pathname : source;
    const extension = /\.([a-z\d]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
    // A signed download endpoint or VOD identifier can have no media suffix.
    if (remote && extension !== 'm3u8' && !inputFormats.managedMedia.includes(extension)) return;
    const allowed = mediaKitInputExtensions(id, kind);
    if (!allowed.includes(extension)) throw new Error(`该工具的${{ video: '视频', audio: '音频', image: '图片' }[kind]}输入支持 ${allowed.join('、').toUpperCase()}`);
  }
  if (tool.media === 'video') for (const source of [inputs.source, ...(inputs.additionalVideos ?? [])]) checkFormat(source, 'video');
  if (id === 'lip-sync' && inputs.audio) checkFormat(inputs.audio, 'audio');
  if (id === 'face-swap-video' && inputs.image) checkFormat(inputs.image, 'image');
  if (tool.media === 'image' || tool.extra === 'image') {
    const blob = await readMediaBlob(tool.media === 'image' ? inputs.source : inputs.image!);
    if (blob.size > 10 * 1024 * 1024) throw new Error('图片不能超过 10 MB');
    const allowed = id === 'face-swap-video' ? ['image/jpeg', 'image/png'] : id === 'enhance-image' ? ['image/png', 'image/jpeg', 'image/webp'] : ['image/png', 'image/jpeg', 'image/webp', 'image/tiff', 'image/bmp', 'image/heic'];
    if (blob.type && !allowed.includes(blob.type)) throw new Error(id === 'face-swap-video' ? '人脸图片仅支持 JPEG 或 PNG' : '图片格式不受此工具支持');
    const objectUrl = URL.createObjectURL(blob);
    try { const image = await loadImageElement(objectUrl); validateMediaKitImage(id, values, image.naturalWidth, image.naturalHeight, blob.size); }
    finally { URL.revokeObjectURL(objectUrl); }
  }
  // Only these tools impose dimensions/duration checks; matting keeps MOV codec support on the cloud.
  if (['enhance-video-generative', 'erase-video-subtitle', 'erase-video-subtitle-pro', 'face-swap-video', 'lip-sync', 'analyze-video-storyline', 'drama-recap'].includes(id)) {
    let total = 0;
    for (const source of [inputs.source, ...(inputs.additionalVideos ?? [])]) {
      const video = await readVideo(source); validateMediaKitVideo(id, video); total += video.duration;
    }
    if (id === 'analyze-video-storyline' && total > 210 * 60) throw new Error('剧情分析原片总时长不能超过 210 分钟');
    if (id === 'drama-recap' && total > 300 * 60) throw new Error('解说原片总时长不能超过 300 分钟');
  }
}
