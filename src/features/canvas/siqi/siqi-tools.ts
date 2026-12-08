import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
import { builtInMaterials } from '@/features/library/materials/builtInMaterials';
import { matchesMaterialScope, type MaterialEntry } from '@/features/library/materials/materials';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { usePromptLibraryStore } from '@/stores/promptLibraryStore';
import { SUB_TAB_TAGS } from './canvas-tool-presentation';

export type ToolScope = 'public' | 'favorites' | 'custom';
export type ToolSummary = {
  id: number | string;
  labelEn: string;
  label: string;
  tag: string;
  cover: string;
  mediaUrl?: string;
  desc?: string;
  prompt: string;
};

export function activeMaterialTools(scope: 'image' | 'video'): MaterialEntry[] {
  const { initialized, entries } = useMaterialLibraryStore.getState();
  const source = initialized || entries.length ? entries : builtInMaterials();
  return source.filter(item => item.enabled && matchesMaterialScope(item, scope)
    && (scope === 'image' ? item.kind === 'style' : item.kind === 'cameraMotion' || item.kind === 'effect'));
}

function toStyleToolSummary(item: MaterialEntry): ToolSummary {
  const matchedTag = SUB_TAB_TAGS.style.find(tag => item.tags.includes(tag.id) || item.tags.includes(tag.label))?.id;
  return {
    id: item.numericId ?? item.legacyKey ?? item.id,
    labelEn: item.legacyKey ?? item.id,
    label: item.name,
    tag: matchedTag ?? item.subCategory ?? '',
    cover: item.previewAsset ?? '',
    mediaUrl: item.previewVideoAsset || undefined,
    desc: item.description || undefined,
    prompt: item.prompt,
  };
}

export function findSiqiStyle(keyOrId?: string | number): ToolSummary | undefined {
  if (keyOrId === undefined || keyOrId === '') return undefined;
  const match = activeMaterialTools('image').find(
    item =>
      item.numericId === keyOrId ||
      (item.numericId !== undefined && String(item.numericId) === String(keyOrId)) ||
      item.legacyKey === keyOrId ||
      item.id === keyOrId,
  );
  return match ? toStyleToolSummary(match) : undefined;
}

export async function resolveSiqiStyle(key: string) {
  const known = findSiqiStyle(key);
  if (known) return known;
  await useMaterialLibraryStore.getState().initialize();
  return findSiqiStyle(key);
}

export interface MaterialToolQuery {
  page: number; pageSize: number; scope: ToolScope;
  type: 'style' | 'effect' | 'motion'; tag?: string; search?: string;
}

export async function listMaterialTools<T extends ToolSummary>(
  input: MaterialToolQuery, signal: AbortSignal, summarize: (item: MaterialEntry) => T,
) {
  signal.throwIfAborted();
  if (!useMaterialLibraryStore.getState().initialized) {
    await useMaterialLibraryStore.getState().initialize();
    signal.throwIfAborted();
  }
  const favorites = Object.values(usePromptLibraryStore.getState().favoritePrompts);
  const search = input.search?.trim().toLocaleLowerCase();
  const kind = input.type === 'motion' ? 'cameraMotion' : input.type;
  const rows: T[] = [];
  for (const entry of activeMaterialTools(kind === 'style' ? 'image' : 'video')) {
    if (entry.kind !== kind || (input.scope === 'custom' && (entry.builtIn || entry.source.type !== 'custom'))) continue;
    const tool = summarize(entry);
    if (input.scope === 'favorites' && !favorites.some(favorite =>
      [entry.id, String(tool.id), tool.labelEn].includes(favorite.id) || favorite.prompt.trim() === tool.prompt.trim())) continue;
    if (input.tag && input.tag !== tool.tag) continue;
    const fields = [tool.label, tool.labelEn, tool.desc ?? ''];
    const searchable = kind === 'style' ? fields : [fields.join(' ')];
    if (!search || searchable.some(value => value.toLocaleLowerCase().includes(search))) rows.push(tool);
  }
  const from = (input.page - 1) * input.pageSize;
  const tools = await Promise.all(rows.slice(from, from + input.pageSize).map(async tool => {
    const cover = await getAssetDisplaySource(tool.cover);
    const mediaUrl = tool.mediaUrl ? await getAssetDisplaySource(tool.mediaUrl) : tool.mediaUrl;
    return cover === tool.cover && mediaUrl === tool.mediaUrl ? tool : { ...tool, cover, mediaUrl };
  }));
  signal.throwIfAborted();
  return { tools, page: input.page, hasMore: from + input.pageSize < rows.length };
}

export function listTools(input: MaterialToolQuery & { type: 'style' }, { signal }: { signal: AbortSignal }) {
  return listMaterialTools(input, signal, toStyleToolSummary);
}
