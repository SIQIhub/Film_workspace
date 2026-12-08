import type { BibleEntry, BibleEntryKind } from './types';
import { ensureBibleStore, loadBibleEntries, saveBibleEntries } from './bibleRepository';
import { suggestAssetBindings, type BibleAssetBindingSuggestion } from './asset-binding-advisor';
import { useCanvasStore, type CanvasNode } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { persistAssetMedia } from '@/features/assets/application/assetMediaStorage';

export type { BibleAssetBindingSuggestion };

let bibleWrite = Promise.resolve();
function writeInOrder<T>(write: () => Promise<T>): Promise<T> {
  const result = bibleWrite.then(write);
  bibleWrite = result.then(() => undefined, () => undefined);
  return result;
}

export async function listBibleEntries(kind?: BibleEntryKind, projectId?: string): Promise<BibleEntry[]> {
  await ensureBibleStore();
  return loadBibleEntries().filter(entry => (!kind || entry.kind === kind) && (!projectId || entry.projectId === projectId));
}

export function upsertBibleEntry(input: Omit<BibleEntry, 'id' | 'updatedAt'> & { id?: string }, fromCanvas = false): Promise<BibleEntry> {
  return writeInOrder(() => writeBibleEntry(input, fromCanvas));
}

async function writeBibleEntry(input: Omit<BibleEntry, 'id' | 'updatedAt'> & { id?: string }, fromCanvas: boolean): Promise<BibleEntry> {
  await ensureBibleStore();
  const [imageUrl, audioUrl] = await Promise.all([
    input.imageUrl && persistAssetMedia(input.imageUrl, false, 'image'),
    input.audioUrl && persistAssetMedia(input.audioUrl, false, 'audio'),
  ]);
  const entries = loadBibleEntries();
  const title = input.title.trim();
  const existing = entries.find(entry => input.id ? entry.id === input.id
    : input.projectId && entry.projectId === input.projectId && entry.kind === input.kind
      && (entry.assetKey && input.assetKey ? entry.assetKey === input.assetKey : entry.title === title));
  if (input.projectId && existing && existing.projectId !== input.projectId) throw new Error('设定条目不属于当前项目');
  if (fromCanvas && !existing) throw new Error('已删除的设定不会由画布恢复');
  if (existing?.assetKey && existing.kind !== input.kind) throw new Error('已绑定画布的设定不能变更类型，请新建设定');
  const projectId = input.projectId ?? existing?.projectId;
  const assetKey = input.assetKey ?? existing?.assetKey;
  const id = existing?.id ?? (input.id?.trim() || globalThis.crypto.randomUUID());
  const next: BibleEntry = {
    id,
    ...(projectId ? { projectId } : {}),
    ...(assetKey ? { assetKey } : {}),
    kind: input.kind,
    title: !input.id && input.assetKey && existing?.assetKey === input.assetKey ? existing.title : title,
    body: input.body,
    ...(existing?.generatedBody !== undefined ? { generatedBody: existing.generatedBody } : {}),
    ...(imageUrl !== undefined ? { imageUrl } : existing?.imageUrl !== undefined ? { imageUrl: existing.imageUrl } : {}),
    ...(audioUrl !== undefined ? { audioUrl } : existing?.audioUrl !== undefined ? { audioUrl: existing.audioUrl } : {}),
    tags: [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))],
    updatedAt: Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1),
  };
  const index = entries.findIndex((entry) => entry.id === id);
  const merged = index >= 0
    ? [...entries.slice(0, index), next, ...entries.slice(index + 1)]
    : [...entries, next];
  await saveBibleEntries(merged);
  if (input.id && !fromCanvas) applyBibleEntryToCanvas(next);
  return next;
}

export type GeneratedBibleAsset = Pick<BibleEntry, 'kind' | 'title' | 'body' | 'tags'>;

