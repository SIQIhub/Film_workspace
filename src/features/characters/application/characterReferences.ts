import { resolveAsset, type AssetRecord } from '@/features/assets/application/assetCatalog';
import { CANVAS_COMMAND_VERSION, type CreateNodeCommand } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import type { Character } from '../domain/types';
import { characterOutfits, compileCharacterPrompt, selectedCharacterOutfit } from '../domain/characterDetails';
import { characterLibrary } from './characterLibraryService';

export interface CharacterReference { characterId: string; selectedOutfitId?: string; revisionPolicy?: 'current' | 'pinned'; revision?: number }
export interface ResolvedCharacterReference {
  character: Character; characterId: string; revision: number; selectedOutfitId?: string; prompt: string;
  images: AssetRecord[]; sampleAudio?: AssetRecord; providerVoice?: { providerId: string; voiceId: string };
}
export async function resolveCharacterReference(reference: CharacterReference, ports: {
  getCharacter?: (id: string) => Promise<Character | undefined>; resolveAsset?: typeof resolveAsset;
  requiredKinds?: readonly ('image' | 'audio')[];
} = {}): Promise<ResolvedCharacterReference> {
  const character = ports.getCharacter ? await ports.getCharacter(reference.characterId) : (await characterLibrary.snapshot()).characters.find((x) => x.id === reference.characterId);
  if (!character) throw new Error('引用的角色已被删除或不存在');
  const revision = character.revision || 1;
  if (reference.revisionPolicy === 'pinned' && reference.revision !== revision) throw new Error('固定版本与角色当前版本不一致，请重新选择角色版本');
  const outfit = selectedCharacterOutfit(character, reference.selectedOutfitId);
  if (reference.selectedOutfitId && !outfit) throw new Error('所选角色造型已被删除，请重新选择');
  const read = ports.resolveAsset || resolveAsset; const images: AssetRecord[] = [];
  const ids = outfit ? [outfit.assetId] : character.mainImage ? [character.mainImage.assetId, ...(character.representations || []).map((x) => x.assetId)] : [];
  const requiredKinds = ports.requiredKinds ?? ['image', 'audio'];
  for (const id of new Set(ids)) {
    const asset = await read(id);
    if (!asset || asset.kind !== 'image') { if (requiredKinds.includes('image')) throw new Error('角色形象素材已失效'); continue; }
    images.push(asset);
  }
  const result: ResolvedCharacterReference = { character, characterId: character.id, revision, selectedOutfitId: outfit?.id, prompt: compileCharacterPrompt(character, outfit?.id), images };
  if (character.voice?.kind === 'sample') {
    const audio = await read(character.voice.sampleAssetId);
    if (!audio || audio.kind !== 'audio') { if (requiredKinds.includes('audio')) throw new Error('角色声音样本已失效'); }
    else result.sampleAudio = audio;
  }
  if (character.voice?.kind === 'provider') result.providerVoice = { providerId: character.voice.providerId, voiceId: character.voice.voiceId };
  return result;
}
export function createCharacterCardCommand(character: Character, position = { x: 0, y: 0 }, nodeId?: string, selectedOutfitId?: string): CreateNodeCommand {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !character.id.trim()) throw new Error('角色卡位置或角色 ID 无效');
  const selected = selectedCharacterOutfit(character, selectedOutfitId);
  if (selectedOutfitId && !selected) throw new Error('所选角色造型不存在');
  return { type: 'node.create', version: CANVAS_COMMAND_VERSION, input: { nodeType: CANVAS_NODE_TYPES.textAnnotation, position, ...(nodeId ? { nodeId } : {}), configuration: {
    displayName: character.name, content: compileCharacterPrompt(character, selected?.id), variant: 'character', characterId: character.id,
    revisionPolicy: 'current', revision: character.revision || 1, ...(selected ? { selectedOutfitId: selected.id } : {}),
  } } };
}
export function characterReferenceImage(character: Character, selectedOutfitId?: string) {
  const outfit = selectedCharacterOutfit(character, selectedOutfitId);
  return outfit ? { assetId: outfit.assetId, outfitId: outfit.id } : undefined;
}
export { characterOutfits };
