import { describe, expect, it } from 'vitest';

import { mergeProtectedAtoms, validateProtectedAtoms } from './protectedAtoms';

describe('protectedAtoms', () => {
  it('rejects optimizations that remove protected capsules', () => {
    const source = '主角走进雨夜 {{role:hero-1}} {{media:scene-1}}';
    const bad = '主角走进雨夜';
    expect(validateProtectedAtoms(source, bad).ok).toBe(false);
  });

  it('merges missing protected atoms back into optimized prompt', () => {
    const source = '@[女主] 在 {{visual_style:film-noir}} 街道 <point x="12" y="34" /> <bbox x="0" y="0" w="50" h="50">街灯</bbox>';
    const optimized = '女主在霓虹街道';
    const merged = mergeProtectedAtoms(source, optimized);
    expect(merged).toContain('{{visual_style:film-noir}}');
    expect(merged).toContain('@[女主]');
    expect(merged).toContain('<point x="12" y="34" />');
    expect(merged).toContain('<bbox x="0" y="0" w="50" h="50">街灯</bbox>');
    expect(validateProtectedAtoms(source, merged).ok).toBe(true);
  });
});