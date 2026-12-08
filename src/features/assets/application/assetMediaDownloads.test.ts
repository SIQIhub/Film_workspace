import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadAsset, downloadMediaSource } from './assetDownloads';
import { persistAssetBlob } from './assetMediaStorage';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn(), convertFileSrc: (s: string) => s }));
type Download = { href: string; download: string; target?: string; removed: boolean; click(): void; remove(): void };
const clicked: Download[] = [];
beforeAll(() => {
  vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: () => {
    const anchor: Download = { href: '', download: '', removed: false, click: () => clicked.push(anchor), remove: () => { anchor.removed = true; } };
    return anchor;
  } });
});
beforeEach(() => { clicked.length = 0; });
afterAll(() => vi.unstubAllGlobals());

describe('shared canvas audio and video browser download', () => {
  it.each([['audio/mp4', 'clip.m4a'], ['video/mp4', 'clip.mp4']])('hydrates %s asset bytes before triggering download', async (mime, name) => {
    const original = new Uint8Array([0, 1, 2, 240, 255]);
    const source = await persistAssetBlob(new Blob([original], { type: mime }));
    await downloadMediaSource(source, name);
    expect(clicked).toHaveLength(1);
    expect(clicked[0].href).toMatch(/^blob:/);
    expect(clicked[0].href).not.toContain('asset-media:');
    expect(clicked[0]).toMatchObject({ download: name, removed: true });
    expect(clicked[0].target).toBeUndefined();
    const response = await fetch(clicked[0].href);
    expect(response.headers.get('content-type')).toBe(mime);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(original);
  });
  it('reports missing persisted media without creating a misleading download', async () => {
    await expect(downloadMediaSource(`asset-media:audio%2Fwav:${'f'.repeat(64)}`, 'missing.wav')).rejects.toThrow('missing');
    expect(clicked).toHaveLength(0);
  });
  it('adds the actual format for viewer, selection and workbench callers without filenames', async () => {
    const source = await persistAssetBlob(new Blob(['webm'], { type: 'video/webm' }));
    await downloadMediaSource(source, '裁剪结果');
    await downloadMediaSource(source);
    await downloadMediaSource(source, source);
    await downloadAsset({ id: 'saved-video', kind: 'video', source, name: '素材视频' });
    expect(clicked.map(anchor => anchor.download)).toEqual(['裁剪结果.webm', 'asset.webm', 'asset.webm', '素材视频.webm']);
  });
});
