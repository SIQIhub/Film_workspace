import { persistAssetBlob, readWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';
import { POSE_LIMITS } from '../domain/types';
import { validatePoseRemoteUrl } from '../domain/importer';

export type InspectedPoseImage = { blob: Blob; width: number; height: number; mime: 'image/png' | 'image/jpeg' | 'image/webp' };
export function inspectPoseImageBytes(bytes: Uint8Array): Omit<InspectedPoseImage, 'blob'> {
  if (!bytes.length || bytes.length > POSE_LIMITS.imageBytes) throw new Error('姿势图须在 20 MB 以内');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0; let height = 0; let mime: InspectedPoseImage['mime'];
  const ascii = (start: number, count: number) => String.fromCharCode(...bytes.slice(start, start + count));
  if (bytes.length >= 24 && ascii(1, 3) === 'PNG' && bytes[0] === 137 && ascii(12, 4) === 'IHDR') {
    mime = 'image/png'; width = v.getUint32(16); height = v.getUint32(20);
  } else if (bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216) {
    mime = 'image/jpeg'; let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset++] !== 255) continue;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      if (marker === 0 || marker === 216 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) break;
      const length = v.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 7) {
        height = v.getUint16(offset + 3); width = v.getUint16(offset + 5); break;
      }
      offset += length;
    }
  } else if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    mime = 'image/webp'; const format = ascii(12, 4);
    if (format === 'VP8X') { width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16); height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16); }
    else if (format === 'VP8 ' && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42) { width = v.getUint16(26, true) & 0x3fff; height = v.getUint16(28, true) & 0x3fff; }
    else if (format === 'VP8L' && bytes[20] === 47) { const bits = v.getUint32(21, true); width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1; }
  } else throw new Error('姿势图只支持 JPEG、PNG 或 WebP');
  if (!width || !height || width > POSE_LIMITS.edge || height > POSE_LIMITS.edge || width * height > POSE_LIMITS.pixels) throw new Error('图片尺寸无效或超过 8192×8192 / 40M 像素');
  return { width, height, mime };
}
export async function inspectPoseImage(blob: Blob): Promise<InspectedPoseImage> {
  if (blob.size > POSE_LIMITS.imageBytes) throw new Error('姿势图不能超过 20 MB');
  const info = inspectPoseImageBytes(new Uint8Array(await blob.arrayBuffer()));
  return { ...info, blob: blob.type === info.mime ? blob : new Blob([blob], { type: info.mime }) };
}
export async function makePoseThumbnail(original: InspectedPoseImage): Promise<Blob> {
  const scale = Math.min(1, POSE_LIMITS.thumbEdge / Math.max(original.width, original.height));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(original.width * scale)); canvas.height = Math.max(1, Math.round(original.height * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error('无法生成姿势缩略图');
  const image = await createImageBitmap(original.blob);
  try { context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height); }
  finally { image.close(); }
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('姿势缩略图编码失败')), 'image/jpeg', .85));
}
export async function sha256Blob(blob: Blob): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((n) => n.toString(16).padStart(2, '0')).join('');
}
export async function readPoseBlob(source: string): Promise<Blob> {
  const blob = await readWorkspaceRecord<Blob>('media', source);
  if (!blob?.size) throw new Error('姿势图片文件缺失，请重新同步或导入备份');
  return blob;
}
export const persistPoseBlob = persistAssetBlob;

/** Browser fetch retains host network configuration; no credential forwarding or redirect to private hosts. */
export async function downloadPoseImage(url: string, maxBytes: number, signal?: AbortSignal): Promise<Blob> {
  const controller = new AbortController(); const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('下载超时')), 30000);
  try {
    signal?.throwIfAborted();
    const response = await fetch(validatePoseRemoteUrl(url), { signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`来源返回 HTTP ${response.status}`); }
    if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw new Error('图片文件超过大小限制'); }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('来源没有返回图片内容');
    const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > maxBytes) { await reader.cancel(); throw new Error('图片文件超过大小限制'); } chunks.push(new Uint8Array(next.value)); } }
    finally { reader.releaseLock(); }
    controller.signal.throwIfAborted();
    return new Blob(chunks, { type: response.headers.get('content-type')?.split(';')[0] || '' });
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('已停止同步', 'AbortError');
    if (controller.signal.aborted) throw new Error('图片下载超时');
    if (error instanceof TypeError) throw new Error('图片下载失败：来源不可访问或不允许当前浏览器跨域读取');
    throw error;
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort', abort); }
}
