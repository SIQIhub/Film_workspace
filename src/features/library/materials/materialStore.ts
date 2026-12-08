import { create } from 'zustand';
import { z } from 'zod';
import { createWorkspaceDocument } from '@/features/workbench/application/workspaceDocument';
import type { LocalDocument, LocalStorageStatus } from '@/features/workbench/application/workbenchPersistence';
import { builtInMaterials } from './builtInMaterials';
import {
  MaterialError,
  normalizeMaterialOrder,
  validateMaterialInput,
  type MaterialEntry,
  type MaterialInput,
  type MaterialPatch,
} from './materials';
import { materialPromptPort, type MaterialPromptPort } from './materialPromptPort';

const scopeSchema = z.enum(['image', 'video', 'storyboard', 'motion', 'text']);

const entrySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['style', 'effect', 'cameraMotion', 'preset']),
  name: z.string().trim().min(1),
  description: z.string().optional(),
  prompt: z.string().trim().min(1),
  previewAsset: z.string().optional(),
  previewVideoAsset: z.string().optional(),
  scopes: z.array(scopeSchema).optional(),
  subCategory: z.string().optional(),
  legacyKey: z.string().optional(),
  numericId: z.number().finite().optional(),
  tags: z.array(z.string()),
  enabled: z.boolean(),
  order: z.number().finite(),
  builtIn: z.boolean(),
  source: z.union([
    z.object({ type: z.enum(['builtIn', 'custom']) }),
    z.object({ type: z.enum(['promptPreset', 'promptFavorite', 'promptTemplate']), id: z.string().min(1) }),
  ]),
});

const metadataSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  order: z.number().finite().optional(),
  tags: z.array(z.string()).optional(),
  previewAsset: z.string().optional(),
  previewVideoAsset: z.string().optional(),
  scopes: z.array(scopeSchema).optional(),
});

const dataSchema = z.object({
  ownEntries: z.array(entrySchema),
  metadata: z.record(z.string(), metadataSchema),
  removedBuiltInIds: z.array(z.string()).optional(),
});

export type MaterialLibraryData = z.infer<typeof dataSchema>;
type MaterialMetadataRecord = z.infer<typeof metadataSchema>;

const initialData = (): MaterialLibraryData => ({
  ownEntries: builtInMaterials(),
  metadata: {},
  removedBuiltInIds: [],
});

function isBuiltInCandidate(entry: Pick<MaterialEntry, 'id' | 'builtIn' | 'source'>): boolean {
  return entry.builtIn || entry.source.type === 'builtIn' || entry.id.startsWith('builtin:');
}

export function normalizeMaterialLibraryData(value: unknown): MaterialLibraryData {
  const parsed = dataSchema.parse(value);
  const canonicalSeeds = builtInMaterials();
  const canonicalById = new Map(canonicalSeeds.map(seed => [seed.id, seed]));
  const removedSet = new Set((parsed.removedBuiltInIds ?? []).filter(id => canonicalById.has(id)));
  const seen = new Set<string>();
  let survivingBuiltInCount = 0;

  const filteredOwnEntries: MaterialEntry[] = [];
  for (const entry of parsed.ownEntries) {
    if (seen.has(entry.id) || !['custom', 'builtIn'].includes(entry.source.type)) continue;
    if (entry.kind === 'preset' && entry.source.type !== 'builtIn') continue;

    if (isBuiltInCandidate(entry)) {
      const seed = canonicalById.get(entry.id);
      if (!seed || removedSet.has(entry.id)) continue;
      seen.add(entry.id);
      survivingBuiltInCount += 1;
      filteredOwnEntries.push({
        ...entry,
        builtIn: true,
        source: { type: 'builtIn' },
        numericId: seed.numericId,
        legacyKey: seed.legacyKey,
        subCategory: entry.subCategory ?? seed.subCategory,
        scopes: entry.scopes && entry.scopes.length > 0 ? entry.scopes : seed.scopes,
      });
      continue;
    }

    seen.add(entry.id);
    filteredOwnEntries.push(entry);
  }

  const cleanedMetadata: Record<string, MaterialMetadataRecord> = {};
  for (const [key, meta] of Object.entries(parsed.metadata)) {
    if (key.startsWith('builtin:') && !canonicalById.has(key)) continue;
    cleanedMetadata[key] = meta;
  }

  const missingSeeds = canonicalSeeds.filter(seed => !seen.has(seed.id) && !removedSet.has(seed.id));
  const mergedOwnEntries = survivingBuiltInCount === 0 && missingSeeds.length > 0
    ? [
        ...missingSeeds.map((seed, idx) => ({ ...seed, order: idx })),
        ...filteredOwnEntries.map((entry, idx) => ({ ...entry, order: missingSeeds.length + idx })),
      ]
    : [
        ...filteredOwnEntries,
        ...missingSeeds.map((seed, idx) => ({ ...seed, order: filteredOwnEntries.length + idx })),
      ];

  return {
    ownEntries: normalizeMaterialOrder(mergedOwnEntries),
    metadata: cleanedMetadata,
    removedBuiltInIds: [...removedSet],
  };
}

