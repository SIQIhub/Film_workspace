import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { useChannelStore, type ChannelRecord } from '@/features/channels/store/channelStore';
import { listBibleEntries, upsertBibleEntry } from './bibleStore';
import type { BibleEntry } from './types';

export type AigcFilmUnitKind = 'character' | 'scene' | 'prop';

const VOICE_PARAM_KEYS = new Set(['voice', 'voice_id', 'voiceId', 'voice_key', 'voiceKey', 'speaker']);

export interface DeclaredChannelVoice {
  readonly id: string;
  readonly label: string;
  readonly providerId: string;
  readonly providerLabel: string;
  readonly modelId: string;
  readonly paramKey: string;
}

export function declaredVoiceSelectionId(voice: DeclaredChannelVoice): string {
  return [voice.providerId, voice.modelId, voice.paramKey, voice.id].join('\u001f');
}

/** Voices the configured audio channels actually declare. No built-in stand-ins. */
export function listDeclaredChannelVoices(channels: readonly ChannelRecord[]): DeclaredChannelVoice[] {
  const voices: DeclaredChannelVoice[] = [];
  const seen = new Set<string>();
  for (const channel of channels) {
    const profile = channel.profile;
    for (const model of profile.models) {
      const supportsAudio = model.operations.includes('audio.generate')
        || (model.modes ?? []).some((mode) => mode.operation === 'audio.generate' && mode.enabled !== false);
      if (!supportsAudio) continue;
      const params = [
        ...model.params,
        ...(model.modes ?? []).flatMap((mode) => mode.params ?? []),
      ];
      for (const param of params) {
        if (!VOICE_PARAM_KEYS.has(param.key) || param.type !== 'enum' || !param.options?.length) continue;
        for (const option of param.options) {
          if (typeof option.value !== 'string' && typeof option.value !== 'number') continue;
          const id = String(option.value).trim();
          if (!id) continue;
          const voice: DeclaredChannelVoice = {
            id,
            label: `${option.label || id} · ${profile.name}`,
            providerId: profile.id,
            providerLabel: profile.name,
            modelId: model.id,
            paramKey: param.key,
          };
          const selectionId = declaredVoiceSelectionId(voice);
          if (seen.has(selectionId)) continue;
          seen.add(selectionId);
          voices.push(voice);
        }
      }
    }
  }
  return voices;
}

function resolveDeclaredVoice(
  selectionId: string | undefined,
  voices: readonly DeclaredChannelVoice[],
): DeclaredChannelVoice | undefined {
  if (!selectionId) return voices[0];
  return voices.find((voice) => declaredVoiceSelectionId(voice) === selectionId)
    ?? voices.find((voice) => voice.id === selectionId)
    ?? voices[0];
}

export interface AigcFilmAssetUnit {
  readonly id: string;
  readonly bibleEntryId: string;
  readonly kind: AigcFilmUnitKind;
  readonly label: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly imageUrl: string;
  readonly isCustomImage: boolean;
  readonly voicePresetId?: string;
  readonly voiceLabel?: string;
  readonly voiceSampleLine?: string;
  readonly audioDataUrl?: string;
}

export interface AigcUnitMediaOverride {
  readonly imageUrl?: string;
  readonly voicePresetId?: string;
  readonly voiceSampleLine?: string;
}

const memoryMap = new Map<string, string>();
const fallbackStorage: StateStorage = {
  getItem: (key) => memoryMap.get(key) ?? null,
  setItem: (key, val) => { memoryMap.set(key, val); },
  removeItem: (key) => { memoryMap.delete(key); },
};

function resolveStorage(): StateStorage {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : fallbackStorage;
  } catch {
    return fallbackStorage;
  }
}

interface AigcFilmAssetsStoreState {
  overrides: Record<string, AigcUnitMediaOverride>;
  setUnitOverride: (bibleEntryId: string, patch: Partial<AigcUnitMediaOverride>) => void;
}

export const useAigcFilmAssetsStore = create<AigcFilmAssetsStoreState>()(
  persist(
    (set) => ({
      overrides: {},
      setUnitOverride: (bibleEntryId, patch) =>
        set((state) => ({
          overrides: {
            ...state.overrides,
            [bibleEntryId]: {
              ...(state.overrides[bibleEntryId] ?? {}),
              ...patch,
            },
          },
        })),
    }),
    {
      name: 'storyboard-copilot:aigc-film-assets:v1',
      storage: createJSONStorage(resolveStorage),
    },
  ),
);

export function buildAigcFilmAssetUnits(
  entries: readonly BibleEntry[],
  overrides: Readonly<Record<string, AigcUnitMediaOverride>>,
  voices: readonly DeclaredChannelVoice[] = listDeclaredChannelVoices(useChannelStore.getState().channels),
): AigcFilmAssetUnit[] {
  return entries
    .filter((entry): entry is BibleEntry & { kind: AigcFilmUnitKind } =>
      entry.kind === 'character' || entry.kind === 'scene' || entry.kind === 'prop',
    )
    .map((entry) => {
      const ov = overrides[entry.id];
      const imageUrl = entry.imageUrl === undefined ? ov?.imageUrl?.trim() ?? '' : entry.imageUrl ?? '';
      const voice = entry.kind === 'character'
        ? resolveDeclaredVoice(ov?.voicePresetId, voices)
        : undefined;

      if (entry.kind === 'character') {
        return {
          id: `unit:${entry.id}`,
          bibleEntryId: entry.id,
          kind: 'character',
          label: entry.title,
          description: entry.body || '核心角色身份、服饰纹理与造型一致性基准。',
          tags: entry.tags,
          imageUrl,
          isCustomImage: Boolean(imageUrl),
          voicePresetId: voice ? declaredVoiceSelectionId(voice) : undefined,
          voiceLabel: voice?.label,
          audioDataUrl: entry.audioUrl ?? undefined,
          voiceSampleLine:
            ov?.voiceSampleLine?.trim() || `我是${entry.title}，按既定分镜机位准备就绪。`,
        };
      }

      return {
        id: `unit:${entry.id}`,
        bibleEntryId: entry.id,
        kind: entry.kind,
        label: entry.title,
        description:
          entry.body ||
          (entry.kind === 'scene'
            ? '无人空镜空间结构、主光方向与色温基准。'
            : '独立道具几何细节、材质高光与比例锚点。'),
        tags: entry.tags,
        imageUrl,
        isCustomImage: Boolean(imageUrl),
      };
    });
}