export function syncGeneratedBibleAssets(
  projectId: string,
  generated: ReadonlyMap<string, GeneratedBibleAsset>,
  assertCurrent: () => void,
): Promise<Map<string, BibleEntry>> {
  return writeInOrder(async () => {
    await ensureBibleStore();
    assertCurrent();
    const entries = loadBibleEntries();
    const own = entries.filter(entry => entry.projectId === projectId);
    const byKey = new Map(own.filter(entry => entry.assetKey).map(entry => [entry.assetKey, entry]));
    const matched = new Map<string, BibleEntry>();
    const changed = new Map<string, BibleEntry>();
    const settled = new Map<string, BibleEntry>();
    const ordered = [...generated].sort(([keyA], [keyB]) => Number(byKey.has(keyB)) - Number(byKey.has(keyA)));
    for (const [key, asset] of ordered) {
      const exact = byKey.get(key);
      const sameTitle = own.filter(entry => entry.kind === asset.kind && entry.title === asset.title);
      if (exact?.kind !== asset.kind && sameTitle.length > 1) throw new Error(`项目中有多个同名设定「${asset.title}」，请确认名称后再整理`);
      const old = exact?.kind === asset.kind ? exact : sameTitle[0];
      const assetKey = old?.assetKey ?? key;
      const resolved = old ? settled.get(old.id) : undefined;
      if (resolved) { matched.set(key, resolved); continue; }
      const canRefresh = !old || old.body === old.generatedBody || old.body === asset.body;
      const body = canRefresh ? asset.body : old.body;
      const generatedBody = canRefresh ? asset.body : old.generatedBody;
      if (old?.assetKey === assetKey && old.body === body && old.generatedBody === generatedBody) {
        matched.set(key, old);
        settled.set(old.id, old);
        continue;
      }
      const next: BibleEntry = {
        ...asset, ...old, id: old?.id ?? crypto.randomUUID(), projectId, assetKey, body, generatedBody,
        updatedAt: Math.max(Date.now(), (old?.updatedAt ?? 0) + 1),
      };
      matched.set(key, next);
      settled.set(next.id, next);
      changed.set(next.id, next);
    }
    if (changed.size) {
      await saveBibleEntries([...entries.filter(entry => !changed.has(entry.id)), ...changed.values()]);
      assertCurrent();
      changed.forEach(entry => applyBibleEntryToCanvas(entry, false, true));
    }
    return matched;
  });
}

let applyingBible = false;

function assetProjection(node: CanvasNode, byId: Map<string, CanvasNode>, kind: BibleEntryKind) {
  const title = String(node.data.displayName || node.data.label || '');
  const slots = node.data.containerSlots as { descriptionNodeId?: string; imageNodeId?: string; voiceNodeId?: string } | undefined;
  const description = byId.get(slots?.descriptionNodeId ?? '');
  const image = byId.get(slots?.imageNodeId ?? '');
  const voice = byId.get(slots?.voiceNodeId ?? '');
  const text = description?.data.content ?? node.data.characterDescriptionMarkdown ?? '';
  const body = kind === 'character'
    ? `${text}\n\n四视图提示词：${image?.data.prompt ?? ''}\n音色设定：${voice?.data.voiceTimbreDescription ?? ''}`
    : String(node.data.prompt ?? '');
  const imageUrl = (kind === 'character' ? image : node)?.data.imageUrl;
  const audioUrl = voice?.data.localAudioUrl || voice?.data.audioUrl;
  return { title, body, description, image, voice,
    imageUrl: typeof imageUrl === 'string' && imageUrl ? imageUrl : null,
    audioUrl: typeof audioUrl === 'string' && audioUrl ? audioUrl : null };
}