function mergeMetadataEntry(
  prev: MaterialMetadataRecord | undefined,
  patch: Partial<Record<keyof MaterialMetadataRecord, MaterialMetadataRecord[keyof MaterialMetadataRecord] | undefined>>,
): MaterialMetadataRecord {
  const next: Record<string, unknown> = { ...(prev ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as MaterialMetadataRecord;
}

export interface MaterialLibraryState extends MaterialLibraryData {
  entries: MaterialEntry[];
  revision: number;
  initialized: boolean;
  storageStatus: LocalStorageStatus;
  initialize(): Promise<void>;
  create(input: MaterialInput): MaterialEntry;
  update(id: string, patch: MaterialPatch): void;
  remove(id: string): void;
  setEnabled(id: string, enabled: boolean): void;
  reorder(ids: string[]): void;
  resetBuiltIn(id?: string): void;
  exportJSON(): string;
  importJSON(json: string): void;
  dispose(): void;
}

/** Projected presets/favorites/function templates never persist duplicate prompt bodies. */
export function createMaterialLibraryStore(
  document: LocalDocument<MaterialLibraryData>,
  prompts: MaterialPromptPort = materialPromptPort,
) {
  let stop = () => {};
  const store = create<MaterialLibraryState>((set, get) => {
    const project = (data: MaterialLibraryData) => normalizeMaterialOrder([
      ...data.ownEntries,
      ...prompts.entries().map((entry, index) => ({ ...entry, order: data.ownEntries.length + index })),
    ].map(entry => ({ ...entry, ...data.metadata[entry.id] })));

    const persist = () => {
      const { ownEntries, metadata, removedBuiltInIds } = get();
      if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
      const payload: MaterialLibraryData = { ownEntries, metadata, removedBuiltInIds: removedBuiltInIds ?? [] };
      document.save(payload);
      set(state => ({
        entries: project(payload),
        storageStatus: document.status(),
        revision: state.revision + 1,
      }));
      const flush = document.flush?.();
      if (flush) {
        void flush.then(
          () => set({ storageStatus: document.status() }),
          () => set({ storageStatus: document.status() }),
        );
      }
    };

    const find = (id: string) => {
      if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
      const entry = get().entries.find(item => item.id === id);
      if (!entry) throw new MaterialError('not-found', `Unknown material ${id}`);
      return entry;
    };

    const patchMetadata = (
      id: string,
      patch: Partial<Record<keyof MaterialMetadataRecord, MaterialMetadataRecord[keyof MaterialMetadataRecord] | undefined>>,
    ) => set(state => ({
      metadata: {
        ...state.metadata,
        [id]: mergeMetadataEntry(state.metadata[id], patch),
      },
    }));

    return {
      ...initialData(),
      entries: project(initialData()),
      revision: 0,
      initialized: false,
      storageStatus: document.status(),
      async initialize() {
        if (get().initialized) return;
        await document.initialize?.();
        const data = document.load();
        set(state => ({
          ...data,
          entries: project(data),
          initialized: true,
          storageStatus: document.status(),
          revision: state.revision + 1,
        }));
      },
      create(input) {
        if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
        const normalized = validateMaterialInput(input);
        const id = crypto.randomUUID();
        const isUserPreset = input.kind === 'preset';
        const entry: MaterialEntry = {
          ...normalized,
          id: isUserPreset ? `preset:${id}` : `material:${id}`,
          tags: normalized.tags ?? [],
          enabled: normalized.enabled ?? true,
          order: get().entries.length,
          builtIn: false,
          source: isUserPreset ? { type: 'promptPreset', id } : { type: 'custom' },
        };
        const metadata = { ...get().metadata };
        get().entries.forEach(item => {
          metadata[item.id] = mergeMetadataEntry(metadata[item.id], { order: item.order });
        });
        if (entry.source.type === 'custom') {
          set(state => ({ ownEntries: [...state.ownEntries, entry] }));
        } else {
          prompts.upsert(entry);
        }
        metadata[entry.id] = mergeMetadataEntry(metadata[entry.id], {
          order: entry.order,
          enabled: entry.enabled,
          tags: entry.tags,
          description: entry.description,
          previewAsset: entry.previewAsset,
          previewVideoAsset: entry.previewVideoAsset,
          scopes: entry.scopes,
        });
        set({ metadata });
        persist();
        return find(entry.id);
      },
      update(id, patch) {
        const entry = find(id);
        const normalized = validateMaterialInput({ ...entry, ...patch });
        const next: MaterialEntry = {
          ...entry,
          ...normalized,
          description: normalized.description,
          previewAsset: normalized.previewAsset,
          previewVideoAsset: normalized.previewVideoAsset,
          scopes: normalized.scopes,
          tags: normalized.tags ?? [],
          enabled: normalized.enabled ?? entry.enabled,
        };
        if (entry.source.type === 'custom' || entry.source.type === 'builtIn') {
          set(state => ({ ownEntries: state.ownEntries.map(item => (item.id === id ? next : item)) }));
        } else {
          prompts.upsert(next);
        }
        patchMetadata(id, {
          enabled: next.enabled,
          tags: next.tags,
          description: next.description,
          previewAsset: next.previewAsset,
          previewVideoAsset: next.previewVideoAsset,
          scopes: next.scopes,
          order: next.order,
          ...(entry.source.type === 'promptTemplate' ? { name: next.name } : {}),
        });
        persist();
      },
      remove(id) {
        const entry = find(id);
        if (entry.source.type === 'custom' || entry.source.type === 'builtIn') {
          set(state => ({
            ownEntries: state.ownEntries.filter(item => item.id !== id),
            removedBuiltInIds: entry.builtIn
              ? [...new Set([...(state.removedBuiltInIds ?? []), id])]
              : state.removedBuiltInIds,
          }));
        } else if (entry.source.type === 'promptTemplate') {
          patchMetadata(id, { enabled: false });
        } else {
          prompts.remove(entry);
        }
        persist();
      },
      setEnabled(id, enabled) {
        get().update(id, { enabled });
      },
      reorder(ids) {
        if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
        const entries = get().entries;
        if (
          ids.length !== entries.length ||
          new Set(ids).size !== entries.length ||
          ids.some(id => !entries.some(entry => entry.id === id))
        ) {
          throw new MaterialError('invalid-order', 'Order must contain every material exactly once');
        }
        const metadata = { ...get().metadata };
        ids.forEach((id, order) => {
          metadata[id] = mergeMetadataEntry(metadata[id], { order });
        });
        set({ metadata });
        persist();
      },
      resetBuiltIn(id) {
        if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
        const seeds = builtInMaterials();
        const targets = id
          ? [seeds.find(entry => entry.id === id) ?? find(id)]
          : [...seeds, ...get().entries.filter(entry => entry.source.type === 'promptTemplate')];
        for (const entry of targets) {
          if (!entry.builtIn) continue;
          if (entry.source.type === 'promptTemplate') {
            prompts.reset(entry);
          } else {
            const seed = seeds.find(item => item.id === entry.id);
            if (seed) {
              set(state => ({
                ownEntries: [...state.ownEntries.filter(item => item.id !== seed.id), seed],
                removedBuiltInIds: (state.removedBuiltInIds ?? []).filter(removedId => removedId !== seed.id),
              }));
            }
          }
          set(state => {
            const metadata = { ...state.metadata };
            delete metadata[entry.id];
            return { metadata };
          });
        }
        persist();
      },
      exportJSON: () => JSON.stringify({ version: 1, entries: get().entries }, null, 2),
      importJSON(json) {
        if (!get().initialized) throw new MaterialError('invalid-entry', 'Initialize the material library before editing');
        let entries: MaterialEntry[];
        try {
          entries = z.object({ version: z.literal(1), entries: z.array(entrySchema) }).parse(JSON.parse(json)).entries;
        } catch {
          throw new MaterialError('invalid-import', 'Invalid material library JSON');
        }
        if (new Set(entries.map(entry => entry.id)).size !== entries.length) {
          throw new MaterialError('invalid-import', 'Duplicate material ids');
        }
        // Foreign canonical-source ids are imported as local presets, never as dangling favorites/templates.
        for (const entry of entries) {
          const currentEntries = project({
            ownEntries: get().ownEntries,
            metadata: get().metadata,
            removedBuiltInIds: get().removedBuiltInIds,
          });
          const existing = currentEntries.find(item => item.id === entry.id);
          let importedId = entry.id;
          if (existing) {
            get().update(existing.id, entry);
            patchMetadata(importedId, { order: entry.order });
            continue;
          }
          if (entry.kind === 'preset' && entry.source.type === 'promptPreset') {
            prompts.upsert(entry);
          } else if (entry.kind === 'preset') {
            importedId = get().create(entry).id;
          } else {
            set(state => ({
              ownEntries: [...state.ownEntries, { ...entry, builtIn: false, source: { type: 'custom' } }],
            }));
          }
          patchMetadata(importedId, {
            order: entry.order,
            enabled: entry.enabled,
            tags: entry.tags,
            description: entry.description,
            previewAsset: entry.previewAsset,
            previewVideoAsset: entry.previewVideoAsset,
            scopes: entry.scopes,
          });
        }
        persist();
      },
      dispose: () => stop(),
    };
  });

  stop = prompts.subscribe(() => {
    const state = store.getState();
    const entries = normalizeMaterialOrder([
      ...state.ownEntries,
      ...prompts.entries().map((entry, index) => ({ ...entry, order: state.ownEntries.length + index })),
    ].map(entry => ({ ...entry, ...state.metadata[entry.id] })));
    store.setState(prev => ({ entries, revision: prev.revision + 1 }));
  });

  return store;
}

const document = createWorkspaceDocument<MaterialLibraryData>(
  'storyboard-copilot:materials:v1',
  initialData,
  normalizeMaterialLibraryData,
);

export const useMaterialLibraryStore = createMaterialLibraryStore(document);
export const selectEnabledMaterials = (state: MaterialLibraryState) => state.entries.filter(entry => entry.enabled);
