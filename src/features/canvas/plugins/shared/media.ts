import { resolveCanvasImageOriginalDisplayUrl } from '../../application/canvasImageThumbnails';
import { getAssetPortableSource, persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { imageUrlToDataUrl } from '../../application/imageData';

export const resolvePluginMedia = resolveCanvasImageOriginalDisplayUrl;
export const persistPluginMedia = persistAssetBlob;
export async function pluginOriginalDataUrl(source: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const portable = await getAssetPortableSource(source);
  signal?.throwIfAborted();
  const result = await imageUrlToDataUrl(portable);
  signal?.throwIfAborted();
  if (!result.startsWith('data:image/')) throw new Error('原图不可读取');
  return result;
}
