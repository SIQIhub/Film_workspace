import type { StoryboardAssetRole } from '@/features/canvas/siqi/batch/storyboard-assets';
import type { BibleEntry, BibleEntryKind } from './types';

export interface BibleAssetBindingSuggestion {
  entryId: string;
  role: StoryboardAssetRole;
  reason: string;
}

const KIND_ROLE: Record<BibleEntryKind, StoryboardAssetRole> = {
  world: 'style',
  character: 'character',
  scene: 'environment',
  prop: 'prop',
  other: 'style',
};

function tokenize(value: string): string[] {
  return value.toLocaleLowerCase().split(/[\s,.;:!?，。；：！？、\-_/]+/).filter((token) => token.length >= 2);
}

function scoreEntry(plotText: string, entry: BibleEntry): number {
  const haystack = `${entry.title} ${entry.body} ${entry.tags.join(' ')}`.toLocaleLowerCase();
  const plot = plotText.toLocaleLowerCase();
  let score = 0;
  const title = entry.title.trim().toLocaleLowerCase();
  if (title && plot.includes(title)) score += 6;
  for (const token of tokenize(`${entry.title} ${entry.tags.join(' ')}`)) {
    if (plot.includes(token)) score += 1;
    if (haystack.includes(token) && plot.includes(token)) score += 0.5;
  }
  return score;
}

/** Rank bible entries against row plot text for lightweight asset binding hints. */
export function suggestAssetBindings(plotText: string, entries: readonly BibleEntry[], limit = 6): BibleAssetBindingSuggestion[] {
  const plot = plotText.trim();
  if (!plot || !entries.length) return [];
  return [...entries]
    .map((entry) => ({ entry, score: scoreEntry(plot, entry) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.entry.title.localeCompare(right.entry.title))
    .slice(0, limit)
    .map(({ entry, score }) => ({
      entryId: entry.id,
      role: KIND_ROLE[entry.kind],
      reason: `“${entry.title}” 与剧情文本匹配（${entry.kind}，score ${score.toFixed(1)}）`,
    }));
}