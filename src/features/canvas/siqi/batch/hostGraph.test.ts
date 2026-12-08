import { describe, expect, it } from 'vitest';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasEdge } from '../../domain/canvasNodes';
import { getNodeDefinition } from '../../domain/nodeRegistry';
import { explainConnection } from '../../application/canvasConnectionRules';
import { batchCellHandle, batchRowInputSignature } from './canvas-batch-references';
import { batchData, reconcileHostBatchGraph, sourceBatchNode } from './hostGraph';
import { createBatchRow, batchReferenceHandleId, reorderBatchReferenceColumns } from './canvas-batch-table';

function setup() {
  const image = (id: string): CanvasNode => ({ id, type: CANVAS_NODE_TYPES.upload, position: { x: 0, y: 0 }, data: { imageUrl: `data:image/png;base64,${id}`, aspectRatio: '1:1' } });
  const table: CanvasNode = { id: 'table', type: CANVAS_NODE_TYPES.batchTable, position: { x: 400, y: 0 }, data: getNodeDefinition(CANVAS_NODE_TYPES.batchTable).createDefaultData() };
  batchData(table)!.batchTable.rows = [createBatchRow('try_on'), createBatchRow('try_on')];
  return [image('a'), image('b'), table];
}
function edge(source: string, handle: string): CanvasEdge { return { id: `${source}:${handle}`, source, target: 'table', targetHandle: handle, sourceHandle: 'source' }; }

describe('host batch graph bindings', () => {
  it('accepts original video inputs, appends rows in connection order, and reloads without duplication', () => {
    const nodes = setup(), table = batchData(nodes[2])!.batchTable;
    table.operation = 'lip-sync'; table.rows = [];
    const videos: CanvasNode[] = ['v2','v1'].map(id => ({id, type:CANVAS_NODE_TYPES.video, position:{x:0,y:0},data:{videoUrl:id+'.mov',aspectRatio:'auto'}}));
    nodes.push(...videos);
    expect(explainConnection(nodes[0],nodes[2],{nodes,targetHandle:'batch-video'}).ok).toBe(false);
    expect(explainConnection(videos[0],nodes[2],{nodes,targetHandle:'batch-video'}).ok).toBe(true);
    const graph = reconcileHostBatchGraph(nodes,videos.map(node => edge(node.id,'batch-video')),[]);
    const restored = reconcileHostBatchGraph(graph.nodes,graph.edges);
    expect(batchData(restored.nodes[2])!.batchTable.rows.map(row => row.mediaKitVideoNodeId)).toEqual(['v2','v1']);
    const detached = reconcileHostBatchGraph(restored.nodes, restored.edges.slice(1), restored.edges);
    expect(batchData(detached.nodes[2])!.batchTable.rows.map(row => row.mediaKitVideoNodeId)).toEqual([undefined,'v1']);
  });
  it('uses ready panorama and storyboard originals, never previews or pending results', () => {
    for (const type of [CANVAS_NODE_TYPES.panorama, CANVAS_NODE_TYPES.storyboardGen]) {
      const node = { id: type, type, position: { x: 0, y: 0 }, data: { imageUrl: 'original.png', previewImageUrl: 'preview.png' } } as CanvasNode;
      expect(sourceBatchNode(node).metadata?.content).toBe('original.png');
      node.data.isGenerating = true;
      expect(sourceBatchNode(node).metadata?.content).toBe('');
    }
  });
  it('invalidates generated inputs when a text cell or operation changes', () => {
    const table = batchData(setup()[2])!.batchTable;
    table.textColumns = [{ id: 'text', label: '文字' }];
    const row = table.rows[0];
    row.cells = { text: 'before' };
    const before = batchRowInputSignature(table, row, new Map());
    row.cells.text = 'after';
    expect(batchRowInputSignature(table, row, new Map())).not.toBe(before);
    row.cells.text = 'before';
    table.operation = 'creative';
    expect(batchRowInputSignature(table, row, new Map())).not.toBe(before);
  });
  it('broadcasts a singleton column, retains explicitly cleared cells after reload and reorder', () => {
    const nodes = setup(), columns = batchData(nodes[2])!.batchTable.referenceColumns!;
    const edges = [edge('a', batchReferenceHandleId(columns[0].id)), edge('b', batchReferenceHandleId(columns[1].id))];
    const graph = reconcileHostBatchGraph(nodes, edges, []);
    const table = batchData(graph.nodes[2])!.batchTable;
    expect(table.rows.every(row => row.inputNodeIds[0] === 'a' && row.inputNodeIds[1] === 'b')).toBe(true);
    const id = table.rows[0].id;
    table.rows[0] = { ...table.rows[0], inputNodeIds: ['', 'b', ''], referenceOverrides: [columns[0].id] };
    batchData(graph.nodes[2])!.batchTable = reorderBatchReferenceColumns(table, columns[0].id, columns[1].id);
    const restored = reconcileHostBatchGraph(structuredClone(graph.nodes), graph.edges);
    const row = batchData(restored.nodes[2])!.batchTable.rows.find(row => row.id === id)!;
    expect(row.inputNodeIds.slice(0, 2)).toEqual(['b', '']);
  });
  it('connects a stable cell, and deleting its edge does not restore it', () => {
    const nodes = setup(), data = batchData(nodes[2])!, row = data.batchTable.rows[1];
    const handle = batchCellHandle(row.id, data.batchTable.referenceColumns![0].id);
    const graph = reconcileHostBatchGraph(nodes, [edge('a', handle)], []);
    expect(batchData(graph.nodes[2])!.batchTable.rows[1].inputNodeIds[0]).toBe('a');
    const removed = reconcileHostBatchGraph(graph.nodes, [], graph.edges);
    expect(batchData(removed.nodes[2])!.batchTable.rows[1].inputNodeIds[0]).toBe('');
    expect(removed.edges).toEqual([]);
  });
  it('permits the same image on different valid columns and rejects missing handles / wrong kinds', () => {
    const nodes = setup(), columns = batchData(nodes[2])!.batchTable.referenceColumns!;
    const edges = [edge('a', batchReferenceHandleId(columns[0].id))];
    expect(explainConnection(nodes[0], nodes[2], { nodes, edges, targetHandle: batchReferenceHandleId(columns[1].id) }).ok).toBe(true);
    expect(explainConnection(nodes[0], nodes[2], { nodes, edges, targetHandle: 'batch-reference:missing' }).ok).toBe(false);
    const text: CanvasNode = { id: 'text', type: CANVAS_NODE_TYPES.textAnnotation, position: { x: 0, y: 0 }, data: { content: 'abc' } };
    expect(explainConnection(text, nodes[2], { nodes: [...nodes, text], targetHandle: batchReferenceHandleId(columns[0].id) }).ok).toBe(false);
  });
});
