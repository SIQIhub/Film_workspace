import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
export type CanvasNodeData = { id: string; title?: string; metadata?: { storageKey?: string; content?: string; durationMs?: number; naturalWidth?: number; naturalHeight?: number } };
export async function resolveMediaUrl(storageKey?: string, fallback?: string): Promise<string> {
  const source = fallback || storageKey;
  if (!source) throw new Error('视频原件不可用');
  return await getAssetDisplaySource(source);
}
