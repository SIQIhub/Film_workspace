import { beforeEach, describe, expect, it, vi } from 'vitest';
const harness = vi.hoisted(() => {
  const listeners = new Set<() => void>(); const projectListeners = new Set<() => void>();
  const state: { nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>; edges: Array<{ source: string; target: string }>; updateNodeData: (id: string, patch: Record<string, unknown>) => void } = { nodes: [], edges: [], updateNodeData(id, patch) { const node = state.nodes.find(item => item.id === id); if (node) node.data = { ...node.data, ...patch }; listeners.forEach(listener => listener()); } };
  return { state, listeners, projectListeners, project: { currentProjectId: 'first' }, convert: vi.fn(), persist: vi.fn(), resolve: vi.fn() };
});
vi.mock('@/stores/canvasStore', () => ({ useCanvasStore: { getState: () => harness.state, subscribe: (fn: () => void) => { harness.listeners.add(fn); return () => harness.listeners.delete(fn); } } }));
vi.mock('@/stores/projectStore', () => ({ useProjectStore: { getState: () => harness.project, subscribe: (fn: () => void) => { harness.projectListeners.add(fn); return () => harness.projectListeners.delete(fn); } } }));
vi.mock('../shared/graph', () => ({ pluginInputs: (_id: string, nodes: typeof harness.state.nodes, edges: typeof harness.state.edges) => nodes.filter(node => node.type === 'uploadNode' && node.data.imageUrl && edges.some(edge => edge.source === node.id)).map(node => ({ id: node.id, type: 'image', metadata: { storageKey: node.data.imageUrl, content: node.data.imageUrl } })) }));
vi.mock('../shared/media', () => ({ resolvePluginMedia: harness.resolve, persistPluginMedia: harness.persist }));
vi.mock('./local-converter', () => ({ convertImageLocally: harness.convert, LocalImageConversionError: class extends Error {} }));
import '../definitions';
import { runMediaConversion, changeConversionOperation } from './execution';
import { setPluginEnabled } from '../registry';
import type { MediaConversionNodeState } from './contracts';

beforeEach(() => {
  harness.project.currentProjectId = 'first';
  harness.state.nodes = [{ id: 'source', type: 'uploadNode', data: { imageUrl: 'asset:original' } }, { id: 'target', type: 'media-conversion', data: { pluginId: 'media-conversion', mediaConversion: { schemaVersion: 1, operation: 'grayscale', status: 'idle' } } }];
  harness.state.edges = [{ source: 'source', target: 'target' }];
  harness.resolve.mockReset().mockResolvedValue('blob:original'); harness.persist.mockReset().mockResolvedValue('asset:result'); harness.convert.mockReset().mockResolvedValue({ blob: new Blob(['png'], { type: 'image/png' }), width: 2, height: 1 });
});
const state = () => harness.state.nodes.find(node => node.id === 'target')?.data.mediaConversion as MediaConversionNodeState;
describe('conversion task ownership', () => {
  it('stops a disabled plugin before conversion and does not restart when re-enabled', async () => {
    let resolve!: (value: string) => void;
    harness.resolve.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
    const pending = runMediaConversion('target');
    try {
      setPluginEnabled('media-conversion', false);
      resolve('blob:original');
      await pending;
      expect(state()).toMatchObject({ status: 'idle', errorCode: 'aborted' });
      expect(harness.convert).not.toHaveBeenCalled();
      expect(harness.persist).not.toHaveBeenCalled();
    } finally { setPluginEnabled('media-conversion', true); }
    expect(harness.convert).not.toHaveBeenCalled();
  });
  it('persists output before marking it completed', async () => {
    await runMediaConversion('target');
    expect(harness.persist).toHaveBeenCalledOnce(); expect(state()).toMatchObject({ status: 'completed', resultStorageKey: 'asset:result', resultWidth: 2, resultHeight: 1 });
  });
  it('rejects an additional unavailable input without submitting', async () => {
    harness.state.edges.push({ source: 'not-ready', target: 'target' });
    await expect(runMediaConversion('target')).rejects.toThrow('一个'); expect(harness.convert).not.toHaveBeenCalled();
  });
  it('does not publish an old operation after selection changes', async () => {
    let resolve!: (value: string) => void; harness.resolve.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
    const pending = runMediaConversion('target'); changeConversionOperation('target', 'edge-canny'); resolve('blob:original'); await pending;
    expect(state()).toMatchObject({ operation: 'edge-canny', status: 'idle' }); expect(harness.persist).not.toHaveBeenCalled();
  });
  it('does not publish after deleting the node', async () => {
    let resolve!: (value: string) => void; harness.resolve.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
    const pending = runMediaConversion('target'); harness.state.nodes = harness.state.nodes.filter(node => node.id !== 'target'); harness.listeners.forEach(fn => fn()); resolve('blob:original'); await pending;
    expect(state()).toBeUndefined(); expect(harness.persist).not.toHaveBeenCalled();
  });
  it('drops a result when the same node ID is opened in another project', async () => {
    let resolve!: (value: string) => void; harness.resolve.mockImplementation(() => new Promise<string>(done => { resolve = done; }));
    const pending = runMediaConversion('target'); harness.project.currentProjectId = 'second'; harness.projectListeners.forEach(fn => fn());
    harness.state.nodes[1].data = { preserved: true }; resolve('blob:original'); await pending;
    expect(harness.state.nodes[1].data).toEqual({ preserved: true }); expect(harness.persist).not.toHaveBeenCalled();
  });
});
