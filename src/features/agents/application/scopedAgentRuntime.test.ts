import { managedModelFixture, managedScopeFixture } from './__fixtures__/managedScope';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@tauri-apps/api/core';
import { skillsFsDelete, skillsFsImportArchive, skillsFsReadFile } from '@/commands/skillsFs';
import { runCanvasAgentTurn } from '@/features/canvas/agent/application/canvasAgentController';
import { useProjectStore } from '@/stores/projectStore';

const model = managedModelFixture({
  id: 'custom:p:m', providerId: 'p', providerLabel: 'P',
  modelId: 'm', modelLabel: 'M', supportsMultimodal: true,
});
let engine: ReturnType<typeof managedScopeFixture>;
beforeEach(() => { engine = managedScopeFixture(); useProjectStore.setState({ currentProjectId: 'p', isHydrated: true }); });
afterEach(() => vi.restoreAllMocks());

describe('managed OpenCode tool exposure', () => {
  it.each([
    ['home', 'hello'], ['stage', 'hello'], ['canvas', 'hello'], ['canvas', '帮我创建图片节点并查询知识库笔记'],
  ] as const)('registers tools for %s in the turn “%s”', async (scope, message) => {
    engine.send.mockResolvedValueOnce('ready');
    const result = await runCanvasAgentTurn({ projectId: scope === 'home' ? 'home' : 'p', scope, model, message });
    expect(result).toMatchObject({ status: 'completed', finalText: 'ready' });
    const tools = engine.start.mock.calls[0][0].tools ?? [];
    const names = tools.map(tool => tool.name);
    if (scope !== 'canvas' || message !== 'hello') expect(names).toEqual(expect.arrayContaining(['kb_search', 'kb_read']));
    if (scope !== 'canvas') expect(names).toEqual(expect.arrayContaining(['kb_write', 'kb_organize']));
    if (scope === 'home') {
      expect(names).toEqual(expect.arrayContaining(['project_list', 'canvas_open_plan', 'channel_preview', 'channel_create']));
      expect(names).not.toContain('stage_command');
      expect(names).not.toContain('canvas_command');
    } else if (scope === 'stage') {
      expect(names).toEqual(expect.arrayContaining(['stage_command', 'stage_capture']));
      expect(names).not.toContain('project_create');
      expect(names).not.toContain('canvas_command');
    } else {
      expect(names).not.toContain('project_list');
      if (message === 'hello') {
        expect(names).toEqual([]);
      } else {
        expect(names).toEqual(expect.arrayContaining(['kb_write', 'kb_organize']));
        expect(names).not.toContain('stage_command');
      }
    }
    if (scope !== 'canvas') for (const tool of tools) expect(tool.inputSchema).toMatchObject({ additionalProperties: false });
  });

  it('registers only the selected skill’s allowed knowledge tool and rejects a write requested by the model', async () => {
    vi.mocked(core.isTauri).mockReturnValue(false);
    const skill = await skillsFsImportArchive({ fileName: 'read-notes.md', bytesBase64: Buffer.from(
      '---\nname: Read notes\nskillId: read-notes\ndescription: Inspect an existing note\ntools: [kb_read]\n---\nRead notes only.',
    ).toString('base64') });
    try {
      const entry = await skillsFsReadFile(skill.skillId, 'SKILL.md');
      vi.mocked(core.isTauri).mockReturnValue(true);
      vi.mocked(core.invoke).mockResolvedValueOnce([skill]).mockResolvedValueOnce(entry);
      engine.send.mockImplementationOnce(async (_request, tool) => {
        expect((await tool('write', 'kb_write', { title: 'Denied note' })).outcome).toBe('error');
        return 'ready';
      });
      const turn = await runCanvasAgentTurn({ projectId: 'p', scope: 'canvas', model, message: '查询知识库笔记', explicitSkillIds: [skill.skillId] });
      expect(turn.status).toBe('completed');
      expect(engine.start.mock.calls[0][0].tools?.map(tool => tool.name)).toEqual(['kb_read']);
    } finally {
      vi.mocked(core.isTauri).mockReturnValue(false);
      await skillsFsDelete(skill.skillId);
    }
  });

  it('answers every out-of-scope call with its own ID and leaves the registered home read usable', async () => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      await tool('home', 'project_list', {});
      await tool('wrong', 'canvas_command', { type: 'node.delete', input: { nodeIds: ['n'] } });
      await tool('forged', 'stage_command', {});
      await tool('invented', 'invented_tool', {});
      return 'ready';
    });
    await runCanvasAgentTurn({ projectId: 'home', scope: 'home', model, message: 'hello' });
    expect(engine.replies.mock.calls.map(([reply]) => [reply.callId, reply.resolution.outcome]))
      .toEqual([['home', 'approved'], ['wrong', 'error'], ['forged', 'error'], ['invented', 'error']]);
  });
});
