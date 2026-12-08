import { CharacterDetailsDialog } from './CharacterDetailsDialog';
export { CharacterMedia } from './CharacterMedia';
export function CharacterEditor({ characterId, onClose }: { characterId: string; onClose(): void }) { return <CharacterDetailsDialog characterId={characterId} onClose={onClose} />; }
