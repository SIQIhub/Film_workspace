import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { PoseLibraryService, poseLibrary } from './poseLibrary';
import { emptyPoseLibrary, type PoseLibraryData } from '../domain/types';
import { inspectPoseImage, inspectPoseImageBytes, persistPoseBlob, readPoseBlob } from './media';
import { isAdultPoseSystem, previewPoseLibraryPack, resolvePoseRemote, validatePoseRemoteUrl } from '../domain/importer';
import { inspectPoseSettingsMedia, materializePoseSettingsMedia, packPoseSettingsMedia } from './portability';
import type { AssetRecord } from '@/features/assets/application/assetCatalog';
import type { SettingsBundlePayload } from '@/features/portability/application/types';
import { applySettingsWithMedia, buildSettingsBundle, exportSettingsWithMedia, inspectSettingsWithMedia, parseSettingsBundle } from '@/features/portability/application/settingsPortability';
import { useSettingsStore } from '@/stores/settingsStore';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock('@/commands/projectState', () => ({ getProjectRecord: vi.fn(), listProjectSummaries: vi.fn(async () => []) }));
const png = () => new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1UAAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], { type: 'image/png' });
const pack = (items: object[], key = 'fixture') => JSON.stringify({ format: 'yingce-pose-library', version: 1, source: { key, name: '测试图库', baseUrl: 'https://example.com/poses/' }, items });
const row = (key: string, angle = 'front', group = 'same') => ({ key, group, name: '站立', system: '全身', category: '站姿', angle, image: `${key}.png` });
function fixture(options: { flush?: () => Promise<void> } = {}) {
  let data = emptyPoseLibrary(); let fail = false; const assets = new Map<string, AssetRecord>();
  const download = vi.fn(async () => png());
  const service = new PoseLibraryService({ document: { load: () => data, save: (next) => { data = structuredClone(next); }, flush: async () => { await options.flush?.(); if (fail) throw new Error('磁盘写入失败'); }, status: () => ({ mode: 'persistent' }) },
    persistBlob: persistPoseBlob, readBlob: readPoseBlob, inspectImage: inspectPoseImage, thumbnail: async () => png(), download,
    saveAsset: async (input) => { const asset = { ...input, id: input.id!, favorite: false, createdAt: 1 }; assets.set(asset.id, asset); return asset; },
  });
  return { service, download, assets, failWrites: () => { fail = true; } };
}

