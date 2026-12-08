import { Volume2, ImageOff } from 'lucide-react';
import { useCharacters } from '../store/useCharacters';
import { selectedCharacterOutfit, characterOutfits } from '../domain/characterDetails';
import { CanvasNodeOutfitSelector } from '../siqi/character-outfit-bar';
import { CharacterMedia } from './CharacterMedia';
import './character-studio.css';

/** Content only: the host textAnnotation renderer keeps selection, resize and connection shell. */
export function CharacterCardContent({ characterId, selectedOutfitId, onSelectOutfit, onOpenDetails }: { characterId: string; selectedOutfitId?: string; onSelectOutfit(id: string): void; onOpenDetails(): void }) {
  const character = useCharacters().find((item) => item.id === characterId);
  if (!character) return <div className="character-card-content" role="alert">角色已被删除或不存在</div>;
  const selected = selectedCharacterOutfit(character, selectedOutfitId); const outfits = characterOutfits(character).map(({ assetId, ...outfit }) => ({ ...outfit, resourceId: assetId }));
  return <div className="character-card-content canvas-themed-surface" onDoubleClick={onOpenDetails}>
    <button type="button" className="character-card-cover nodrag" onClick={onOpenDetails}>{selected ? <CharacterMedia assetId={selected.assetId} className="h-full w-full object-contain" /> : <ImageOff />}</button>
    <div className="character-card-caption"><strong>{character.name}</strong>{character.definition?.role && <span>{character.definition.role}</span>}</div>
    {selectedOutfitId && !selected ? <p role="alert">所选造型已删除</p> : <CanvasNodeOutfitSelector outfits={outfits} activeOutfitId={selected?.id || ''} onSelect={(outfit) => onSelectOutfit(outfit.id)} />}
    <div className="character-card-status"><span>{selected ? '形象就绪' : '形象待完善'}</span><span><Volume2 size={12} />{character.voice?.kind && character.voice.kind !== 'none' ? character.voiceProfile?.name || '声音已绑定' : '声音未绑定'}</span></div>
  </div>;
}
