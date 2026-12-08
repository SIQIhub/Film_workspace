import { downloadSourcesFor } from './assetCatalog';
import { getAssetDisplaySource } from './assetMediaStorage';
import { resolveMediaDownloadName } from './mediaFileName';
import { resolveImageDisplayUrl } from '@/features/canvas/application/imageData';
import type { AssetDownloadSource } from './assetCatalog';

export interface AssetDownload {
  id: string;
  name: string;
  url: string;
}

/** Text is content, not a path/URL; encoding retains Unicode, whitespace and literal media prefixes. */
export async function prepareAssetDownload(asset: AssetDownloadSource): Promise<AssetDownload> {
  if (asset.kind === 'text') return {
    id: asset.id,
    name: /\.(txt|md|markdown|json|csv|srt|vtt)$/i.test(asset.name) ? asset.name : `${asset.name}.txt`,
    url: `data:text/plain;charset=utf-8,${encodeURIComponent(asset.source)}`,
  };
  return { id: asset.id, name: resolveMediaDownloadName(asset.source, asset.name), url: resolveImageDisplayUrl(await getAssetDisplaySource(asset.source)) };
}

export async function downloadAsset(asset: AssetDownloadSource): Promise<void> {
  const prepared = await prepareAssetDownload(asset);
  triggerDownload(prepared.url, prepared.name);
}

/** All canvas media downloads hydrate durable handles before creating the browser download. */
export async function downloadMediaSource(source: string, name = 'asset'): Promise<void> {
  const url = resolveImageDisplayUrl(await getAssetDisplaySource(source));
  triggerDownload(url, resolveMediaDownloadName(source, name));
}

function triggerDownload(url: string, name: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noreferrer';
  document.body.append(anchor);
  try { anchor.click(); }
  finally { anchor.remove(); }
}

export async function downloadAssets(ids: readonly string[]): Promise<void> {
  for (const asset of await downloadSourcesFor(ids)) await downloadAsset(asset);
}
