import { useEffect, useMemo, useState } from 'react';
import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
import { resolveImageDisplayUrl } from '../application/imageData';
import type { CanvasResourceReference } from './canvas-resource-references';

const failedPreviews = new Set<string>();

export function reportResourcePreviewFailure(url: string) {
  if (!url || failedPreviews.has(url)) return;
  failedPreviews.add(url);
  if (failedPreviews.size > 128) failedPreviews.delete(failedPreviews.values().next().value!);
  window.dispatchEvent(new Event('siqi-preview-retry'));
}

/** Resolve the copied editor's preview references through the host media store. */
export function useResolvedCanvasResourceReferences(references: CanvasResourceReference[]) {
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const refresh = () => setRetry(value => value + 1);
    window.addEventListener('siqi-preview-retry', refresh);
    return () => window.removeEventListener('siqi-preview-retry', refresh);
  }, []);
  const signature = JSON.stringify(references.map(reference => reference.previewUrl || ''));
  useEffect(() => {
    let active = true;
    const sources = JSON.parse(signature) as string[];
    void Promise.all(sources.filter(Boolean).map(async source => {
      try { return [source, resolveImageDisplayUrl(await getAssetDisplaySource(source))] as const; }
      catch { return [source, ''] as const; }
    })).then(entries => { if (active) setResolved(Object.fromEntries(entries)); });
    return () => { active = false; };
  }, [signature, retry]);
  return useMemo(() => references.map(reference => ({
    ...reference,
    previewUrl: reference.previewUrl
      ? resolved[reference.previewUrl] ?? (reference.previewUrl.startsWith('asset-media:') ? undefined : resolveImageDisplayUrl(reference.previewUrl))
      : undefined,
  })), [references, resolved]);
}
