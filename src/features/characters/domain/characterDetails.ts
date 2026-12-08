import { CHARACTER_PROFILE_FIELDS, type Character, type CharacterDefinition, type CharacterOutfit, type CharacterRepresentation, type CharacterVoiceProfile } from './types';

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export function normalizeCharacterDefinition(value: unknown): CharacterDefinition {
  if (!isRecord(value)) return {};
  const result: CharacterDefinition = {};
  for (const field of CHARACTER_PROFILE_FIELDS) {
    if (field === 'aliases') {
      if (value.aliases === undefined) continue;
      const aliases = Array.isArray(value.aliases) ? value.aliases : typeof value.aliases === 'string' ? value.aliases.split(/[,，、]/) : [];
      result.aliases = [...new Set(aliases.map(clean).filter(Boolean))];
    } else if (typeof value[field] === 'string') result[field] = clean(value[field]);
  }
  return result;
}
export function normalizeCharacterOutfits(value: unknown, imageIds: Set<string>, mainId?: string, clothing?: string): CharacterOutfit[] {
  const outfits: CharacterOutfit[] = []; const seen = new Set<string>();
  for (const [index, item] of (Array.isArray(value) ? value : []).entries()) {
    if (!isRecord(item)) continue;
    const id = clean(item.id) || `outfit-${index + 1}`; const assetId = clean(item.assetId);
    if (!assetId || !imageIds.has(assetId) || seen.has(id)) continue;
    seen.add(id); outfits.push({ id, assetId, name: clean(item.name) || `造型 ${outfits.length + 1}`, ...(typeof item.clothing === 'string' ? { clothing: clean(item.clothing) } : {}) });
  }
  if (!outfits.length && mainId) outfits.push({ id: 'default', name: '默认造型', assetId: mainId, ...(clothing ? { clothing } : {}) });
  return outfits;
}
export function normalizeCharacterRepresentations(value: unknown, images: Set<string>, outfits: CharacterOutfit[]): CharacterRepresentation[] {
  const output: CharacterRepresentation[] = []; const seen = new Set<string>();
  for (const item of Array.isArray(value) ? value : []) {
    if (!isRecord(item) || !images.has(clean(item.assetId)) || !clean(item.role)) continue;
    const outfitId = clean(item.outfitId); const role = clean(item.role); const key = `${clean(item.assetId)}:${role}:${outfitId}`;
    if (seen.has(key) || (outfitId && !outfits.some((x) => x.id === outfitId))) continue;
    seen.add(key); output.push({ assetId: clean(item.assetId), role, ...(outfitId ? { outfitId } : {}) });
  }
  return output;
}
export function normalizeVoiceProfile(value: unknown): CharacterVoiceProfile | undefined {
  if (!isRecord(value)) return undefined;
  return { ...(clean(value.name) ? { name: clean(value.name) } : {}), ...(clean(value.description) ? { description: clean(value.description) } : {}) };
}
export function characterOutfits(character: Character): CharacterOutfit[] {
  return normalizeCharacterOutfits(character.outfits, new Set(character.images.map((x) => x.assetId)), character.mainImage?.assetId, character.definition?.clothing);
}
export function selectedCharacterOutfit(character: Character, selectedOutfitId?: string): CharacterOutfit | undefined {
  const outfits = characterOutfits(character);
  if (selectedOutfitId) return outfits.find((x) => x.id === selectedOutfitId);
  return outfits.find((x) => x.id === character.defaultOutfitId) || outfits[0];
}
export function compileCharacterPrompt(character: Character, selectedOutfitId?: string): string {
  const outfit = selectedCharacterOutfit(character, selectedOutfitId); const definition = { ...character.definition, ...(outfit?.clothing !== undefined ? { clothing: outfit.clothing } : {}) };
  const fields = [definition.role, definition.appearance, definition.physique, definition.clothing, definition.personality, definition.props, definition.consistencyPrompt, character.description].filter((x): x is string => Boolean(x?.trim()));
  return [`【角色卡：${character.name}】`, ...fields].join('\n');
}
