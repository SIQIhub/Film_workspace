import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore, normalizeCanvasGraph } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import { createStoryboardBatch, createStoryboardBatchFromNode, parseStoryboardImport, parseStoryboardImportFile } from './hostStoryboardImport';
import { createBatchStoryboard } from './hostStoryboard';

const script = { title: '分镜验收', rows: [
  { id: 'second', shotNumber: 2, plotDescription: '镜头 B', durationSeconds: 4, sourceStartSeconds: 1, sourceEndSeconds: 5, keyframeTimeSeconds: 3, motion: '前推', characters: [{ id: 'hero' }] },
  { id: 'first', shotNumber: 1, plotDescription: '镜头 A', dialogue: '测试对白', mustHave: ['帽子'] },
] };

describe('source storyboard production import', () => {
  it('parses source video-analysis results, stable identities, times, and fenced JSON', () => {
    const result = parseStoryboardImport(`原始返回\n\`\`\`json\n${JSON.stringify(script)}\n\`\`\``);
    expect(result.rows.map(row => row.id)).toEqual(['second', 'first']);
    expect(result.rows[0]).toMatchObject({ sourceStartMs: 1000, sourceEndMs: 5000, keyframeTimeMs: 3000, videoMotionPrompt: '镜头 B；前推', characters: [{ id: 'hero' }] });
    expect(parseStoryboardImport(JSON.stringify(result)).rows).toEqual(result.rows);
    expect(parseStoryboardImport(JSON.stringify(script.rows)).rows).toHaveLength(2);
  });
  it('uses host file parsing and existing field aliases for CSV data', async () => {
    const file = new File(['画面描述,时长,台词\r\n海边,3,你好\r\n山间,5,再见'], '分镜.csv', { type: 'text/csv' });
    const result = await parseStoryboardImportFile(file);
    expect(result.rows.map(row => [row.plotDescription, row.durationSeconds, row.dialogue])).toEqual([['海边', 3, '你好'], ['山间', 5, '再见']]);
  });
  it('rejects invalid, duplicate and oversized row payloads without dropping rows', () => {
    expect(() => parseStoryboardImport('普通说明文字')).toThrow('未找到分镜');
    expect(() => parseStoryboardImport(JSON.stringify({ rows: [script.rows[0], null] }))).toThrow('必须为对象');
    expect(() => parseStoryboardImport(JSON.stringify({ rows: [script.rows[0], script.rows[0]] }))).toThrow('ID 重复');
    expect(() => parseStoryboardImport(JSON.stringify({ rows: Array.from({ length: 501 }, () => ({ plotDescription: '画面' })) }))).toThrow('500');
  });
});

describe('production text to table to host storyboard', () => {
  beforeEach(() => {
    useProjectStore.setState({ currentProjectId: null, currentProject: null });
    vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
  });
  it('creates a new table transaction, preserves source, supports existing B11, undo and reload', () => {
    useCanvasStore.getState().setCanvasData([{ id: 'text', type: CANVAS_NODE_TYPES.textAnnotation,
      position: { x: 0, y: 0 }, data: { content: JSON.stringify(script) } }], []);
    const original = structuredClone(useCanvasStore.getState().nodes[0]);
    const tableId = createStoryboardBatchFromNode('text');
    const state = useCanvasStore.getState();
    expect(state.nodes[0].data).toEqual(original.data);
    const table = state.nodes.find(node => node.id === tableId)!;
    expect(table.data.batchTable).toMatchObject({ contentKind: 'storyboard', storyboardSourceNodeIds: ['text'], rows: [{ id: 'second' }, { id: 'first' }] });
    state.undo(); expect(useCanvasStore.getState().nodes).toHaveLength(1);
    useCanvasStore.getState().redo();
    const boardId = createBatchStoryboard(tableId)[0];
    const saved = useCanvasStore.getState();
    const restored = normalizeCanvasGraph(JSON.parse(JSON.stringify(saved.nodes)), JSON.parse(JSON.stringify(saved.edges)));
    const board = restored.nodes.find(node => node.id === boardId)!;
    expect(board.type).toBe(CANVAS_NODE_TYPES.storyboardGen);
    expect(board.data.frames).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'second', storyboard: expect.objectContaining({ sourceStartMs: 1000, characters: [{ id: 'hero' }] }) })]));
  });
  it('imports explicit original-node references only when they exist in this project', () => {
    useCanvasStore.getState().setCanvasData([{ id: 'text', type: CANVAS_NODE_TYPES.textAnnotation, position: { x: 0, y: 0 }, data: { content: '' } },
      { id: 'original', type: CANVAS_NODE_TYPES.video, position: { x: 0, y: 0 }, data: { videoUrl: '/original.mp4', aspectRatio: '16:9' } }], []);
    const imported = parseStoryboardImport(JSON.stringify({ ...script, sourceNodeIds: ['original'] }));
    const id = createStoryboardBatch('text', imported);
    expect(useCanvasStore.getState().nodes.find(node => node.id === id)?.data.batchTable).toMatchObject({ storyboardSourceNodeIds: ['original', 'text'] });
    expect(() => createStoryboardBatch('text', { ...imported, sourceNodeIds: ['another-project-video'] })).toThrow('不在当前画布');
    expect(useCanvasStore.getState().nodes).toHaveLength(3);
  });
});
