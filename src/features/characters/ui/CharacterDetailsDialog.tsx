import { QueryClientProvider } from '@tanstack/react-query';
import { SiqiComponentsProvider } from '@/features/canvas/siqi/SiqiComponentsProvider';
import { CanvasCharacterReferenceModal } from '../siqi/canvas-character-reference-modal';
import { CanvasCharacterLibraryModal } from '../siqi/canvas-character-library-modal';
import { characterQueryClient, detailFrom, resourceFileUrl, type ProjectCharacterDetail } from '../siqi/hostBridge';
import { useCharacterLibraryStore } from '../store/characterLibraryStore';
import { useCharacters } from '../store/useCharacters';
import { selectedCharacterOutfit } from '../domain/characterDetails';
import { UiModal } from '@/components/ui';
import './character-studio.css';

export function CharacterDetailsDialog({ characterId, selectedOutfitId, onSelectOutfit, onClose }: { characterId: string; selectedOutfitId?: string; onSelectOutfit?: (id: string) => void; onClose(): void }) {
  const character = useCharacters().find((item) => item.id === characterId);
  if (!character) return <UiModal isOpen title="角色资料" onClose={onClose}><p role="alert">角色已被删除或不存在</p></UiModal>;
  const detail = detailFrom(character); const outfit = selectedCharacterOutfit(character, selectedOutfitId);
  const updated = (_detail: ProjectCharacterDetail, next?: string) => { if (next) onSelectOutfit?.(next); void useCharacterLibraryStore.getState().refresh(); };
  return <QueryClientProvider client={characterQueryClient}><SiqiComponentsProvider><CanvasCharacterReferenceModal open onClose={onClose} onUpdated={updated} node={{ id: characterId, title: character.name, metadata: { characterAssetId: characterId, selectedOutfitId: outfit?.id, characterDefinition: detail.character.definition, characterCoverUrl: outfit ? resourceFileUrl(outfit.assetId) : undefined } }} /></SiqiComponentsProvider></QueryClientProvider>;
}
export function CharacterLibraryPicker({ open, onClose, onInsert, imageAssetId, audioAssetId, imageTitle, audioTitle }: { open: boolean; onClose(): void; onInsert: (ids: { characterId: string }[]) => Promise<void> | void; imageAssetId?: string; audioAssetId?: string; imageTitle?: string; audioTitle?: string }) {
  return <QueryClientProvider client={characterQueryClient}><SiqiComponentsProvider><CanvasCharacterLibraryModal open={open} onClose={onClose} onInsert={onInsert} imageResourceId={imageAssetId} audioResourceId={audioAssetId} imageTitle={imageTitle} audioTitle={audioTitle} /></SiqiComponentsProvider></QueryClientProvider>;
}
