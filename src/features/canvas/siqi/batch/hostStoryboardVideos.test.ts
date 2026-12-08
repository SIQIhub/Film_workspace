import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore, normalizeCanvasGraph } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { processMediaEdit } from '../../application/media';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../../domain/canvasNodes';
import { collectInputReferences } from '../../application/graphReferenceResolver';
import { createBatchVideoDrafts, storyboardVideoPrompt } from './hostStoryboardVideos';
import { createStoryboardRow } from './storyboard-model';
import { storyboardCells, STORYBOARD_EDITABLE_FIELDS } from './source-storyboard-import';
import { batchData } from './hostGraph';
import { mapBatchStoryboardRows } from './hostStoryboard';
import { patchBatchTable } from './hostActions';
import { selectInputReferenceSignature, parseInputReferenceSignature } from '../../application/canvasGraphSelectors';

const submit = vi.hoisted(() => vi.fn());
vi.mock('../../application/generation', () => ({ submitNodeGeneration: submit }));
vi.mock('../../application/media', () => ({ processMediaEdit: vi.fn() }));
vi.mock('@/features/assets/application/assetMediaStorage', async importOriginal => ({ ...await importOriginal<typeof import('@/features/assets/application/assetMediaStorage')>(), persistAssetBlob: vi.fn() }));
const rowA = () => createStoryboardRow(1, { id: 'r-a', videoMotionPrompt: '走近镜头', dialogue: '你好', audioEffects: '风声', durationSeconds: 3,
  keyframeTimeMs: 500, sourceStartMs: 0, sourceEndMs: 1500, mustHave: ['帽子'], negativePrompt: '不要模糊',
  imagePromptTemplateVariables: { subject: '角色' }, characters: [{ characterId: 'hero', action: '行走' }],
  assetBindings: [{ nodeId: 'image', role: 'style', priority: 80 }, { nodeId: 'audio', role: 'audio', priority: 70 }] });
function setup() {
  const rows = [rowA(), createStoryboardRow(2, { id: 'r-b', videoMotionPrompt: '回头', durationSeconds: 2, keyframeTimeMs: 2000 })];
  const table: CanvasNode = { id: 'table', type: CANVAS_NODE_TYPES.batchTable, position: { x: 0, y: 0 }, data: { batchTable: {
    operation: 'creative', concurrency: 1, contentKind: 'storyboard', storyboardTitle: '测试脚本', aiGenerated: true,
    storyboardSourceNodeIds: ['video'], storyboardRows: rows, textColumns: STORYBOARD_EDITABLE_FIELDS.map(key => ({ id: `storyboard-${key}`, label: key })),
    rows: rows.map(row => ({ id: row.id, enabled: true, inputNodeIds: [], prompt: row.videoMotionPrompt, cells: storyboardCells(row) })),
  } } };
  const video: CanvasNode = { id: 'video', type: CANVAS_NODE_TYPES.video, position: { x: 0, y: 0 }, data: { videoUrl: 'asset-media://original', durationSeconds: 3, aspectRatio: '16:9' } };
  const image: CanvasNode = { id: 'image', type: CANVAS_NODE_TYPES.upload, position: { x: 0, y: 0 }, data: { imageUrl: '/image.png', aspectRatio: '1:1' } };
  const audio: CanvasNode = { id: 'audio', type: CANVAS_NODE_TYPES.audio, position: { x: 0, y: 0 }, data: { audioUrl: '/voice.wav' } };
  useCanvasStore.getState().setCanvasData([table, video, image, audio], []);
  return rows;
}
beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.setState({ currentProjectId: 'project-a', currentProject: null });
  vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
  useCharacterLibraryStore.setState({ characters: [{ id: 'hero', name: '主角', mainImage: null, images: [], tags: [], description: '戴帽子', createdAt: 1, updatedAt: 1 }] });
  vi.mocked(processMediaEdit).mockImplementation(async () => ({ outputs: [{ kind: 'image', blob: new Blob(['png'], { type: 'image/png' }), width: 320, height: 180 }], processing: 'image-transform' }));
  let count = 0; vi.mocked(persistAssetBlob).mockImplementation(async () => `asset-media://frame-${++count}`);
});

