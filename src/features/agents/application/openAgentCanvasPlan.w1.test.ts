import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { openAgentCanvasPlan, type AgentCanvasPlan } from './agentCanvasPlan';

describe('openAgentCanvasPlan W1', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useCanvasStore.getState().setCanvasData([], []);
    useProjectStore.setState({
      currentProjectId: null,
      currentProject: null,
      isOpeningProject: false,
      projects: [],
    } as never);
  });

  it('creates script annotation + storyboard batch-table', async () => {
    const plan: AgentCanvasPlan = {
      title: 'W1',
      script: '剧本正文',
      shots: [
        { title: '镜1', prompt: '提示1', modelId: 'm', aspectRatio: '16:9', resolution: '2K' },
        { title: '镜2', prompt: '提示2', modelId: 'm', aspectRatio: '16:9', resolution: '2K' },
      ],
    };
    const opened = await openAgentCanvasPlan({ plan });
    expect(opened.scriptNodeId).toBeTruthy();
    expect(opened.tableNodeId).toBeTruthy();
    const state = useCanvasStore.getState();
    expect(state.nodes.map((node) => node.type).sort()).toEqual([CANVAS_NODE_TYPES.batchTable, CANVAS_NODE_TYPES.textAnnotation].sort());
    const table = state.nodes.find((node) => node.type === CANVAS_NODE_TYPES.batchTable)!;
    expect(table.data.batchTable).toMatchObject({
      contentKind: 'storyboard',
      storyboardSourceNodeIds: [opened.scriptNodeId],
      storyboardRows: [
        { plotDescription: '镜1', imageGenerationPrompt: '提示1' },
        { plotDescription: '镜2', imageGenerationPrompt: '提示2' },
      ],
    });
  });
});