function applyBibleEntryToCanvas(entry: BibleEntry, newerOnly = false, keepMedia = false) {
  if (!entry.projectId || useProjectStore.getState().currentProjectId !== entry.projectId) return;
  const { nodes, updateNodeData } = useCanvasStore.getState();
  const linked = nodes.filter(node => node.data.bibleEntryId === entry.id);
  if (!linked.length) return;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const imageData = !keepMedia && entry.imageUrl !== undefined ? { imageUrl: entry.imageUrl, previewImageUrl: entry.imageUrl } : {};
  const audioData = !keepMedia && entry.audioUrl !== undefined ? { audioUrl: entry.audioUrl, localAudioUrl: entry.audioUrl } : {};
  applyingBible = true;
  try {
    for (const node of linked) {
      if (newerOnly && entry.updatedAt <= Number(node.data.bibleEntryUpdatedAt ?? 0)) continue;
      const { description, image, voice } = assetProjection(node, byId, entry.kind);
      const [text, imagePrompt, voiceTimbre] = entry.body.split(/\n\n四视图提示词：|\n音色设定：/);
      updateNodeData(node.id, {
        displayName: entry.title, bibleEntryUpdatedAt: entry.updatedAt,
        ...(entry.kind === 'character' ? { label: entry.title, characterDescriptionMarkdown: text }
          : { prompt: entry.body, ...imageData }),
      });
      if (description) updateNodeData(description.id, { content: text });
      if (image) updateNodeData(image.id, { ...(imagePrompt !== undefined ? { prompt: imagePrompt } : {}),
        ...imageData });
      if (voice) updateNodeData(voice.id, { ...(voiceTimbre !== undefined ? { voiceTimbreDescription: voiceTimbre } : {}),
        ...audioData });
    }
  } finally { applyingBible = false; }
}

export function bindCanvasBibleProject(projectId: string): () => void {
  let active = true;
  void listBibleEntries(undefined, projectId).then(entries => {
    if (active) entries.forEach(entry => applyBibleEntryToCanvas(entry, true));
  }).catch(error => console.warn('读取项目设定失败', error));
  const unsubscribe = useCanvasStore.subscribe((state, previous) => {
    if (applyingBible || state.nodes === previous.nodes || useProjectStore.getState().currentProjectId !== projectId) return;
    const linked = state.nodes.filter(node => typeof node.data.bibleEntryId === 'string');
    if (!linked.length) return;
    const before = new Map(previous.nodes.map(node => [node.id, node]));
    const after = new Map(state.nodes.map(node => [node.id, node]));
    const entries = new Map(loadBibleEntries().filter(entry => entry.projectId === projectId).map(entry => [entry.id, entry]));
    for (const node of linked) {
      const old = before.get(node.id);
      const entry = entries.get(String(node.data.bibleEntryId));
      if (!old || !entry) continue;
      const prior = assetProjection(old, before, entry.kind);
      const next = assetProjection(node, after, entry.kind);
      if (prior.title === next.title && prior.body === next.body && prior.imageUrl === next.imageUrl && prior.audioUrl === next.audioUrl) continue;
      const { imageUrl: _image, audioUrl: _audio, ...metadata } = entry;
      void upsertBibleEntry({ ...metadata, title: next.title, body: next.body,
        ...(prior.imageUrl !== next.imageUrl ? { imageUrl: next.imageUrl } : {}),
        ...(prior.audioUrl !== next.audioUrl ? { audioUrl: next.audioUrl } : {}) }, true)
        .catch(error => console.warn('写入画布绑定设定失败', error));
    }
  });
  return () => { active = false; unsubscribe(); };
}

export function deleteBibleEntry(id: string, projectId?: string): Promise<boolean> {
  return writeInOrder(() => removeBibleEntry(id, projectId));
}

async function removeBibleEntry(id: string, projectId?: string): Promise<boolean> {
  await ensureBibleStore();
  const entries = loadBibleEntries();
  const next = entries.filter(entry => entry.id !== id || Boolean(projectId && entry.projectId !== projectId));
  if (next.length === entries.length) return false;
  await saveBibleEntries(next);
  return true;
}

export async function suggestAssetBindingsForPlot(plotText: string, kind?: BibleEntryKind, projectId?: string): Promise<BibleAssetBindingSuggestion[]> {
  const entries = await listBibleEntries(kind, projectId);
  return suggestAssetBindings(plotText, entries);
}
