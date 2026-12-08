import { describe, expect, it } from 'vitest';
import { suggestAssetBindings } from './asset-binding-advisor';
import type { BibleEntry } from './types';

const entries: BibleEntry[] = [
  { id: 'c1', kind: 'character', title: '韩立', body: '凡人修仙 protagonist', tags: ['主角'], updatedAt: 1 },
  { id: 's1', kind: 'scene', title: '青牛镇', body: '故事起点村落', tags: [], updatedAt: 1 },
];

describe('asset-binding-advisor', () => {
  it('returns ranked role suggestions with reasons', () => {
    const suggestions = suggestAssetBindings('韩立离开青牛镇踏上旅途', entries);
    expect(suggestions).toEqual([
      expect.objectContaining({ entryId: 'c1', role: 'character' }),
      expect.objectContaining({ entryId: 's1', role: 'environment' }),
    ]);
    expect(suggestions.every((item) => item.reason.includes('匹配'))).toBe(true);
  });

  it('returns empty suggestions for blank plot', () => {
    expect(suggestAssetBindings('   ', entries)).toEqual([]);
  });
});