describe('pose library source migration', () => {
  it('previews both source formats, requires pack version, and retains explicit adult-system defaults', () => {
    expect(previewPoseLibraryPack(JSON.stringify([{ id: 'p001_front', 体系: '全身', 姿势名称: '站立', 原图: 'img/a.png' }]))).toMatchObject({ format: 'ai-pose-gallery-zh', total: 1, systems: [{ name: '全身', count: 1 }] });
    expect(previewPoseLibraryPack(pack([row('front')]))).toMatchObject({ format: 'yingce-pose-library', total: 1 });
    expect(() => previewPoseLibraryPack(pack([row('front')]).replace('"version":1', '"version":2'))).toThrow();
    expect(isAdultPoseSystem('全身・成人')).toBe(true); expect(isAdultPoseSystem('运动')).toBe(false);
  });
  it('rejects unsafe sources and traversals, without accepting encoded path escapes', () => {
    for (const value of ['http://localhost/x', 'http://127.0.0.1/x', 'http://2130706433/x', 'https://u:p@example.com/a', 'file:///a']) expect(() => validatePoseRemoteUrl(value)).toThrow();
    for (const ref of ['../a', '%2e%2e/a', '/a', 'a\\b']) expect(() => resolvePoseRemote('https://example.com/', ref)).toThrow();
    expect(resolvePoseRemote('https://example.com/poses', 'img/a.png')).toBe('https://example.com/poses/img/a.png');
  });
  it('imports atomically, updates source identities, preserves ready files, and never merges names across sources', async () => {
    const { service } = fixture();
    const result = await service.importPack(pack([row('a'), row('b', 'side'), row('a'), { ...row('bad'), image: '../x' }]), '', ['全身']);
    expect(result).toMatchObject({ created: 2, skipped: 2 }); expect(result.invalid).toHaveLength(2);
    const ids = service.snapshot().items.map((x) => x.id);
    await service.sync({});
    await service.importPack(pack([row('a'), row('b', 'side')]), '', ['全身']);
    expect(service.snapshot().items.map((x) => x.id)).toEqual(ids); expect(service.snapshot().items.every((x) => x.status === 'ready')).toBe(true);
    await service.importPack(pack([row('c')], 'other'), '', ['全身']); await service.sync({});
    const catalog = await service.list({}); expect(catalog.total).toBe(2); expect(catalog.poses.find((x) => x.sourceKey === 'fixture')?.items).toHaveLength(2);
    const before = service.snapshot(); await expect(service.importPack(pack([row('bad')]), '', ['不存在'])).rejects.toThrow(); expect(service.snapshot()).toEqual(before);
  });
  it('filters groups by angle while keeping all visible angles, and disabled items never enter the picker', async () => {
    const { service } = fixture(); await service.importPack(pack([row('a'), row('b', 'side')]), '', ['全身']); await service.sync({});
    expect((await service.list({ angle: '侧面' })).poses[0].items).toHaveLength(2);
    await service.update(service.snapshot().items[0].id, { enabled: false }); expect((await service.list({})).poses[0].items).toHaveLength(1);
    await expect(service.copyForCanvas([service.snapshot().items[0].id])).rejects.toThrow('停用');
  });
  it('copies originals by stable item + digest, preserves copies on library delete, and enforces the 16-image cap', async () => {
    const { service, assets } = fixture(); const item = await service.create({ file: png(), name: '姿势', system: '测试', category: '站姿', angle: 'front', code: 'P1' });
    const first = await service.copyForCanvas([item.id]); const second = await service.copyForCanvas([item.id]); expect(first[0].assetId).toBe(second[0].assetId); expect(assets.size).toBe(1);
    await expect(service.copyForCanvas(Array(17).fill(item.id))).rejects.toThrow();
    await service.bulk({ action: 'delete', ids: [item.id] }); expect(service.snapshot().items).toHaveLength(0); expect(await readPoseBlob(first[0].source)).toBeInstanceOf(Blob); expect(assets.size).toBe(1);
  });
  it('stops synchronization without marking cancellation as failure and preserves old image on resync failure', async () => {
    const { service, download } = fixture(); await service.importPack(pack([row('a')]), '', ['全身']);
    const controller = new AbortController(); download.mockImplementationOnce(async () => { controller.abort(); throw new DOMException('Stopped', 'AbortError'); });
    await expect(service.sync({}, controller.signal)).rejects.toThrow(); expect(service.snapshot().items[0].status).toBe('pending');
    await service.sync({}); const ready = service.snapshot().items[0]; await service.bulk({ action: 'resync', ids: [ready.id] });
    download.mockRejectedValueOnce(new Error('network unavailable')); const result = await service.sync({}); expect(result.failed).toBe(1);
    const failed = service.snapshot().items[0]; expect(failed.imageSource).toBe(ready.imageSource); expect(failed.version).toBe(ready.version); expect(await readPoseBlob(failed.imageSource!)).toBeInstanceOf(Blob);
    await service.sync({ retryFailed: true }); expect(service.snapshot().items[0].status).toBe('ready');
  });
  it('keeps the sync lock until all cancelled workers finish and prevents a late successful write', async () => {
    const { service, download } = fixture();
    await service.importPack(pack([row('a'), row('b'), row('c'), row('d')]), '', ['全身']);
    const controller = new AbortController();
    let finishSlowWorker!: () => void;
    const slowWorker = new Promise<void>((resolve) => { finishSlowWorker = resolve; });
    download.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => controller.signal.addEventListener('abort', () => resolve(), { once: true }));
      controller.signal.throwIfAborted(); return png();
    });
    download.mockImplementationOnce(async () => { await slowWorker; return png(); });
    let settled = false;
    const running = service.sync({}, controller.signal).then(() => { settled = true; return null; }, (error: unknown) => { settled = true; return error; });
    try {
      await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(4));
      controller.abort(new DOMException('Stopped', 'AbortError'));
      // A different worker may already have completed; the slow one must still own the batch lock.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(settled).toBe(false);
      await expect(service.sync({})).rejects.toThrow('正在同步');
    } finally { finishSlowWorker(); await running; }
    expect(await running).toBeInstanceOf(DOMException);
    const stopped = service.snapshot();
    expect(stopped.items[0].status).toBe('pending'); expect(stopped.items[1].status).toBe('pending');
    expect(stopped.items.some((item) => item.status === 'failed')).toBe(false);
    await service.sync({}); expect(service.snapshot().items.every((item) => item.status === 'ready')).toBe(true);
  });
  it('imports and paginates a large catalogue without losing stable identities or unsynced metadata in backups', async () => {
    const { service } = fixture();
    const rows = Array.from({ length: 1600 }, (_, index) => ({ ...row(`pose-${index}`, index % 2 ? 'side' : 'front', `group-${Math.floor(index / 2)}`), name: `姿势 ${Math.floor(index / 2)}` }));
    expect(await service.importPack(pack(rows), '', ['全身'])).toMatchObject({ created: 1600, skipped: 0 });
    const ids = service.snapshot().items.map((item) => item.id);
    expect((await service.listAdmin({ page: 27, pageSize: 60 })).items).toHaveLength(40);
    expect(await service.sync({ limit: 40 })).toMatchObject({ processed: 40, succeeded: 40, stats: { ready: 40, pending: 1560 } });
    const first = await service.list({ page: 1, pageSize: 7 }); const second = await service.list({ page: 2, pageSize: 7 });
    expect(first.total).toBe(20); expect(first.poses).toHaveLength(7); expect(second.poses).toHaveLength(7);
    expect(first.poses.every((pose) => pose.items.length === 2)).toBe(true);
    expect(second.poses.some((pose) => first.poses.some((other) => other.key === pose.key))).toBe(false);
    await service.importPack(pack(rows), '', ['全身']); expect(service.snapshot().items.map((item) => item.id)).toEqual(ids);
    const data = service.snapshot();
    const payload: SettingsBundlePayload = { format: 'open-storyboard-settings', schemaVersion: 2, appVersion: 'test', createdAt: '', includesCredentials: false, categories: { prompts: { poseLibrary: data } } };
    const archive = await packPoseSettingsMedia(payload); const prepared = await inspectPoseSettingsMedia(archive, (text) => JSON.parse(text));
    expect(prepared.media.size).toBe(1); // Identical fixture bytes stay content-addressed, even in a large catalogue.
    const restored = fixture(); await materializePoseSettingsMedia(prepared); await restored.service.restore(prepared.payload.categories.prompts.poseLibrary);
    expect(restored.service.snapshot()).toEqual(data);
    expect((await restored.service.list({ page: 3, pageSize: 7 })).poses).toHaveLength(6);
  });
  it('does not commit a queued failure after the user stops synchronization', async () => {
    const flush = vi.fn(async () => {}); const { service, download } = fixture({ flush });
    await service.importPack(pack([row('queued')]), '', ['全身']); const id = service.snapshot().items[0].id;
    let releaseWrite!: () => void;
    flush.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseWrite = resolve; }));
    const edit = service.update(id, { name: '保留用户修改' }); await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'));
    download.mockRejectedValueOnce(new Error('临时下载失败'));
    const controller = new AbortController();
    const running = service.sync({}, controller.signal).catch((error: unknown) => error);
    try {
      await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
      controller.abort(new DOMException('Stopped', 'AbortError'));
    } finally { releaseWrite(); await edit; await running; }
    expect(await running).toBeInstanceOf(DOMException);
    expect(service.snapshot().items[0]).toMatchObject({ name: '保留用户修改', status: 'pending' });
    expect(service.snapshot().items[0].error).toBeUndefined();
    await service.sync({}); expect(service.snapshot().items[0].status).toBe('ready');
  });
  it('rejects malformed images and excessive pixel dimensions before decoding', async () => {
    expect(() => inspectPoseImageBytes(new TextEncoder().encode('<html>missing</html>'))).toThrow();
    const bytes = new Uint8Array(await png().arrayBuffer()); new DataView(bytes.buffer).setUint32(16, 9000); expect(() => inspectPoseImageBytes(bytes)).toThrow('尺寸');
  });
  it('does not publish a catalog mutation when durable storage rejects it', async () => {
    const { service, failWrites } = fixture(); await service.initialize(); failWrites(); await expect(service.importPack(pack([row('a')]), '', ['全身'])).rejects.toThrow('磁盘'); expect(service.snapshot().items).toEqual([]);
  });
  it('packages media separately, verifies all digests and restores stable references', async () => {
    const { service } = fixture(); await service.create({ file: png(), name: '姿势', system: '测试', category: '站姿', angle: 'front', code: 'P1' });
    const data = service.snapshot(); const payload: SettingsBundlePayload = { format: 'open-storyboard-settings', schemaVersion: 2, appVersion: 'test', createdAt: '', includesCredentials: false, categories: { prompts: { poseLibrary: data } } };
    const bytes = await packPoseSettingsMedia(payload); const prepared = await inspectPoseSettingsMedia(bytes, (text) => JSON.parse(text));
    expect(prepared.payload.categories.prompts.poseLibrary).toEqual(data); expect(prepared.media.size).toBe(1); expect(JSON.stringify(prepared.payload)).not.toContain('base64');
    await materializePoseSettingsMedia(prepared); const restored = fixture(); await restored.service.restore(prepared.payload.categories.prompts.poseLibrary); expect(restored.service.snapshot()).toEqual(data);
    const invalid: PoseLibraryData = { ...data, items: data.items.map((x) => ({ ...x, imageSource: x.imageSource!.replace(/:[a-f0-9]{64}$/, `:${'0'.repeat(64)}`) })) };
    await expect(restored.service.restore(invalid)).rejects.toThrow('缺失'); expect(restored.service.snapshot()).toEqual(data);
  });
  it('round-trips the UI archive, preserves source keys, and rolls back catalog and settings together', async () => {
    await poseLibrary.initialize();
    const original = poseLibrary.snapshot(); const settings = useSettingsStore.getState();
    const { service } = fixture(); await service.create({ file: png(), name: '恢复测试', system: '测试', category: '站姿', angle: 'front', code: 'P2' });
    try {
      await poseLibrary.restore(service.snapshot());
      const archive = await exportSettingsWithMedia(); expect(archive.filename).toMatch(/\.zip$/);
      const prepared = await inspectSettingsWithMedia(archive.blob);
      expect(parseSettingsBundle(JSON.stringify(buildSettingsBundle())).categories.prompts.poseLibrary).toEqual(service.snapshot());
      await poseLibrary.restore(emptyPoseLibrary());
      await applySettingsWithMedia(prepared, new Set(['prompts'])); expect(poseLibrary.snapshot()).toEqual(service.snapshot());
      // Old JSON has no library field and must never clear the existing catalog.
      await applySettingsWithMedia({ payload: { ...prepared.payload, categories: { general: { hideProviderGuidePopover: true } } }, media: new Map() }, new Set(['general']));
      expect(poseLibrary.snapshot()).toEqual(service.snapshot());
      const before = poseLibrary.snapshot(); const incoming = structuredClone(before); incoming.items[0].name = '失败不应覆盖';
      const broken = { ...prepared, payload: { ...prepared.payload, categories: { prompts: { poseLibrary: incoming }, general: { hideProviderGuidePopover: false } } } };
      const setter = vi.spyOn(useSettingsStore, 'setState'); setter.mockImplementationOnce(() => { throw new Error('设置写入失败'); });
      await expect(applySettingsWithMedia(broken, new Set(['prompts', 'general']))).rejects.toThrow('设置写入失败');
      setter.mockRestore(); expect(poseLibrary.snapshot()).toEqual(before); expect(useSettingsStore.getState().hideProviderGuidePopover).toBe(true);
    } finally { vi.restoreAllMocks(); await poseLibrary.restore(original); useSettingsStore.setState(settings, true); }
  });
});