export async function seedStarterAigcFilmAssets(): Promise<void> {
  await upsertBibleEntry({
    kind: 'character',
    title: '林澈',
    body: '冷峻青年机械师，深灰风衣配黄铜护目镜，左腕机械义肢带青色呼吸灯。',
    tags: ['主角', '赛博蒸汽', '固定造型'],
  });
  await upsertBibleEntry({
    kind: 'scene',
    title: '雾港钟楼街巷（无人空镜）',
    body: '雨夜青石板长街，远处巨型齿轮钟楼透出冷青雾气，两侧暖黄煤气路灯形成冷暖对冲光效。',
    tags: ['核心场景', '无人空镜', '雨夜冷暖光'],
  });
  await upsertBibleEntry({
    kind: 'prop',
    title: '裂纹青铜怀表',
    body: '表面带三道放射状裂纹的复古黄铜怀表，内部显露发光蓝宝石擒纵轮，掌心尺寸。',
    tags: ['核心道具', '独立特写', '时间信物'],
  });
}

function buildBibleAssetNodes(unit: AigcFilmAssetUnit, position: { x: number; y: number }, entry: BibleEntry) {
  const binding = { bibleEntryId: entry.id, bibleEntryUpdatedAt: entry.updatedAt };
  const source = unit.imageUrl || null;
  if (unit.kind !== 'character') return [canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, position, {
    ...binding, displayName: unit.label,
    imageUrl: source, previewImageUrl: source, prompt: unit.description,
    requestAspectRatio: unit.kind === 'scene' ? '16:9' : '1:1', assetType: unit.kind, tags: [...unit.tags],
  })];
  const [description, imagePrompt, voiceTimbre] = unit.description.split(/\n\n四视图提示词：|\n音色设定：/);
  const voice = resolveDeclaredVoice(unit.voicePresetId, listDeclaredChannelVoices(useChannelStore.getState().channels));
  const desc = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.textAnnotation, { x: 12, y: 36 }, {
    displayName: unit.label + ' · 角色设定', content: description, containerSlot: 'description',
  });
  const image = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, { x: 12, y: 140 }, {
    displayName: unit.label + ' · 形象', prompt: imagePrompt ?? unit.label + '，' + description,
    imageUrl: source, previewImageUrl: source, requestAspectRatio: '16:9', assetType: 'character', containerSlot: 'image',
  });
  const audio = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiAudio, { x: 12, y: 280 }, {
    displayName: unit.label + ' · 音色', prompt: unit.voiceSampleLine ?? '', voiceTimbreDescription: voiceTimbre ?? unit.voiceLabel,
    subType: 'tts', audioComposerMode: 'tts', containerSlot: 'voice',
    audioUrl: unit.audioDataUrl ?? null, localAudioUrl: unit.audioDataUrl ?? null,
    ...(voice ? { voiceId: voice.id, ttsVoice: voice.id } : {}),
  });
  const group = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.group, position, {
    ...binding, label: unit.label, displayName: unit.label, characterDescriptionMarkdown: description, containerKind: 'character-group',
    containerSlots: { descriptionNodeId: desc.id, imageNodeId: image.id, voiceNodeId: audio.id },
  });
  group.width = 459; group.height = 420; group.style = { ...group.style, width: 459, height: 420 };
  return [group, ...[desc, image, audio].map(node => ({ ...node, parentId: group.id, extent: 'parent' as const }))];
}

export async function applyBibleAssetsToProject(entryIds: string[], projectId: string): Promise<string[]> {
  const entries = await listBibleEntries();
  const sources = [...new Set(entryIds)].map(id => entries.find(entry => entry.id === id));
  if (!sources.length || sources.some(entry => !entry || !['character', 'scene', 'prop'].includes(entry.kind))) throw new Error('需要选择有效的角色、场景或道具设定');
  const { insertLibraryGraph } = await import('@/features/library/application/projectLibraryActions');
  return insertLibraryGraph(projectId, undefined, async () => {
    const existing = await listBibleEntries(undefined, projectId);
    const overrides = useAigcFilmAssetsStore.getState().overrides;
    const assets = await Promise.all((sources as BibleEntry[]).map(async source => {
      const assetKey = 'reuse:' + source.id;
      const entry = source.projectId === projectId ? source : existing.find(item => item.assetKey === assetKey)
        ?? await upsertBibleEntry({ ...source, id: crypto.randomUUID(), projectId, assetKey, imageUrl: source.imageUrl === undefined ? overrides[source.id]?.imageUrl : source.imageUrl });
      return { entry, unit: buildAigcFilmAssetUnits([entry], { [entry.id]: overrides[source.id] })[0] };
    }));
    return (_existing, position) => ({
      nodes: assets.flatMap(({ entry, unit }, index) => buildBibleAssetNodes(unit, { x: position.x, y: position.y + index * 450 }, entry)),
      edges: [],
    });
  });
}
