import { useState } from 'react';
import { ArrowDown, ArrowUp, ImagePlus, Star, Trash2 } from 'lucide-react';
import { UiButton, UiField, UiIconButton, UiInput, UiSelect, UiTextArea } from '@/components/ui';
import { AssetPickerDialog } from '@/features/assets/ui/AssetPickerDialog';
import { useCharacters } from '../store/useCharacters';
import { useCharacterLibraryStore } from '../store/characterLibraryStore';
import { CharacterMedia } from '../ui/CharacterMedia';
import { selectedCharacterOutfit } from '../domain/characterDetails';
import { characterQueryClient } from './hostBridge';
import { prepareCharacterMultiView } from '../application/characterCanvasActions';

async function refresh() { const error = useCharacterLibraryStore.getState().error; await useCharacterLibraryStore.getState().refresh(); if (error) useCharacterLibraryStore.setState({ error }); await characterQueryClient.invalidateQueries({ queryKey: ['character-studio'] }); }
function CharacterStoreError() { const error = useCharacterLibraryStore((state) => state.error); return error ? <p role="alert">{error.message}</p> : null; }
export function CharacterProfileExtras({ characterId }: { characterId: string }) {
  const character = useCharacters().find((x) => x.id === characterId);
  const [draft, setDraft] = useState<{ description: string; tags: string }>();
  if (!character) return null;
  const description = draft?.description ?? character.description ?? ''; const tags = draft?.tags ?? character.tags.join('，');
  return <section className="character-extra-fields"><UiField label="描述"><UiTextArea value={description} onChange={(e) => setDraft({ description: e.target.value, tags })} /></UiField><UiField label="标签"><UiInput value={tags} onChange={(e) => setDraft({ description, tags: e.target.value })} /></UiField>
    {draft && <div className="flex gap-2"><UiButton onClick={() => setDraft(undefined)}>还原</UiButton><UiButton onClick={async () => { const store = useCharacterLibraryStore.getState(); if (await store.updateCharacter(characterId, { description })) { if (await store.setTags(characterId, tags.split(/[,，]/).map((x) => x.trim()).filter(Boolean))) { setDraft(undefined); await refresh(); } } }}>保存描述与标签</UiButton></div>}<CharacterStoreError /></section>;
}
export function CharacterVisualExtras({ characterId, selectedOutfitId }: { characterId: string; selectedOutfitId?: string }) {
  const character = useCharacters().find((x) => x.id === characterId); const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const pending = useCharacterLibraryStore((state) => state.pendingCount > 0);
  if (!character) return null;
  const selected = selectedCharacterOutfit(character, selectedOutfitId); const store = useCharacterLibraryStore.getState();
  const move = async (index: number, offset: number) => { const ids = character.images.map((x) => x.assetId); [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]]; await store.reorderImages(characterId, ids); await refresh(); };
  const setRole = async (assetId: string, role: string) => { const views = (character.representations || []).filter((x) => x.assetId !== assetId || x.outfitId !== selectedOutfitId); if (role) views.push({ assetId, role, ...(selectedOutfitId ? { outfitId: selectedOutfitId } : {}) }); await store.updateCharacter(characterId, { representations: views }); await refresh(); };
  return <section className="character-extra-fields"><div className="flex justify-between gap-2"><strong className="text-sm">人物图片</strong><UiButton size="sm" icon={<ImagePlus />} disabled={pending} onClick={() => setPicking(true)}>添加图片</UiButton></div>
    {selected && selected.id !== character.defaultOutfitId && <UiButton size="sm" disabled={pending} onClick={async () => { await store.updateCharacter(characterId, { defaultOutfitId: selected.id }); await refresh(); }}>将所选造型设为默认</UiButton>}
    <div className="grid grid-cols-3 gap-2">{character.images.map((image, index) => <div key={image.assetId} className="overflow-hidden rounded border border-[var(--line)]"><CharacterMedia assetId={image.assetId} className="aspect-square w-full object-cover" /><div className="flex justify-between p-1">
      <UiIconButton aria-label="设为主图" active={character.mainImage?.assetId === image.assetId} disabled={pending} onClick={async () => { await store.setMainImage(characterId, image.assetId); await refresh(); }}><Star size={13} /></UiIconButton>
      <UiIconButton aria-label="前移" disabled={pending || index === 0} onClick={() => void move(index, -1)}><ArrowUp size={13} /></UiIconButton><UiIconButton aria-label="后移" disabled={pending || index === character.images.length - 1} onClick={() => void move(index, 1)}><ArrowDown size={13} /></UiIconButton>
      <UiIconButton aria-label="删除图片引用" disabled={pending} onClick={async () => { await store.removeImage(characterId, image.assetId); await refresh(); }}><Trash2 size={13} /></UiIconButton></div>
      <UiSelect aria-label="视图类型" value={character.representations?.find((x) => x.assetId === image.assetId && x.outfitId === selectedOutfitId)?.role || ''} onChange={(e) => void setRole(image.assetId, e.target.value)} disabled={pending}><option value="">未指定</option><option value="primary">主视图</option><option value="front">正面</option><option value="side">侧面</option><option value="back">背面</option><option value="turnaround_sheet">多视图</option></UiSelect></div>)}</div>
    {picking && <AssetPickerDialog title="添加人物图片" accept={['image']} remaining={{}} onPick={async (assets) => { for (const asset of assets) await store.addImage(characterId, asset.id); await refresh(); }} onClose={() => setPicking(false)} />}
    <UiButton size="sm" disabled={!selected || pending} onClick={async () => { setError(''); try { await prepareCharacterMultiView(characterId, selected?.id); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } }}>多视图生成</UiButton>{error && <p role="alert">{error}</p>}<CharacterStoreError />
  </section>;
}
export function CharacterVoiceExtras({ characterId }: { characterId: string }) {
  const character = useCharacters().find((x) => x.id === characterId); const [draft, setDraft] = useState<{ name: string; description: string; providerId: string; voiceId: string }>();
  const [error, setError] = useState(''); if (!character) return null;
  const values = draft || { name: character.voiceProfile?.name || '', description: character.voiceProfile?.description || '', providerId: character.voice?.kind === 'provider' ? character.voice.providerId : '', voiceId: character.voice?.kind === 'provider' ? character.voice.voiceId : '' };
  const edit = (key: keyof typeof values, value: string) => setDraft({ ...values, [key]: value });
  const save = async (provider = false) => { setError(''); if (provider && (!values.providerId.trim() || !values.voiceId.trim())) { setError('请填写渠道 ID 和音色 ID'); return; } const result = await useCharacterLibraryStore.getState().updateCharacter(characterId, { voiceProfile: { name: values.name, description: values.description }, ...(provider ? { voice: { kind: 'provider', providerId: values.providerId, voiceId: values.voiceId } } : {}) }); if (result) { setDraft(undefined); await refresh(); } };
  return <section className="character-extra-fields"><UiField label="声音名称"><UiInput value={values.name} onChange={(e) => edit('name', e.target.value)} /></UiField><UiField label="声音说明"><UiTextArea value={values.description} onChange={(e) => edit('description', e.target.value)} /></UiField><UiButton size="sm" onClick={() => void save()}>保存声音资料</UiButton>
    <details open={character.voice?.kind === 'provider'}><summary>渠道音色</summary><div className="mt-3 grid gap-3"><UiField label="渠道 ID"><UiInput value={values.providerId} onChange={(e) => edit('providerId', e.target.value)} /></UiField><UiField label="音色 ID"><UiInput value={values.voiceId} onChange={(e) => edit('voiceId', e.target.value)} /></UiField><UiButton size="sm" onClick={() => void save(true)}>绑定渠道音色</UiButton></div></details>{error && <p role="alert">{error}</p>}<CharacterStoreError />
  </section>;
}
