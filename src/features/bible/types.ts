export type BibleEntryKind = 'world' | 'character' | 'scene' | 'prop' | 'other';

export interface BibleEntry {
  id: string;
  projectId?: string;
  assetKey?: string;
  kind: BibleEntryKind;
  title: string;
  body: string;
  generatedBody?: string;
  imageUrl?: string | null;
  audioUrl?: string | null;
  tags: string[];
  updatedAt: number;
}
