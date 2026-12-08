import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../domain/canvasNodes';
import { generatedVideoVersions, resolveVideoNodeResult } from './videoNodeResult';
import { adoptVideoVersion, deleteVideoVersion, extractVideoVersion } from './videoVersionOperations';
import type { VideoActionTarget } from './videoToolbarOperations';

const generator: CanvasNode = { id: 'g', type: CANVAS_NODE_TYPES.aiVideo, position: { x: 0, y: 0 }, data: { prompt: '下一次生成', modelConfig: { entryId: 'model', duration: '5', resolution: '720p' } } };
const results: CanvasNode[] = ['one', 'two'].map(id => ({ id, type: CANVAS_NODE_TYPES.video, position: { x: 500, y: 0 }, data: { videoUrl: `${id}.mp4`, aspectRatio: '16:9', generationJobState: 'succeeded', generationLastJobId: id, sourcePrompt: `旧提示${id}` } }));
const target: VideoActionTarget = { anchorId: 'g', sourceId: 'two', original: 'two.mp4', projectId: null };
beforeEach(() => {
  useCanvasStore.getState().setCanvasData([generator, ...results], results.map(result => ({ id: result.id, source: 'g', target: result.id, data: { provenance: 'generationResult' } })));
  useProjectStore.setState({ currentProjectId: null, currentProject: null });
  vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('video version operations', () => {
  it('adopts a prior result without replacing the next prompt/parameters, and can undo', () => {
    adoptVideoVersion(target, 'one', 'one.mp4');
    const state = useCanvasStore.getState();
    expect(resolveVideoNodeResult('g', state.nodes, state.edges)?.id).toBe('one');
    expect(state.nodes[0].data).toMatchObject(generator.data);
    expect(useProjectStore.getState().saveCurrentProject).toHaveBeenCalled();
    state.undo();
    expect(resolveVideoNodeResult('g', useCanvasStore.getState().nodes, useCanvasStore.getState().edges)?.id).toBe('two');
  });
  it('removes only a history entry, preserving its asset, graph references and undo', () => {
    deleteVideoVersion(target, 'one', 'one.mp4');
    const state = useCanvasStore.getState();
    expect(generatedVideoVersions('g', state.nodes, state.edges).ready.map(node => node.id)).toEqual(['two']);
    expect(state.nodes).toHaveLength(3);
    expect(state.edges).toHaveLength(2);
    state.undo();
    expect(generatedVideoVersions('g', useCanvasStore.getState().nodes, useCanvasStore.getState().edges).ready).toHaveLength(2);
  });
  it('refuses current-version deletion, locked changes, busy changes and stale versions', () => {
    expect(() => deleteVideoVersion(target, 'two', 'two.mp4')).toThrow('当前版本');
    useCanvasStore.getState().updateNodeData('g', { imagePositionLocked: true });
    expect(() => adoptVideoVersion(target, 'one', 'one.mp4')).toThrow('解锁');
    useCanvasStore.getState().updateNodeData('g', { imagePositionLocked: false, isGenerating: true });
    expect(() => deleteVideoVersion(target, 'one', 'one.mp4')).toThrow('生成');
    useCanvasStore.getState().updateNodeData('g', { isGenerating: false });
    expect(() => adoptVideoVersion(target, 'one', 'changed.mp4')).toThrow('改变');
  });
  it('extracts a durable independent node with no generation task binding', () => {
    const id = extractVideoVersion(target, 'one', 'one.mp4');
    const state = useCanvasStore.getState(); const node = state.nodes.find(node => node.id === id)!;
    expect(node.data.videoUrl).toBe('one.mp4');
    expect(node.data.generationJobId).toBeFalsy();
    expect(node.data.generationLastJobId).toBeFalsy();
    expect(state.edges.some(edge => edge.target === id && edge.data?.provenance === 'generationResult')).toBe(false);
    expect(generatedVideoVersions('g', state.nodes, state.edges).ready).toHaveLength(2);
    state.undo(); expect(useCanvasStore.getState().nodes).toHaveLength(3);
  });
});
