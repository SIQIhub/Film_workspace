import { describe, expect, it } from 'vitest';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { resetQaReportsForTests } from './qaReportRepository';
import { runCanvasQaInspect } from './runCanvasQaInspect';

function makeStoryboardNode(id: string, selected = false) {
  return {
    id,
    type: CANVAS_NODE_TYPES.batchTable,
    position: { x: 0, y: 0 },
    selected,
    data: {
      batchTable: {
        operation: 'creative' as const,
        concurrency: 1,
        contentKind: 'storyboard' as const,
        rows: [],
        storyboardRows: [],
      },
    },
  };
}

describe('runCanvasQaInspect', () => {
  it('uses selected node ids when present', async () => {
    resetQaReportsForTests();
    useCanvasStore.getState().setCanvasData([
      makeStoryboardNode('table-a', true),
      makeStoryboardNode('table-b', false),
    ], []);
    useCanvasStore.getState().setSelectedNodeIds(['table-a']);

    const report = await runCanvasQaInspect();
    expect(report.scope).toBe('nodes');
    expect(report.nodeIds).toEqual(['table-a']);
  });

  it('falls back to project scope when no nodes are selected', async () => {
    resetQaReportsForTests();
    useCanvasStore.getState().setCanvasData([
      makeStoryboardNode('table-a', false),
      makeStoryboardNode('table-b', false),
    ], []);
    useCanvasStore.getState().setSelectedNodeIds([]);

    const report = await runCanvasQaInspect();
    expect(report.scope).toBe('project');
    expect(report.nodeIds).toEqual(['table-a', 'table-b']);
  });

  it('prefers explicitNodeIds over canvas selection', async () => {
    resetQaReportsForTests();
    useCanvasStore.getState().setCanvasData([
      makeStoryboardNode('table-a', true),
      makeStoryboardNode('table-b', false),
    ], []);
    useCanvasStore.getState().setSelectedNodeIds(['table-a']);

    const report = await runCanvasQaInspect(['table-b']);
    expect(report.scope).toBe('nodes');
    expect(report.nodeIds).toEqual(['table-b']);
  });
});
