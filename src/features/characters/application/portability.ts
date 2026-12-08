import { deleteAssetReference, resolveAsset, saveAsset } from '@/features/assets/application/assetCatalog';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { readMediaBlob } from '@/features/canvas/application/media/resources';
import { characterLibrary } from './characterLibraryService';
import { parseCharacterBackup, type CharacterBackup, type CharacterBackupAsset } from '../domain/characterBackup';

export async function buildCharacterBackup(): Promise<CharacterBackup> {
  const { characters } = await characterLibrary.snapshot();
  const ids = new Set(characters.flatMap((character) => [...character.images.map((image) => image.assetId), ...(character.voice?.kind === 'sample' ? [character.voice.sampleAssetId] : [])]));
  const assets: CharacterBackupAsset[] = [];
  for (const id of ids) {
    const asset = await resolveAsset(id);
    if (!asset || (asset.kind !== 'image' && asset.kind !== 'audio')) throw new Error('人物库备份引用了失效素材');
    const blob = await readMediaBlob(asset.source, undefined, asset.kind === 'audio');
    if (blob.size > 64 * 1024 * 1024 || !blob.type.startsWith(`${asset.kind}/`)) throw new Error('人物素材超过 64 MB 或类型无效');
    assets.push({ id, kind: asset.kind, name: asset.name, source: await persistAssetBlob(blob), createdAt: asset.createdAt });
  }
  return parseCharacterBackup({ characters, assets });
}

/** Assets retain their ids. Existing unrelated identities cannot be overwritten by an import. */
export async function restoreCharacterBackup(value: unknown): Promise<() => Promise<void>> {
  const backup = parseCharacterBackup(value); const previous = await characterLibrary.snapshot();
  const missing: CharacterBackupAsset[] = [];
  for (const asset of backup.assets) {
    const current = await resolveAsset(asset.id);
    if (!current) { missing.push(asset); continue; }
    if (current.kind !== asset.kind) throw new Error('人物素材 ID 与现有素材冲突');
    const source = await persistAssetBlob(await readMediaBlob(current.source, undefined, current.kind === 'audio'));
    if (source !== asset.source) throw new Error('人物素材 ID 与现有素材内容冲突');
  }
  const created: string[] = [];
  const rollback = async () => { await characterLibrary.restore({ characters: previous.characters }); for (const id of created) await deleteAssetReference(id); };
  try {
    for (const asset of missing) { await saveAsset({ ...asset, origin: 'uploaded', metadata: {} }); created.push(asset.id); }
    await characterLibrary.restore({ characters: backup.characters });
    return rollback;
  } catch (error) { try { await rollback(); } catch (failure) { throw new AggregateError([error, failure], '人物库恢复及回滚失败'); } throw error; }
}
