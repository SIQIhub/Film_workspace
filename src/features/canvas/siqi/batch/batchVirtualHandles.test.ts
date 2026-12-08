import { describe, expect, it } from 'vitest';
import { batchOffscreenProxyHandles } from './canvas-batch-table-node';
import { batchCellHandle } from './canvas-batch-references';
import { batchRenderedRowIndices, batchVisibleRowRange } from './canvas-batch-window';
import type { CanvasConnection, CanvasNodeData } from './types';

describe('virtual batch connected handles', () => {
  it('keeps exactly one proxy per connected unmounted cell and swaps it as rows scroll', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `row-${i}`, enabled: true, inputNodeIds: [], prompt: '' }));
    const node: CanvasNodeData = { id: 'table', type: 'batch-table', position: { x: 120, y: 80 }, width: 1000, height: 560,
      metadata: { batchTable: { operation: 'creative', concurrency: 1, referenceColumns: [{ id: 'ref', label: '参考图' }], rows } } };
    const connections: CanvasConnection[] = [0, 40, 40].map((row, i) => ({ id: `e${i}`, fromNodeId: `image-${i}`, toNodeId: node.id, toHandleId: batchCellHandle(`row-${row}`, 'ref') }));
    connections.push({ id: 'deleted', fromNodeId: 'image', toNodeId: node.id, toHandleId: batchCellHandle('deleted-row', 'ref') });
    const rendered = (top: number) => new Set(batchRenderedRowIndices(rows.length, batchVisibleRowRange(rows.length, top, 439)).map(i => rows[i].id));
    const first = batchOffscreenProxyHandles(node, connections, rendered(0), { top: 0, left: 0 });
    expect(first).toEqual([{ id: batchCellHandle('row-40', 'ref'), x: 88, y: 552 }]);
    const scrolled = batchOffscreenProxyHandles(node, connections, rendered(40 * 122), { top: 40 * 122, left: 0 });
    expect(scrolled).toEqual([{ id: batchCellHandle('row-0', 'ref'), x: 88, y: 161 }]);
    expect(connections).toHaveLength(4);
  });
});
