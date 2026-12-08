import { z } from 'zod';
import { normalizeCharacterLibrary } from './normalizeCharacters';
import type { Character } from './types';

export const characterBackupAssetSchema = z.object({ id: z.string().min(1), kind: z.enum(['image', 'audio']), name: z.string().min(1), source: z.string().regex(/^asset-media:(?:image|audio)%2F[^:]+:[a-f0-9]{64}$/), createdAt: z.number().nonnegative() }).strict();
export type CharacterBackupAsset = z.infer<typeof characterBackupAssetSchema>;
export interface CharacterBackup { characters: Character[]; assets: CharacterBackupAsset[] }
export function parseCharacterBackup(value: unknown): CharacterBackup {
  const outer = z.object({ characters: z.array(z.unknown()).max(10000), assets: z.array(characterBackupAssetSchema).max(20000) }).strict().parse(value);
  const normalized = normalizeCharacterLibrary({ characters: outer.characters });
  if (normalized.issues.length) throw new Error('人物库备份包含无效记录');
  const assets = new Map(outer.assets.map((asset) => [asset.id, asset]));
  if (assets.size !== outer.assets.length) throw new Error('人物库备份素材 ID 重复');
  for (const character of normalized.characters) {
    for (const image of character.images) if (assets.get(image.assetId)?.kind !== 'image') throw new Error('人物库备份图片缺失');
    if (character.voice?.kind === 'sample' && assets.get(character.voice.sampleAssetId)?.kind !== 'audio') throw new Error('人物库备份声音缺失');
  }
  for (const asset of assets.values()) if (!asset.source.startsWith(`asset-media:${asset.kind}%2F`)) throw new Error('人物库备份素材类型不符');
  return { characters: normalized.characters, assets: outer.assets };
}
