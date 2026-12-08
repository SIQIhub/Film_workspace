import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { skillsFsReadInstructions } from '@/commands/skillsFs';
import { createSkill, getSkill, resetSqiSkillStoreForTests, saveSkillFiles } from '../domain/sqiSkillStore';
import { listSkillCatalog, refreshInstalledSkillCatalog } from './skillCatalog';

describe('skillCatalog', () => {
  beforeEach(resetSqiSkillStoreForTests);

  it('uses the twelve shipped packages, without old synthetic entries', () => {
    const ids = [
      'aigc-film-assets', 'aigc-text-to-singlefilm-v3', 'audio-gen', 'editing-review',
      'grid-image-generation', 'imagegen', 'mg-sdk', 'mokeaigc-v25', 'skill-creator',
      'spoken-video-cut-packaging', 'video-cut-craft', 'video-gen',
    ];
    expect(listSkillCatalog().map((skill) => skill.id).sort()).toEqual(ids);
  });

  it('keeps an installed package out of automatic system defaults even when tagged for script', async () => {
    const { skill } = await createSkill({
      skillName: 'Manual storyboard trim',
      description: 'User-installed trim step',
      instruction: '---\nname: Manual storyboard trim\nskillId: manual-trim\nfaces: [script]\n---\n\nUse only on request.',
      tag: 'drama',
      isPrivate: true,
      markdownUrl: '',
      showcaseMedia: [],
      extraInfo: '',
    });
    const catalog = await refreshInstalledSkillCatalog();

    expect(skill.agentMode).toBe('manual');
    expect(catalog.find(({ id }) => id === skill.skillId)).toMatchObject({ source: 'user', surfaces: ['all'] });
    await expect(skillsFsReadInstructions(skill.skillId, true)).rejects.toThrow(skill.skillId);
  });

  it('keeps local edits selectable while preserving original system instructions', async () => {
    const id = 'aigc-film-assets';
    const { skill } = await getSkill(id);
    await saveSkillFiles(id, {
      baseVersionId: skill.versionId,
      operations: [
        { op: 'write', path: 'SKILL.md', content: "---\nname: My edited skill\nfaces: [clip]\n---\n\n[例句](./验收例句.md) [外链](https://example.org/file.md) [上层](../outside.md)" },
        { op: 'write', path: '验收例句.md', content: 'Local example 1203.' },
      ],
    });

    expect(listSkillCatalog().find((entry) => entry.id === id)).toMatchObject({ name: 'My edited skill', source: 'user' });
    await expect(skillsFsReadInstructions(id)).resolves.toContain('### 参考规范 (验收例句.md)\nLocal example 1203.');
    await expect(skillsFsReadInstructions(id, true)).resolves.not.toContain('Local example 1203.');
  });
});
