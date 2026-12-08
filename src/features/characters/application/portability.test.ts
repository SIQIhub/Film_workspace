import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { saveAsset, resolveAsset } from '@/features/assets/application/assetCatalog';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { characterLibrary } from './characterLibraryService';
import { resolveCharacterReference } from './characterReferences';
import { buildCharacterBackup, restoreCharacterBackup } from './portability';
import { buildSettingsBundle, exportSettingsWithMedia, inspectSettingsWithMedia, applySettingsWithMedia, scanSensitiveSettingsExport } from '@/features/portability/application/settingsPortability';
import { packPoseSettingsMedia, inspectPoseSettingsMedia } from '@/features/poseLibrary/application/portability';
import { parseCharacterBackup } from '../domain/characterBackup';
import { useSettingsStore } from '@/stores/settingsStore';

vi.mock('@/commands/projectState', () => ({ getProjectRecord: vi.fn(), listProjectSummaries: vi.fn(async () => []) }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn(), convertFileSrc: (value: string) => value }));
beforeEach(async () => { await characterLibrary.restore({ characters: [] }); });
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1UAAAAASUVORK5CYII='), (value) => value.charCodeAt(0));
function wav(sample = 0) {
  const bytes = new Uint8Array(46); const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  text(0, 'RIFF'); view.setUint32(4, 38, true); text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, 2, true); view.setInt16(44, sample, true);
  return new Blob([bytes], { type: 'audio/wav' });
}

async function create() {
  const image = await saveAsset({ source: await persistAssetBlob(new Blob([png], { type: 'image/png' })), kind: 'image', name: '归档图片', origin: 'uploaded', metadata: {} });
  const audio = await saveAsset({ source: await persistAssetBlob(wav()), kind: 'audio', name: '归档声音', origin: 'uploaded', metadata: {} });
  const character = await characterLibrary.create({ name: '归档验收', images: [{ assetId: image.id }], voice: { kind: 'sample', sampleAssetId: audio.id }, definition: { role: '测试', voiceLanguage: '中文' }, voiceProfile: { name: '声音', description: '说明' } });
  return { character, image, audio };
}

it('exports characters and image/audio bytes in the existing settings ZIP, then restores ids and revisions', async () => {
  const { character, image, audio } = await create();
  const exported = await exportSettingsWithMedia(); expect(exported.filename).toMatch(/\.zip$/);
  const prepared = await inspectSettingsWithMedia(exported.blob);
  expect(prepared.media.size).toBe(2);
  expect(scanSensitiveSettingsExport(JSON.stringify(prepared.payload))).toEqual([]);
  expect(JSON.stringify(prepared.payload)).not.toContain('base64');
  await characterLibrary.update(character.id, { name: '临时修改', voice: { kind: 'none' } });
  await applySettingsWithMedia(prepared, new Set(['prompts']));
  expect((await characterLibrary.snapshot()).characters).toEqual([character]);
  expect((await resolveAsset(image.id))?.source).toBe(image.source); expect((await resolveAsset(audio.id))?.source).toBe(audio.source);
});

it('keeps existing characters when an old settings bundle has no character field', async () => {
  const { character } = await create();
  await applySettingsWithMedia({ payload: buildSettingsBundle(), media: new Map() }, new Set(['prompts']));
  expect((await characterLibrary.snapshot()).characters).toEqual([character]);
});

it('executes sample replacement, unbinding, provider binding, revision checks and delete/restore through durable services', async () => {
  const { character, image, audio } = await create();
  const replacement = await saveAsset({ source: await persistAssetBlob(wav(12)), kind: 'audio', name: '替换样本', origin: 'uploaded', metadata: {} });
  const reference = { characterId: character.id };
  const pinned = { ...reference, revisionPolicy: 'pinned' as const, revision: character.revision };
  expect((await resolveCharacterReference(pinned)).sampleAudio?.id).toBe(audio.id);
  const replaced = await characterLibrary.update(character.id, { voice: { kind: 'sample', sampleAssetId: replacement.id }, voiceProfile: { name: '替换后的声音', description: '测试说明' } });
  expect((await resolveCharacterReference(reference)).sampleAudio?.id).toBe(replacement.id);
  await expect(resolveCharacterReference(pinned)).rejects.toThrow('固定版本');
  const sampleBackup = await inspectSettingsWithMedia((await exportSettingsWithMedia()).blob);
  const unbound = await characterLibrary.update(character.id, { voice: { kind: 'none' } });
  expect(unbound.revision).toBe((replaced.revision || 1) + 1);
  const detached = await resolveCharacterReference(reference); expect(detached.sampleAudio).toBeUndefined(); expect(detached.providerVoice).toBeUndefined();
  const provider = await characterLibrary.update(character.id, { voice: { kind: 'provider', providerId: 'isolated-test-channel', voiceId: 'isolated-test-voice' } });
  const resolved = await resolveCharacterReference(reference);
  expect(resolved.providerVoice).toEqual({ providerId: 'isolated-test-channel', voiceId: 'isolated-test-voice' }); expect(resolved.sampleAudio).toBeUndefined();
  const providerBackup = await inspectSettingsWithMedia((await exportSettingsWithMedia()).blob);
  await characterLibrary.delete(character.id);
  await expect(resolveCharacterReference(reference)).rejects.toThrow('已被删除');
  for (const asset of [image, audio, replacement]) expect((await resolveAsset(asset.id))?.source).toBe(asset.source);
  await applySettingsWithMedia(sampleBackup, new Set(['prompts']));
  expect((await characterLibrary.snapshot()).characters).toEqual([replaced]);
  expect((await resolveCharacterReference({ ...pinned, revision: replaced.revision })).sampleAudio?.id).toBe(replacement.id);
  await applySettingsWithMedia(providerBackup, new Set(['prompts']));
  expect((await characterLibrary.snapshot()).characters).toEqual([provider]);
  expect((await resolveCharacterReference({ ...pinned, revision: provider.revision })).providerVoice).toEqual(resolved.providerVoice);
});

it('rejects missing media and conflicting asset identities before replacing the library', async () => {
  const { character, image } = await create(); const backup = await buildCharacterBackup();
  expect(() => parseCharacterBackup({ ...backup, assets: [] })).toThrow('图片缺失');
  const broken = structuredClone(backup); broken.assets[0].source = `asset-media:image%2Fpng:${'b'.repeat(64)}`;
  await expect(restoreCharacterBackup(broken)).rejects.toThrow('内容冲突');
  expect((await characterLibrary.snapshot()).characters).toEqual([character]);
  const payload = buildSettingsBundle(); payload.categories.prompts.characterLibrary = backup;
  const packed = await packPoseSettingsMedia(payload);
  const prepared = await inspectPoseSettingsMedia(packed, (text) => JSON.parse(text));
  expect(prepared.media.has(image.source)).toBe(true);
});

it('rolls character records back when another selected settings category fails', async () => {
  const { character } = await create(); const prepared = await inspectSettingsWithMedia((await exportSettingsWithMedia()).blob);
  const changed = await characterLibrary.update(character.id, { name: '恢复前名称' });
  const original = useSettingsStore.setState;
  let failed = false;
  const spy = vi.spyOn(useSettingsStore, 'setState').mockImplementation((...args: Parameters<typeof original>) => { if (!failed) { failed = true; throw new Error('设置写入失败'); } return original(...args); });
  try { await expect(applySettingsWithMedia(prepared, new Set(['prompts']))).rejects.toThrow('设置写入失败'); }
  finally { spy.mockRestore(); }
  expect((await characterLibrary.snapshot()).characters).toEqual([changed]);
});
