import 'fake-indexeddb/auto';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { listSkillsForSurface, loadAgentSkillContext, resolveAgentToolPolicy } from './agentSkills';
import { resetMemorySkillOverlayForTests, skillsFsImportArchive } from '@/commands/skillsFs';
import { readWorkspaceRecord, writeWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';
import { refreshInstalledSkillCatalog } from '@/features/skills/application/skillCatalog';
import { exportSkillZip, installSkillUpload } from '@/features/skills/domain/sqiSkillStore';

const instructions = '# Instructions\n\nKeep {{character}} consistent.\n---\nAsk before paid generation.';
const markdown = `---\nname: "Continuity: 猫"\nskillId: continuity-cat\ndescription: Preserve character identity\ntools: [canvas_command, asset_read]\n---\n\n${instructions}\n`;
afterEach(async () => {
  resetMemorySkillOverlayForTests();
  await refreshInstalledSkillCatalog();
});

describe('surface skill selection and least privilege', () => {
  it('lists installed packages with source tags and keeps old IndexedDB entries out of the runtime', async () => {
    const legacyKey = 'storyboard-copilot:agent-skills:v1';
    const legacy = { version: 1, data: [{ id: 'user-skill-not-installed', name: 'Continuity: 猫', description: 'Preserve character identity',
      source: 'user', surface: 'home', tools: ['canvas_command', 'asset_read'], instructions, createdAt: 1, updatedAt: 1 }] };
    await writeWorkspaceRecord('documents', legacyKey, legacy);
    const { skill } = await installSkillUpload({ file: new File([markdown.replace(/\n/g, '\r\n')], 'continuity-cat.md'), sourceType: 'markdown' });
    await refreshInstalledSkillCatalog();
    expect(listSkillsForSurface('home').filter((skill) => skill.source === 'user').map((skill) => skill.id)).toEqual([skill.skillId]);
    expect(listSkillsForSurface('stage').some((skill) => skill.id === 'imagegen' && skill.source === 'builtin')).toBe(true);
    const normal = await loadAgentSkillContext({ text: skill.skillName, surface: 'stage' });
    expect(normal.selections).toEqual([]);
    const archive = unzipSync(Buffer.from(await exportSkillZip(skill.skillId), 'base64'));
    const entry = strFromU8(archive[`${skill.skillId}/SKILL.md`]).replace(/\r\n/g, '\n');
    expect(skill.skillName).toBe('Continuity: 猫');
    expect(entry).toContain(instructions);
    expect(entry).not.toContain(legacy.data[0].id);
    expect(await readWorkspaceRecord('documents', legacyKey)).toEqual(legacy);
  });

  it('executes more than three manual choices without adding any defaults', async () => {
    const ids = ['mokeaigc-v25', 'imagegen', 'video-gen', 'editing-review'];
    const context = await loadAgentSkillContext({ text: '口播配音', surface: 'canvas', explicitSkillIds: ids });
    expect(context.selections.map(({ skill }) => skill.id)).toEqual(ids);
    expect(context.instructions).toContain('style-matrix.md');
    expect(context.index).not.toContain('audio-gen');
  });

  it('intersects actual installed whitelists and prevents model calls when a manual choice is missing', async () => {
    for (const [id, tools] of [['narrow', '[canvas_command, canvas_command]'], ['empty', '[]'], ['unknown-tool', '[shell]'], ['scalar-tool', 'canvas_command']]) {
      await skillsFsImportArchive({ fileName: `${id}.md`, bytesBase64: Buffer.from(
        `---\nname: ${id}\nskillId: ${id}\ndescription: Restrict operations\ntools: ${tools}\n---\nKeep characters consistent.`,
      ).toString('base64') });
    }
    const text = '用参考图写图片生成提示词并检查供应商配置';
    const narrow = await loadAgentSkillContext({ text, explicitSkillIds: ['narrow'] });
    const policy = resolveAgentToolPolicy({ skillContext: narrow, supportsVision: true, supportsToolSearch: false });
    expect(policy.allowedToolNames).toEqual(['canvas_command']);
    expect(policy.toolKinds).toEqual(['canvas']);
    const empty = await loadAgentSkillContext({ text, explicitSkillIds: ['narrow', 'empty'] });
    expect(empty.allowedToolNames).toEqual([]);
    expect(resolveAgentToolPolicy({ skillContext: empty, supportsVision: true, supportsToolSearch: false }).toolKinds).toEqual([]);
    for (const id of ['unknown-tool', 'scalar-tool']) {
      expect((await loadAgentSkillContext({ text, explicitSkillIds: [id] })).allowedToolNames).toEqual([]);
    }
    await skillsFsImportArchive({ fileName: 'empty-entry.md', bytesBase64: Buffer.from('---\nname: Empty entry\nskillId: empty-entry\n---\n').toString('base64') });
    await expect(loadAgentSkillContext({ text, explicitSkillIds: ['empty-entry'] })).rejects.toThrow('缺少可读的 SKILL.md 内容');
    await expect(loadAgentSkillContext({ text, explicitSkillIds: ['removed'] })).rejects.toThrow('removed');
  });
});
