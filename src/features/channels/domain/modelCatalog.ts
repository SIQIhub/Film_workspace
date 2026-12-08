import { z } from 'zod';

export const connectionMetadataSchema = z.strictObject({
  vendor: z.string().min(1), service: z.string().optional(), region: z.string().optional(), plan: z.string().optional(),
  local: z.boolean().optional(), runtime: z.enum(['openai', 'ollama', 'lmstudio', 'vllm']).optional(),
});
export type ConnectionMetadata = z.infer<typeof connectionMetadataSchema>;
export const catalogEntrySchema = z.strictObject({
  id: z.string().min(1), label: z.string().optional(), modalities: z.array(z.string()),
  lifecycle: z.enum(['active', 'deprecated', 'retired', 'unknown', 'alias']), retirementDate: z.string().optional(),
  access: z.enum(['listed', 'unknown', 'denied']), support: z.enum(['supported', 'unsupported', 'unconfigured']),
  sources: z.array(z.string()), aliasOf: z.string().optional(), loaded: z.boolean().optional(),
});
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export const modelCatalogSchema = z.strictObject({
  entries: z.array(catalogEntrySchema), readAt: z.string(), complete: z.boolean(),
  scope: z.string(), sources: z.array(z.string()), warnings: z.array(z.string()),
});
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
export function catalogScope(baseUrl: string, connection?: ConnectionMetadata): string {
  return JSON.stringify([baseUrl.replace(/\/+$/, ''), connection ?? null]);
}
export function selectableCatalogEntry(entry: CatalogEntry): boolean {
  return entry.lifecycle !== 'retired' && entry.access !== 'denied' && entry.support !== 'unsupported';
}

export function isCatalogModelSelectable(profile: { catalog?: ModelCatalog; baseUrl: string; connection?: ConnectionMetadata }, id: string): boolean {
  if (profile.catalog?.scope !== catalogScope(profile.baseUrl, profile.connection)) return true;
  const entry = profile.catalog?.entries.find(item => item.id === id);
  return !entry || selectableCatalogEntry(entry);
}
