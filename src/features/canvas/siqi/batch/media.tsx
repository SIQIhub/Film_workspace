import { useState, type ImgHTMLAttributes, type ReactNode } from 'react';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';

export function CachedResourceImage({ src, storageKey, eager, fallback, ...props }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src?: string; storageKey?: string; eager?: boolean; fallback?: ReactNode }) {
  const { url, error } = useAssetDisplaySource(src || storageKey);
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || error || failed === url) return <>{fallback}</>;
  return <img {...props} src={url} loading={eager ? 'eager' : 'lazy'} onError={() => setFailed(url)} />;
}

export function generationErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error || '生成失败');
}
