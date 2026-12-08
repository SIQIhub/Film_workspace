import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => {
  const state = { entries: [] as unknown[] };
  return {
    get entries() { return state.entries; },
    reset() { state.entries = []; },
    document: {
      initialize: vi.fn(async () => undefined),
      load: () => state.entries,
      save(next: unknown[]) { state.entries = structuredClone(next); },
      flush: vi.fn(async () => undefined),
    },
  };
});

vi.mock('./bibleRepository', async (importOriginal) => {
  const original = await importOriginal<typeof import('./bibleRepository')>();
  return {
    ...original,
    ensureBibleStore: storage.document.initialize,
    loadBibleEntries: () => storage.document.load(),
    saveBibleEntries: (next: unknown[]) => storage.document.save(next),
  };
});

import { bindCanvasBibleProject, deleteBibleEntry, listBibleEntries, suggestAssetBindingsForPlot, syncGeneratedBibleAssets, upsertBibleEntry } from './bibleStore';
import { getScopedAgentTools, inspectScopedAgentTool } from '@/features/agents/application/scopedAgentTools';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';

describe('bible store', () => {
  beforeEach(() => storage.reset());

  it('lists and upserts entries by id', async () => {
    const created = await upsertBibleEntry({ kind: 'character', title: '阿绫', body: '冰系剑客', tags: ['主角'] });
    const updated = await upsertBibleEntry({ id: created.id, kind: 'character', title: '神里绫华', body: '社奉行大小姐', tags: ['主角', '稻妻'] });
    expect(await listBibleEntries()).toEqual([updated]);
    expect(updated.title).toBe('神里绫华');
  });

  it('deletes missing and existing entries', async () => {
    const entry = await upsertBibleEntry({ kind: 'scene', title: '璃月港', body: '港口夜色', tags: [] });
    expect(await deleteBibleEntry('missing')).toBe(false);
    expect(await deleteBibleEntry(entry.id)).toBe(true);
    expect(await listBibleEntries('scene')).toEqual([]);
  });

  it('suggests bindings from plot text', async () => {
    await upsertBibleEntry({ kind: 'prop', title: '长刀', body: '主角佩刀', tags: ['武器'] });
    await upsertBibleEntry({ kind: 'scene', title: '雨夜街道', body: '霓虹巷道', tags: [] });
    const suggestions = await suggestAssetBindingsForPlot('雨夜街道上，主角握紧了长刀');
    expect(suggestions.length).toBeGreaterThanOrEqual(2);
    expect(suggestions.some((item) => item.role === 'environment')).toBe(true);
    expect(suggestions.some((item) => item.role === 'prop')).toBe(true);
  });

  it('synchronizes only the bound asset across edits and keeps its id after renaming', async () => {
    const seed = { assetKey: 'scene:街道', kind: 'scene' as const, title: '街道', body: '夜景', tags: [] };
    const refreshGenerated = async (body: string, title = seed.title) => {
      const key = `scene:${title}`;
      return (await syncGeneratedBibleAssets('p1', new Map([[key, { ...seed, title, body }]]), () => {})).get(key)!;
    };
    const a = await refreshGenerated(seed.body);
    const b = await upsertBibleEntry({ ...seed, projectId: 'p2' });
    useProjectStore.setState({ currentProjectId: 'p1' });
    const graph = useCanvasStore.getState();
    const nodeId = graph.addNode(CANVAS_NODE_TYPES.imageEdit, { x: 0, y: 0 }, { bibleEntryId: a.id, bibleEntryUpdatedAt: a.updatedAt, displayName: a.title, prompt: a.body });
    const stop = bindCanvasBibleProject('p1');
    try {
      expect(await refreshGenerated('清晨初稿')).toMatchObject({ id: a.id, body: '清晨初稿' });
      expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.prompt).toBe('清晨初稿');
      graph.updateNodeData(nodeId, { prompt: '清晨', imageUrl: '/assets/dawn.png' });
      graph.updateNodeData(nodeId, { prompt: '正午' });
      await vi.waitFor(async () => expect(await listBibleEntries(undefined, 'p1')).toMatchObject([{ id: a.id, body: '正午', imageUrl: '/assets/dawn.png' }]));
      await upsertBibleEntry({ ...a, title: '中央街道', body: '雾天', imageUrl: '/assets/fog.png' });
      expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data).toMatchObject({ displayName: '中央街道', prompt: '雾天', imageUrl: '/assets/fog.png' });
      expect(await refreshGenerated('新的模型建议', '中央街道')).toMatchObject({ id: a.id, assetKey: seed.assetKey, title: '中央街道', body: '雾天', imageUrl: '/assets/fog.png' });
      expect(await listBibleEntries(undefined, 'p2')).toEqual([b]);
    } finally {
      stop();
      graph.deleteNodes([nodeId]);
      useProjectStore.setState({ currentProjectId: null });
    }
  });

  it('exposes bible_* tools in home and canvas scoped agent registries', async () => {
    for (const scope of ['home', 'canvas'] as const) {
      const names = getScopedAgentTools(scope).map((tool) => tool.name);
      expect(names).toEqual(expect.arrayContaining(['bible_list', 'bible_upsert', 'bible_delete', 'bible_suggest_bindings']));
    }
    const { tool: upsertTool, input: upsertInput } = inspectScopedAgentTool('home', 'bible_upsert', {
      kind: 'world',
      title: '新艾利都',
      body: '空洞灾害后的都会',
      tags: ['都市', '赛博'],
    });
    const created = await upsertTool.execute(upsertInput, { projectId: 'home', runId: 'run-1' }) as { entry: { id: string } };
    expect(created.entry.id).toBeTruthy();

    const { tool: suggestTool, input: suggestInput } = inspectScopedAgentTool('canvas', 'bible_suggest_bindings', {
      plotText: '新艾利都的夜景街道',
    });
    const ctx = { projectId: 'p1', runId: 'run-1' };
    expect(await suggestTool.execute(suggestInput, ctx)).toEqual({ suggestions: [] });
    const scoped = inspectScopedAgentTool('canvas', 'bible_upsert', upsertInput);
    const saved = await scoped.tool.execute(scoped.input, ctx) as typeof created;
    expect(await scoped.tool.execute(scoped.input, ctx)).toMatchObject({ entry: { id: saved.entry.id } });
    expect(await suggestTool.execute(suggestInput, ctx)).toMatchObject({ suggestions: [{ entryId: saved.entry.id }] });
    expect(await suggestTool.execute(suggestInput, { ...ctx, projectId: 'p2' })).toEqual({ suggestions: [] });
  });
});
