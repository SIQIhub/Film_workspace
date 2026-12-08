import { afterEach, describe, expect, it } from 'vitest';
import { normalizeCanvasGraph, useCanvasStore } from '@/stores/canvasStore';
import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import { getNodeDefinition } from '../../domain/nodeRegistry';
import { duplicateCanvasGraph } from '../../clipboard/canvasDuplication';
import { encodeCanvasClipboard, decodeCanvasClipboard } from '../../clipboard/canvasClipboardFormat';
import { getRegisteredPlugin, registerPlugin, unregisterPlugin } from '../../plugins/registry';
import { normalizeBatchTableData } from './persistence';
import type { BatchTableNodeData } from './types';

const node = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, position: { x: 0, y: 0 }, data }) as CanvasNode;
const conversionPlugin = getRegisteredPlugin('media-conversion')!;
afterEach(() => { registerPlugin(conversionPlugin); useCanvasStore.getState().setCanvasData([], []); });

describe('migrated node persistence boundaries', () => {
  it('normalizes missing columns, invalid rows and malformed receipts without crashing load or clipboard', () => {
    const malformed = node('table', 'batch-table', { batchTable: { operation: 'bad', concurrency: 999,
      referenceColumns: [null, 'broken'], rows: [null, false, { id: 'same', inputNodeIds: null, textNodeIds: 'bad', prompt: 42, cells: { bad: 42, good: 'keep' } }, { id: 'same', inputNodeIds: ['image', 3] }] }, generationBatches: [{ id: 'old', items: [null, { id: 'x', status: 'unrecognized', inputSnapshot: {} }] }] });
    expect(() => useCanvasStore.getState().setCanvasData([malformed], [])).not.toThrow();
    const loaded = useCanvasStore.getState().nodes[0].data as BatchTableNodeData;
    expect(loaded.batchTable).toMatchObject({ operation: 'try_on', concurrency: 10 });
    expect(loaded.batchTable.referenceColumns).toHaveLength(3);
    expect(loaded.batchTable.rows.map(row => row.id)).toEqual(['same', 'same-2']);
    expect(loaded.batchTable.rows[0]).toMatchObject({ textNodeIds: [], prompt: '', cells: { good: 'keep' } });
    expect(loaded.batchTable.rows[0].inputNodeIds.filter(Boolean)).toEqual([]);
    expect(loaded.generationBatches![0].items[0]).toMatchObject({ status: 'failed', costUncertain: true });
    expect(() => decodeCanvasClipboard(encodeCanvasClipboard({ nodes: [malformed], edges: [] }))).not.toThrow();
    expect(normalizeBatchTableData({ batchTable: { rows: 'broken' } }, 'table').batchTable.rows).toEqual([]);
  });

  it('preserves valid stable receipt ownership and frozen request fields on reload', () => {
    const data = { batchTable: { operation: 'creative', concurrency: 2, rows: [{ id: 'row', enabled: true, inputNodeIds: ['source'], prompt: 'prompt' }] },
      generationBatches: [{ id: 'run', projectId: 'project', sourceNodeId: 'table', mode: 'batch_image', status: 'running', createdAt: 'then', updatedAt: 'now', items: [{ id: 'item', rowId: 'row', nodeId: 'output', taskId: 'paid-job', status: 'running', retryCount: 2,
        inputSnapshot: { signature: 'frozen', modelEntryId: 'model', operation: 'creative', data: { imageUrl: null, aspectRatio: '1:1', prompt: 'prompt' }, references: [], request: { model: 'model', prompt: 'compiled', size: '1K', referenceImages: ['asset-media:reference'] } } }] }] };
    const normalized = normalizeBatchTableData(data, 'table');
    expect(normalized.generationBatches![0].items).toMatchObject(data.generationBatches[0].items);
  });

  it('keeps unknown plugin types, opaque payloads and connections through load and clipboard', () => {
    const unknown = node('plugin', 'third-party-renderer', { pluginId: 'uninstalled-plugin', pluginNodeId: 'third-party-renderer', settings: { nested: [1, 2, 3], media: 'asset-media:opaque' } });
    const source = node('source', 'uploadNode', { imageUrl: 'asset-media:original' });
    const edges: CanvasEdge[] = [{ id: 'edge', source: 'source', target: 'plugin' }];
    const loaded = normalizeCanvasGraph([source, unknown], edges);
    expect(loaded.nodes.find(node => node.id === 'plugin')).toMatchObject(unknown); expect(loaded.edges).toHaveLength(1);
    const roundTrip = decodeCanvasClipboard(encodeCanvasClipboard({ nodes: [source, unknown], edges }))!;
    expect(roundTrip.nodes.find(node => node.id === 'plugin')).toMatchObject(unknown); expect(roundTrip.edges).toHaveLength(1);
    expect(() => decodeCanvasClipboard(encodeCanvasClipboard({ nodes: [node('bad', 'unrecognized-without-plugin', {})], edges: [] }))).toThrow();
    expect(() => normalizeCanvasGraph([node('reserved', 'constructor', { pluginId: 'missing' })], [])).not.toThrow();
  });

  it('retains uninstalled built-in plugin data but removes its creation entry', () => {
    const saved = node('convert', 'media-conversion', { pluginId: 'media-conversion', pluginNodeId: 'media-conversion', mediaConversion: { schemaVersion: 1, operation: 'grayscale', status: 'completed', resultStorageKey: 'asset-media:result', sourceFingerprint: 'fingerprint' } });
    unregisterPlugin('media-conversion');
    expect(getNodeDefinition('media-conversion').visibleInMenu).toBe(false);
    expect(normalizeCanvasGraph([saved], []).nodes[0]).toMatchObject(saved);
    expect(decodeCanvasClipboard(encodeCanvasClipboard({ nodes: [saved], edges: [] }))!.nodes[0]).toMatchObject(saved);
  });

  it('remaps video originals, common and overridden media on duplicate', () => {
    const video = node('video','videoNode',{videoUrl:'/v.mov'}), audio = node('audio','audioNode',{audioUrl:'/a.wav'});
    const table = node('table','batch-table',{batchTable:{operation:'lip-sync',mediaKitCommon:{audio:'audio'},rows:[{id:'one',mediaKitVideoNodeId:'video',mediaKitExtras:{audio:'audio'}}]}});
    const sources = [table,video,audio];
    const copied = duplicateCanvasGraph({sourceNodes:sources,sourceEdges:[],existingNodes:[],existingEdges:[],copies:sources.map(n => ({sourceNodeId:n.id,nodeId:n.id+'-copy'}))});
    expect(copied.nodes.find(n => n.id === 'table-copy')?.data.batchTable).toMatchObject({mediaKitCommon:{audio:'audio-copy'},rows:[{mediaKitVideoNodeId:'video-copy',mediaKitExtras:{audio:'audio-copy'}}]});
  });

  it('remaps storyboardRows imageNodeId, videoNodeId and assetBindings on duplicate (COPY-B)', () => {
    const image = node('image', 'exportImageNode', { imageUrl: 'asset-media:frame' });
    const video = node('video', 'videoNode', { videoUrl: 'asset-media:clip' });
    const style = node('style', 'uploadNode', { imageUrl: 'asset-media:style' });
    const table = node('table', 'batch-table', {
      batchTable: {
        operation: 'creative',
        contentKind: 'storyboard',
        rows: [{ id: 'row', inputNodeIds: ['image'], prompt: 'shot' }],
        storyboardSourceNodeIds: ['image'],
        storyboardRows: [{
          id: 'shot-1', shotNumber: 1, imageNodeId: 'image', videoNodeId: 'video',
          assetBindings: [{ nodeId: 'style', role: 'style', priority: 80 }, { nodeId: 'missing', role: 'prop', priority: 10 }],
          previsSceneId: 'world-scene-keep', previsSnapshotUrl: 'asset-media:thumb',
        }],
      },
    });
    const sources = [table, image, video, style];
    const copied = duplicateCanvasGraph({
      sourceNodes: sources, sourceEdges: [], existingNodes: [], existingEdges: [],
      copies: sources.map((entry) => ({ sourceNodeId: entry.id, nodeId: `${entry.id}-copy` })),
    });
    expect(copied.nodes.find((entry) => entry.id === 'table-copy')?.data.batchTable).toMatchObject({
      storyboardSourceNodeIds: ['image-copy'],
      storyboardRows: [{
        id: 'shot-1',
        imageNodeId: 'image-copy',
        videoNodeId: 'video-copy',
        assetBindings: [{ nodeId: 'style-copy', role: 'style', priority: 80 }],
        previsSceneId: 'world-scene-keep',
        previsSnapshotUrl: 'asset-media:thumb',
      }],
    });
  });
  it('copies configuration and static outputs with new graph IDs without inheriting task execution', () => {
    const source = node('source', 'uploadNode', { imageUrl: 'asset-media:original' });
    const table = node('table', 'batch-table', { batchTable: { operation: 'creative', concurrency: 2, referenceColumnInputs: { 'reference-1': ['source'] }, rows: [{ id: 'row', inputNodeIds: ['source'], textNodeIds: [], prompt: 'prompt', outputNodeId: 'output', generatedInputSignature: 'old' }] }, generationBatches: [{ id: 'run', items: [{ taskId: 'paid-job', status: 'running' }] }] });
    const output = node('output', 'exportImageNode', { imageUrl: 'asset-media:output', batchSourceNodeId: 'table', batchRowId: 'row', batchRunId: 'run', batchItemId: 'item', batchAttempt: 2, generationJobId: 'paid-job' });
    const conversion = node('convert', 'media-conversion', { pluginId: 'media-conversion', mediaConversion: { schemaVersion: 1, operation: 'grayscale', status: 'processing', runId: 'old-run', sourceNodeId: 'source', resultStorageKey: 'asset-media:converted' } });
    const critique = node('critique', 'ai-art-critique', { pluginId: 'ai-art-critique', artCritique: { schemaVersion: 1, status: 'running', lastRunId: 'old-run', stageReceipts: { scene: { historyId: 'paid-stage' } }, stageTaskIds: { scene: 'task' } } });
    const sources = [source, table, output, conversion, critique]; const before = structuredClone(sources);
    const copied = duplicateCanvasGraph({ sourceNodes: sources, sourceEdges: [], existingNodes: sources, existingEdges: [], copies: sources.map(node => ({ sourceNodeId: node.id, nodeId: `${node.id}-copy` })) });
    const byId = new Map(copied.nodes.map(node => [node.id, node.data]));
    expect(byId.get('table-copy')).toMatchObject({ generationBatches: [], batchTable: { rows: [{ id: 'row', inputNodeIds: ['source-copy'], outputNodeId: 'output-copy', inputChanged: true }], referenceColumnInputs: { 'reference-1': ['source-copy'] } } });
    expect(byId.get('output-copy')).toMatchObject({ imageUrl: 'asset-media:output', batchSourceNodeId: 'table-copy', generationJobId: null });
    expect(byId.get('output-copy')).not.toHaveProperty('batchRunId');
    expect(byId.get('convert-copy')!.mediaConversion).toMatchObject({ status: 'stale', resultStorageKey: 'asset-media:converted', sourceNodeId: 'source-copy', runId: undefined });
    expect(byId.get('critique-copy')!.artCritique).toMatchObject({ status: 'idle', lastRunId: undefined, stageReceipts: undefined, stageTaskIds: undefined });
    expect(sources).toEqual(before);
  });

  it('keeps batch rows and unknown plugin payloads through undo and redo', () => {
    const table = node('table', 'batch-table', { batchTable: { operation: 'creative', concurrency: 1, rows: [{ id: 'row', enabled: true, inputNodeIds: [], prompt: 'before' }] } });
    const plugin = node('unknown', 'missing-renderer', { pluginId: 'missing-plugin', custom: { preserved: true } });
    useCanvasStore.getState().setCanvasData([table, plugin], []);
    const loaded = useCanvasStore.getState().nodes[0].data as BatchTableNodeData;
    useCanvasStore.getState().updateNodeData('table', { batchTable: { ...loaded.batchTable, rows: loaded.batchTable.rows.map(row => ({ ...row, prompt: 'after' })) } });
    useCanvasStore.getState().undo();
    expect((useCanvasStore.getState().nodes[0].data as BatchTableNodeData).batchTable.rows[0].prompt).toBe('before');
    expect(useCanvasStore.getState().nodes.find(node => node.id === 'unknown')).toMatchObject(plugin);
    useCanvasStore.getState().redo();
    expect((useCanvasStore.getState().nodes[0].data as BatchTableNodeData).batchTable.rows[0].prompt).toBe('after');
  });
});

