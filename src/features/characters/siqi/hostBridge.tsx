import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { Pagination } from 'antd';
import { resolveAsset, listAssets, saveAsset, getAssetDisplaySource, type AssetRecord } from '@/features/assets/application/assetCatalog';
import { readReferenceFile } from '@/features/workbench/application/readReferenceFile';
import { characterLibrary } from '../application/characterLibraryService';
import { useCharacterLibraryStore } from '../store/characterLibraryStore';
import { characterOutfits, normalizeCharacterDefinition } from '../domain/characterDetails';
import type { Character } from '../domain/types';
export { AppModal } from '@/features/canvas/siqi/app-modal';
export const characterQueryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 0 } } });
export type CanvasNodeData = { id: string; title: string; metadata?: { characterAssetId?: string; characterName?: string; characterDefinition?: Record<string, unknown>; characterCoverUrl?: string; selectedOutfitId?: string; characterVoiceName?: string; characterVoiceSampleUrl?: string; characterVoiceSampleResourceId?: string; characterPrompt?: string; storageKey?: string; sharedCharacter?: boolean; officialAssetId?: string } };
export type ProjectAsset = { id: string; title: string };
export type ProjectCharacterDetail = { asset: ProjectAsset; character: { version: number; definition: Record<string, unknown>; representations: { role: string; resourceId: string; metadata?: Record<string, unknown> }[]; visualStatus: string; voiceStatus: string; voice?: { profile: { name: string; sampleResourceId?: string } } } };
export type InsertAssetPayload = { characterId: string };
export function projectCharacterToInsertPayload(asset: ProjectAsset): InsertAssetPayload { return { characterId: asset.id }; }
export function detailFrom(character: Character): ProjectCharacterDetail {
  const outfits = characterOutfits(character);
  return { asset: { id: character.id, title: character.name }, character: {
    version: character.revision || 1,
    definition: { ...character.definition, outfits: outfits.map(({ assetId, ...item }) => ({ ...item, resourceId: assetId })), activeOutfitId: character.defaultOutfitId },
    representations: character.representations?.map(({ assetId, role, outfitId }) => ({ resourceId: assetId, role, metadata: { outfitId } })) || [],
    visualStatus: outfits.length ? 'ready' : 'pending', voiceStatus: character.voice && character.voice.kind !== 'none' ? 'ready' : 'pending',
    ...(character.voice && character.voice.kind !== 'none' ? { voice: { profile: { name: character.voiceProfile?.name || (character.voice.kind === 'provider' ? character.voice.voiceId : '声音样本'), ...(character.voice.kind === 'sample' ? { sampleResourceId: character.voice.sampleAssetId } : {}) } } } : {}),
  } };
}
async function refreshed(character: Character) { await useCharacterLibraryStore.getState().refresh(); return detailFrom(character); }
export async function getCharacter(id: string) { const character = (await characterLibrary.snapshot()).characters.find((x) => x.id === id); if (!character) throw new Error('角色已被删除或不存在'); return detailFrom(character); }
export async function listCharacters({ page, pageSize, query }: { page: number; pageSize: number; query?: string }) { const { characters } = await characterLibrary.snapshot({ search: query }); return { total: characters.length, characters: characters.slice((page - 1) * pageSize, page * pageSize).map(detailFrom) }; }
export async function createCharacter(input: { name: string; imageResourceId?: string; audioResourceId?: string; voiceName?: string }) {
  return refreshed(await characterLibrary.create({ name: input.name, ...(input.imageResourceId ? { images: [{ assetId: input.imageResourceId }] } : {}), ...(input.audioResourceId ? { voice: { kind: 'sample', sampleAssetId: input.audioResourceId }, voiceProfile: { name: input.voiceName } } : {}) }));
}
type DefinitionOutfit = { id: string; name: string; resourceId: string; clothing?: string };
function outfitsFrom(definition: Record<string, unknown>) { return (Array.isArray(definition.outfits) ? definition.outfits as DefinitionOutfit[] : []).map(({ resourceId, ...outfit }) => ({ ...outfit, assetId: resourceId })); }
export async function updateCharacter(id: string, input: { name: string; definition: Record<string, unknown> }) {
  return refreshed(await characterLibrary.update(id, { name: input.name, definition: normalizeCharacterDefinition(input.definition), ...(Array.isArray(input.definition.outfits) ? { outfits: outfitsFrom(input.definition) } : {}) }));
}
export async function replaceCharacterRepresentations(id: string, representations: ProjectCharacterDetail['character']['representations'], definition: Record<string, unknown>) {
  const existing = (await characterLibrary.snapshot()).characters.find((x) => x.id === id);
  const outfits = outfitsFrom(definition); const ids = new Set(outfits.map((x) => x.id));
  const retained = existing?.representations?.filter((x) => !x.role.startsWith('outfit:') && (!x.outfitId || ids.has(x.outfitId))) || [];
  const views = representations.map(({ resourceId, role, metadata }) => ({ assetId: resourceId, role, ...(typeof metadata?.outfitId === 'string' ? { outfitId: metadata.outfitId } : {}) }));
  return refreshed(await characterLibrary.update(id, { definition: normalizeCharacterDefinition(definition), outfits, defaultOutfitId: String(definition.activeOutfitId || outfits[0]?.id || ''), representations: [...retained, ...views] }));
}
export async function bindCharacterVoice(id: string, input: { sampleResourceId: string; voiceName: string }) { const old = (await characterLibrary.snapshot()).characters.find((x) => x.id === id); return refreshed(await characterLibrary.update(id, { voice: { kind: 'sample', sampleAssetId: input.sampleResourceId }, voiceProfile: { ...old?.voiceProfile, name: input.voiceName } })); }
export async function unbindCharacterVoice(id: string) { return refreshed(await characterLibrary.update(id, { voice: { kind: 'none' } })); }
// Host asset ids remain identities; source URL-shaped keys are only a component adapter.
export const resourceStorageKey = (id: string) => `character-resource:${encodeURIComponent(id)}`;
export const resourceFileUrl = resourceStorageKey;
export const resourceIdFromStorageKey = (key?: string) => key?.startsWith('character-resource:') ? decodeURIComponent(key.slice('character-resource:'.length)) : '';
export const characterCoverResourceId = resourceIdFromStorageKey;
export const characterInitial = (name: string) => [...name.trim()][0] || '角';
export const resolveResourceAccessURL = (url: string) => url;
export async function getResourceAccess(key?: string, _variant?: string, _purpose?: string) {
  const id = resourceIdFromStorageKey(key); const asset = id ? await resolveAsset(id) : null;
  if (!asset) throw new Error('角色引用素材已失效');
  return { url: await getAssetDisplaySource(asset.source) };
}
export function useCharacterCoverSrc(key?: string): string {
  const [state, setState] = useState({ key: '', url: '' });
  useEffect(() => { let active = true; if (key) void getResourceAccess(key).then(({ url }) => { if (active) setState({ key, url }); }, () => { if (active) setState({ key, url: '' }); }); return () => { active = false; }; }, [key]);
  return key && state.key === key ? state.url : '';
}
export function CachedResourceImage({ storageKey, src: _src, variant: _variant, ...props }: ImgHTMLAttributes<HTMLImageElement> & { storageKey?: string; variant?: string }) { const src = useCharacterCoverSrc(storageKey); return src ? <img {...props} src={src} /> : <span role="img" aria-label="素材不可用" className={props.className} />; }
export async function uploadResourceFile(file: File, kind: 'image' | 'audio', _options?: { fileName: string }) { const reference = await readReferenceFile(file); if (reference.kind !== kind) throw new Error(kind === 'image' ? '请选择图片文件' : '请选择支持的音频文件'); const asset = await saveAsset({ kind, name: file.name.replace(/\.[^.]+$/, ''), source: reference.source, origin: 'uploaded', metadata: {} }); return { id: asset.id }; }
export type ImageAsset = { id: string; title: string; kind: 'image'; coverUrl: string; data: { storageKey: string } };
export type AudioAsset = { id: string; title: string; kind: 'audio'; coverUrl: string; data: { storageKey: string; durationMs?: number } };
export async function loadAssetLibraryPage(query: { page: number; pageSize: number; kind: 'image' | 'audio'; status?: string; query?: string; signal?: AbortSignal }) {
  query.signal?.throwIfAborted(); const assets = await listAssets({ kind: query.kind, search: query.query }); query.signal?.throwIfAborted();
  return { total: assets.length, assets: assets.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map((asset: AssetRecord): ImageAsset | AudioAsset => ({ id: asset.id, title: asset.name, kind: query.kind, coverUrl: resourceFileUrl(asset.id), data: { storageKey: resourceStorageKey(asset.id), ...(typeof asset.metadata.durationMs === 'number' ? { durationMs: asset.metadata.durationMs } : {}) } })) };
}
export function useDebouncedValue<T>(value: T, delay: number) { const [current, setCurrent] = useState(value); useEffect(() => { const timer = setTimeout(() => setCurrent(value), delay); return () => clearTimeout(timer); }, [value, delay]); return current; }
export function PaginationBar({ current, pageSize, total, pageSizeOptions, onChange }: { current: number; pageSize: number; total: number; pageSizeOptions: number[]; itemLabel?: string; onChange: (page: number, size: number) => void }) { return <Pagination current={current} pageSize={pageSize} total={total} pageSizeOptions={pageSizeOptions} showSizeChanger onChange={onChange} />; }
let currentAudio: HTMLAudioElement | undefined;
export async function playCharacterAudio(audio: HTMLAudioElement) { if (currentAudio && currentAudio !== audio) currentAudio.pause(); currentAudio = audio; await audio.play(); }
