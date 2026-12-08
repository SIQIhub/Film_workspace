import type { PromptPreset } from '@/stores/settingsStore';

export type MaterialKind = 'style' | 'effect' | 'cameraMotion' | 'preset';
export type MaterialScope = 'image' | 'video' | 'storyboard' | 'motion' | 'text';
export const MATERIAL_SCOPES: readonly MaterialScope[] = ['image', 'video', 'storyboard', 'motion', 'text'];

export type MaterialSource =
  | { type: 'builtIn' | 'custom' }
  | { type: 'promptPreset' | 'promptFavorite' | 'promptTemplate'; id: string };

export interface MaterialEntry {
  id: string;
  kind: MaterialKind;
  name: string;
  description?: string;
  prompt: string;
  previewAsset?: string;
  previewVideoAsset?: string;
  scopes?: MaterialScope[];
  subCategory?: string;
  legacyKey?: string;
  numericId?: number;
  tags: string[];
  enabled: boolean;
  order: number;
  builtIn: boolean;
  source: MaterialSource;
}

export type MaterialInput = Pick<MaterialEntry, 'kind' | 'name' | 'prompt'> &
  Partial<Pick<MaterialEntry, 'description' | 'previewAsset' | 'previewVideoAsset' | 'scopes' | 'subCategory' | 'legacyKey' | 'numericId' | 'tags' | 'enabled'>>;

export type MaterialPatch = Partial<Omit<MaterialInput, 'kind'>>;

export class MaterialError extends Error {
  constructor(
    public readonly code: 'invalid-entry' | 'not-found' | 'invalid-order' | 'invalid-import',
    message: string,
  ) {
    super(message);
    this.name = 'MaterialError';
  }
}

export function defaultScopesForKind(kind: MaterialKind): MaterialScope[] {
  switch (kind) {
    case 'style':
      return ['image', 'storyboard'];
    case 'effect':
      return ['video'];
    case 'cameraMotion':
      return ['video', 'storyboard'];
    case 'preset':
      return ['text', 'image', 'video'];
  }
}

export function matchesMaterialScope(
  entry: Pick<MaterialEntry, 'kind' | 'scopes'>,
  scope: MaterialScope,
): boolean {
  const scopes = entry.scopes && entry.scopes.length > 0 ? entry.scopes : defaultScopesForKind(entry.kind);
  return scopes.includes(scope);
}

export function normalizeMaterialOrder(entries: MaterialEntry[]): MaterialEntry[] {
  return [...entries]
    .sort((a, b) => a.order - b.order)
    .map((entry, order) => ({ ...entry, order }));
}

export function validateMaterialInput(input: MaterialInput): MaterialInput {
  if (!['style', 'effect', 'cameraMotion', 'preset'].includes(input.kind) || !input.name.trim() || !input.prompt.trim()) {
    throw new MaterialError('invalid-entry', 'Material name and prompt are required');
  }
  const normalizedScopes = input.scopes
    ? [...new Set(input.scopes.filter((scope): scope is MaterialScope => MATERIAL_SCOPES.includes(scope)))]
    : undefined;
  return {
    kind: input.kind,
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
    prompt: input.prompt.trim(),
    previewAsset: input.previewAsset?.trim() || undefined,
    previewVideoAsset: input.previewVideoAsset?.trim() || undefined,
    scopes: normalizedScopes && normalizedScopes.length > 0 ? normalizedScopes : undefined,
    subCategory: input.subCategory?.trim() || undefined,
    legacyKey: input.legacyKey?.trim() || undefined,
    numericId: typeof input.numericId === 'number' && Number.isFinite(input.numericId) ? input.numericId : undefined,
    enabled: input.enabled,
    tags: [...new Set((input.tags ?? []).map(tag => tag.trim()).filter(Boolean))],
  };
}

/** Presets retain their canonical id/content/timestamps in settings, not a second persisted copy. */
export function migratePromptPresets(input: unknown): MaterialEntry[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  return input.flatMap((value: unknown): MaterialEntry[] => {
    if (!value || typeof value !== 'object') return [];
    const raw = value as Partial<PromptPreset>;
    if (typeof raw.id !== 'string' || !raw.id.trim() || seen.has(raw.id) || typeof raw.prompt !== 'string' || !raw.prompt.trim()) return [];
    seen.add(raw.id);
    return [{
      id: `preset:${raw.id}`,
      kind: 'preset',
      name: raw.name?.trim() || 'Untitled preset',
      prompt: raw.prompt.trim(),
      scopes: ['text', 'image', 'video'],
      tags: [],
      enabled: true,
      order: seen.size - 1,
      builtIn: false,
      source: { type: 'promptPreset', id: raw.id },
    }];
  });
}

/** Adding a disabled entry is a no-op; repeated application is idempotent at paragraph boundaries. */
export function applyMaterialToPrompt(prompt: string, entry: MaterialEntry): string {
  const base = prompt.replace(/\r\n/g, '\n').trim();
  const addition = entry.prompt.replace(/\r\n/g, '\n').trim();
  if (!entry.enabled || !addition || base === addition || base.endsWith(`\n\n${addition}`)) return base;
  return base ? `${base}\n\n${addition}` : addition;
}