describe('source video script into existing host graph', () => {
  it('creates one video draft per stable row with full fields, real references and ordered captured frames; no provider call', async () => {
    const rows = setup(); const ids = await createBatchVideoDrafts('table');
    const state = useCanvasStore.getState();
    expect(ids).toHaveLength(2); expect(state.nodes.filter(node => node.type === CANVAS_NODE_TYPES.aiVideo)).toHaveLength(2);
    expect(state.nodes.some(node => node.type === CANVAS_NODE_TYPES.storyboardGen)).toBe(false);
    const first = state.nodes.find(node => node.id === ids[0])!;
    expect(first.data).toMatchObject({ prompt: '走近镜头\n台词/旁白：你好\n音效：风声', sourceBatchTableId: 'table', sourceBatchRowId: 'r-a', storyboardDurationSeconds: 3, sourceStartMs: 0, sourceEndMs: 1500, keyframeTimeMs: 500 });
    expect(first.data.storyboardRow).toMatchObject(rows[0]);
    expect(processMediaEdit).toHaveBeenNthCalledWith(1, 'asset-media://original', { kind: 'video.captureFrame', timeSeconds: .5 }, expect.anything());
    expect(processMediaEdit).toHaveBeenNthCalledWith(2, 'asset-media://original', { kind: 'video.captureFrame', timeSeconds: 2 }, expect.anything());
    const refs = collectInputReferences(first.id, state.nodes, state.edges);
    expect(refs.filter(ref => ref.kind === 'image')[0].sourceNodeId).toBe(first.data.videoStartFrameNodeId);
    expect(refs.map(ref => ref.kind)).toEqual(expect.arrayContaining(['image', 'video', 'audio', 'text']));
    expect(state.nodes.filter(node => node.data.characterId === 'hero')).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled(); expect(state.selectedNodeId).toBe('table');
  });
  it('reorders and synchronizes by row ID without duplicating nodes or losing manual edges', async () => {
    setup(); const ids = await createBatchVideoDrafts('table');
    const first = useCanvasStore.getState(); const table = batchData(first.nodes.find(node => node.id === 'table'))!.batchTable;
    first.updateNodeData('table', { batchTable: { ...table, rows: [...table.rows].reverse().map(row => row.id === 'r-a' ? { ...row, cells: { ...row.cells, 'storyboard-videoMotionPrompt': '新的动作' } } : row) } });
    const count = useCanvasStore.getState().nodes.length;
    const again = await createBatchVideoDrafts('table');
    expect(again).toEqual([...ids].reverse()); expect(useCanvasStore.getState().nodes).toHaveLength(count);
    expect(useCanvasStore.getState().nodes.find(node => node.id === ids[0])?.data.prompt).toContain('新的动作');
    expect(processMediaEdit).toHaveBeenCalledTimes(2);
  });
  it('adds a later saved audio binding to an existing video draft and keeps it in composer references after reload', async () => {
    setup();
    const initial = useCanvasStore.getState(), original = batchData(initial.nodes[0])!.batchTable;
    initial.updateNodeData('table', { batchTable: { ...original, storyboardRows: original.storyboardRows!.map(row => ({ ...(row as object), assetBindings: [] })) } });
    const [id] = await createBatchVideoDrafts('table');
    expect(useCanvasStore.getState().edges.some(edge => edge.source === 'audio' && edge.target === id)).toBe(false);
    const table = batchData(useCanvasStore.getState().nodes.find(node => node.id === 'table'))!.batchTable;
    patchBatchTable('table', { storyboardRows: table.storyboardRows!.map(row => row && typeof row === 'object' && 'id' in row && row.id === 'r-a'
      ? { ...row, assetBindings: [{ nodeId: 'audio', role: 'audio', priority: 70 }, { nodeId: 'image', role: 'character', priority: 100 }] } : row) });
    const again = await createBatchVideoDrafts('table');
    expect(again[0]).toBe(id);
    const state = useCanvasStore.getState();
    expect(state.edges.some(edge => edge.source === 'audio' && edge.target === id)).toBe(true);
    state.setCanvasData(JSON.parse(JSON.stringify(state.nodes)), JSON.parse(JSON.stringify(state.edges)));
    const loaded = useCanvasStore.getState();
    const refs = parseInputReferenceSignature(selectInputReferenceSignature(id, loaded.nodes, loaded.edges));
    expect(refs).toContainEqual(expect.objectContaining({ kind: 'audio', sourceNodeId: 'audio', audioUrl: '/voice.wav' }));
    expect(submit).not.toHaveBeenCalled();
  });
  it('preserves all script fields/columns through normalization, undo and redo', async () => {
    setup(); const before = useCanvasStore.getState().nodes.length; const ids = await createBatchVideoDrafts('table');
    const current = useCanvasStore.getState(); const normalized = normalizeCanvasGraph(JSON.parse(JSON.stringify(current.nodes)), JSON.parse(JSON.stringify(current.edges)));
    const table = batchData(normalized.nodes.find(node => node.id === 'table'))!.batchTable;
    expect(table.textColumns).toHaveLength(STORYBOARD_EDITABLE_FIELDS.length);
    expect(mapBatchStoryboardRows(table)[0]).toMatchObject({ negativePrompt: '不要模糊', imagePromptTemplateVariables: { subject: '角色' }, videoNodeId: ids[0] });
    current.undo(); expect(useCanvasStore.getState().nodes).toHaveLength(before);
    useCanvasStore.getState().redo(); expect(useCanvasStore.getState().nodes.some(node => node.id === ids[0])).toBe(true);
  });
  it.each(['project', 'source', 'character'] as const)('aborts atomically when %s changes during local capture', async change => {
    setup(); vi.mocked(processMediaEdit).mockImplementationOnce(async () => {
      if (change === 'project') useProjectStore.setState({ currentProjectId: 'project-b' });
      else if (change === 'source') useCanvasStore.getState().updateNodeData('video', { videoUrl: '/replacement.mp4' });
      else useCharacterLibraryStore.setState({ characters: [] });
      return { outputs: [{ kind: 'image', blob: new Blob(['png']), width: 320, height: 180 }], processing: 'image-transform' };
    });
    await expect(createBatchVideoDrafts('table')).rejects.toThrow('已改变');
    expect(useCanvasStore.getState().nodes.filter(node => node.type === CANVAS_NODE_TYPES.aiVideo)).toHaveLength(0);
    expect(persistAssetBlob).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  });
  it('rejects invalid ranges and missing explicit character identities without a partial graph', async () => {
    setup(); useCharacterLibraryStore.setState({ characters: [] });
    await expect(createBatchVideoDrafts('table')).rejects.toThrow('角色已不存在');
    expect(useCanvasStore.getState().nodes).toHaveLength(4);
    const table = batchData(useCanvasStore.getState().nodes[0])!.batchTable;
    useCanvasStore.getState().updateNodeData('table', { batchTable: { ...table, rows: table.rows.map(row => ({ ...row, cells: { ...row.cells, 'storyboard-keyframeTimeMs': '4000' } })) } });
    await expect(createBatchVideoDrafts('table')).rejects.toThrow('超出');
    expect(useCanvasStore.getState().nodes).toHaveLength(4);
  });
  it('deduplicates identical original times and creates text-only drafts without media services', async () => {
    setup(); const state = useCanvasStore.getState(), table = batchData(state.nodes[0])!.batchTable;
    state.updateNodeData('table', { batchTable: { ...table, rows: table.rows.map(row => ({ ...row, cells: { ...row.cells, 'storyboard-keyframeTimeMs': '500' } })) } });
    const ids = await createBatchVideoDrafts('table'); expect(processMediaEdit).toHaveBeenCalledTimes(1);
    expect(new Set(ids.map(id => useCanvasStore.getState().nodes.find(node => node.id === id)?.data.videoStartFrameNodeId)).size).toBe(1);
    setup(); vi.clearAllMocks(); const current = useCanvasStore.getState(), next = batchData(current.nodes[0])!.batchTable;
    current.updateNodeData('table', { batchTable: { ...next, storyboardSourceNodeIds: [] } });
    expect(await createBatchVideoDrafts('table')).toHaveLength(2); expect(processMediaEdit).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  });
  it('keeps meaningful sound text but suppresses source no-sound placeholders', () => {
    expect(storyboardVideoPrompt(createStoryboardRow(1, { plotDescription: '猫跑过', dialogue: '无台词', audioEffects: '无音效' }))).toBe('猫跑过');
  });
});