it('preserves the single wired video row in the actual paste transaction and detaches its copied edge', () => {
  const video = node('v','videoNode',{videoUrl:'/input.mov'}), table = node('table','batch-table',{batchTable:{operation:'lip-sync',rows:[{id:'row',enabled:true,inputNodeIds:[],prompt:'',mediaKitVideoNodeId:'v',mediaKitVideoEdgeId:'wire'}]}});
  const edge = {id:'wire',source:'v',target:'table',sourceHandle:'source',targetHandle:'batch-video'};
  const store = () => useCanvasStore.getState();
  store().setCanvasData([video,table],[edge]);
  const copied = duplicateCanvasGraph({sourceNodes:store().nodes,sourceEdges:store().edges,existingNodes:store().nodes,existingEdges:store().edges,copies:[{sourceNodeId:'v',nodeId:'v2'},{sourceNodeId:'table',nodeId:'table2'}]});
  store().commitGraphTransaction({expectedRevision:store().revision,nodes:[...store().nodes,...copied.nodes],edges:[...store().edges,...copied.edges],selectedNodeId:'table2'});
  const rows = () => (store().nodes.find(n=>n.id==='table2')!.data as BatchTableNodeData).batchTable.rows;
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({id:'row',mediaKitVideoNodeId:'v2',mediaKitVideoEdgeId:copied.edges[0].id});
  store().deleteEdge(copied.edges[0].id); expect(rows()[0].mediaKitVideoNodeId).toBeUndefined();
});
