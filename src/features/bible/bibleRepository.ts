import { z } from 'zod';
import { createWorkspaceDocument } from '@/features/workbench/application/workspaceDocument';
import type { BibleEntry, BibleEntryKind } from './types';

const bibleEntrySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1).optional(),
  assetKey: z.string().min(1).optional(),
  kind: z.enum(['world', 'character', 'scene', 'prop', 'other']),
  title: z.string(),
  body: z.string(),
  generatedBody: z.string().optional(),
  imageUrl: z.string().min(1).nullable().optional(),
  audioUrl: z.string().min(1).nullable().optional(),
  tags: z.array(z.string()),
  updatedAt: z.number().finite(),
}).strict();

const bibleDocumentSchema = z.array(bibleEntrySchema);

const bibleDocument = createWorkspaceDocument(
  'storyboard-copilot:bible:v1',
  () => bibleDocumentSchema.parse([]),
  (input) => bibleDocumentSchema.parse(input),
);

export async function ensureBibleStore(): Promise<void> {
  await bibleDocument.initialize?.();
}

export function loadBibleEntries(): BibleEntry[] {
  return bibleDocument.load();
}

export async function saveBibleEntries(entries: BibleEntry[]): Promise<void> {
  bibleDocument.save(entries);
  await bibleDocument.flush?.();
}

export function normalizeBibleKind(value: unknown): BibleEntryKind {
  return bibleEntrySchema.shape.kind.safeParse(value).success
    ? bibleEntrySchema.shape.kind.parse(value)
    : 'other';
}
