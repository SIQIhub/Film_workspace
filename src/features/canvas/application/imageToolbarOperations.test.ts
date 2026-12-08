import { afterEach, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import * as imageData from './imageData';
import { acquireGenerationSubmitLock, generationSubmitLockKey } from './generationSubmitLock';
import type { CanvasEdge, CanvasNode, CanvasNodeType } from '../domain/canvasNodes';
import { createReversePromptDraft, failedImageSlots, imageVersions, replaceNodeImage, requireImageTarget, restoreImageVersion, setImageNodeLocked } from './imageToolbarOperations';

const original = useCanvasStore.getState();
afterEach(() => { useCanvasStore.setState(original, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const node = (id: string, type: CanvasNodeType, data: Record<string, unknown>): CanvasNode => ({
  id, type, data: { displayName: id, imageUrl: null, aspectRatio: '1:1', prompt: '', ...data }, position: { x: 0, y: 0 },
});
const edge = (source: string, target: string, owned = false): CanvasEdge => ({ id: source + '-' + target, source, target, data: owned ? { provenance: 'generationResult' } : {} });

it('keeps the image owner separate from the node being locked and rejects disconnection or replacement', () => {
  const a = node('A', 'uploadNode', { imageUrl: 'reference' }), generator = node('gen', 'imageNode', {});
  const b = node('B', 'exportImageNode', { imageUrl: 'original',
    imageVersions: [{ imageUrl: 'upload', previewImageUrl: null, aspectRatio: '1:1' },
      { imageUrl: 'upload', previewImageUrl: 'upload-thumb', aspectRatio: '1:1', sourcePrompt: '保存的说明' }],
    mediaVersions: [{ id: 'generated', url: 'prior', previewImageUrl: 'prior-thumb', aspectRatio: '3:2', createdAt: 12 }],
  });
  const edges = [edge('A', 'gen'), edge('gen', 'B', true)];
  useCanvasStore.setState({ nodes: [a, generator, b], edges });
  const target = { nodeId: 'B', source: 'original' };
  expect(imageVersions(b)[0]).toMatchObject({ imageUrl: 'upload', previewImageUrl: 'upload-thumb', sourcePrompt: '保存的说明' });
  expect(requireImageTarget('gen', target).id).toBe('B');
  setImageNodeLocked('gen', true);
  expect(useCanvasStore.getState().nodes.find(n => n.id === 'gen')?.draggable).toBe(false);
  expect(useCanvasStore.getState().nodes.find(n => n.id === 'B')?.draggable).not.toBe(false);
  useCanvasStore.setState({ edges: [edges[0]] });
  expect(() => requireImageTarget('gen', target)).toThrow();
  useCanvasStore.setState({ edges });
  restoreImageVersion('gen', target, imageVersions(b)[1]);
  expect(() => requireImageTarget('gen', target)).toThrow();
  const restored = requireImageTarget('gen', { ...target, source: 'prior' });
  expect(restored.data).toMatchObject({ imageUrl: 'prior', previewImageUrl: 'prior-thumb', aspectRatio: '3:2' });
  expect(imageVersions(restored).map(version => version.imageUrl)).toEqual(['upload', 'prior', 'original']);
  expect(useCanvasStore.getState().nodes.find(n => n.id === 'A')?.data.imageUrl).toBe('reference');
});

it('creates an editable reverse-prompt workflow from the original and a separate instruction node', () => {
  const image = node('B', 'exportImageNode', { imageUrl: 'result.png' });
  useCanvasStore.setState({ nodes: [image], edges: [] });
  createReversePromptDraft('B', { nodeId: 'B', source: 'result.png' });
  const graph = useCanvasStore.getState();
  const instruction = graph.nodes.find(n => n.type === 'textAnnotationNode');
  const generator = graph.nodes.find(n => n.type === 'aiTextNode');
  expect(instruction?.data.content).toBeTruthy();
  expect(graph.selectedNodeId).toBe(generator?.id);
  expect(graph.edges.map(e => [e.source, e.target])).toEqual([['B', generator?.id], [instruction?.id, generator?.id]]);
});

it('only offers failed slots from the latest finished batch, excluding successes, moderation and unrelated results', () => {
  const generator = node('gen', 'imageNode', {});
  const output = (id: string, batchId: string, data: Record<string, unknown>) => node(id, 'exportImageNode', { batchId, ...data });
  const failed = output('fail', 'new', { generationError: '提交失败' });
  const nodes = [generator, output('old', 'old', { generationError: '网络中断' }), failed,
    output('ok', 'new', { imageUrl: 'ok.png' }), output('policy', 'new', { generationError: 'input_moderation' }), output('unrelated', 'other', { generationError: '连接超时' })];
  const edges = nodes.slice(1).map(n => edge('gen', n.id, n.id !== 'unrelated'));
  expect(failedImageSlots('gen', nodes, edges).map(n => n.id)).toEqual(['fail']);
  expect(failedImageSlots('gen', [...nodes, output('working', 'new', { isGenerating: true })], [...edges, edge('gen', 'working', true)])).toEqual([]);
});

function chooseImage(anchorId: string, target?: { nodeId: string; source: string }) {
  const selectedFile = { name: 'local.png' } as File;
  let finish!: (image: imageData.PreparedNodeImage) => void;
  vi.spyOn(imageData, 'prepareNodeImageFromFile').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const input = { files: [selectedFile], onchange: null as (() => void) | null, click() { this.onchange?.(); } };
  vi.stubGlobal('document', { createElement: () => input });
  const result = replaceNodeImage(anchorId, target);
  return { result, finish: () => finish({ imageUrl: 'uploaded', previewImageUrl: 'thumb', aspectRatio: '3:2' }) };
}

it('makes an uploaded original immediately usable on an old failed generator and preserves its prompt and input', async () => {
  const generator = node('gen', 'imageNode', {
    prompt: 'keep prompt', isGenerating: true, generationError: 'failed', generationFailure: { reason: 'failure' },
    generationJobState: 'failed', generationJobId: 'finished', generationReferenceFailure: { sourceNodeId: 'A' },
  });
  const incoming = edge('A', 'gen');
  useCanvasStore.setState({ nodes: [generator, node('A', 'uploadNode', { imageUrl: 'input' })], edges: [incoming] });
  const upload = chooseImage('gen');
  upload.finish();
  await upload.result;
  const owner = requireImageTarget('gen', { nodeId: 'gen', source: 'uploaded' });
  expect(owner.data).toMatchObject({ prompt: 'keep prompt', previewImageUrl: 'thumb', aspectRatio: '3:2', sourceFileName: 'local.png',
    isGenerating: false, generationError: null, generationFailure: null, generationReferenceFailure: null, generationJobId: null });
  expect(owner.data.generationJobState).toBeUndefined();
  expect(useCanvasStore.getState().edges).toEqual([incoming]);
});

it('preserves a pending submission while a file is being decoded, even before the first result node exists', async () => {
  useCanvasStore.setState({ nodes: [node('gen', 'imageNode', {})], edges: [] });
  const upload = chooseImage('gen');
  const release = acquireGenerationSubmitLock(generationSubmitLockKey('gen', 'generation-service'))!;
  try {
    upload.finish();
    await expect(upload.result).rejects.toThrow('正在提交');
    expect(useCanvasStore.getState().nodes[0].data.imageUrl).toBeNull();
  } finally { release(); }
});

it('refuses an upload when an owned result begins generating during file decoding', async () => {
  useCanvasStore.setState({ nodes: [node('gen', 'imageNode', {})], edges: [] });
  const upload = chooseImage('gen');
  useCanvasStore.setState({ nodes: [...useCanvasStore.getState().nodes, node('B', 'exportImageNode', { isGenerating: true })], edges: [edge('gen', 'B', true)] });
  upload.finish();
  await expect(upload.result).rejects.toThrow('正在生成');
  expect(useCanvasStore.getState().nodes[1].data.isGenerating).toBe(true);
  expect(useCanvasStore.getState().nodes[0].data.imageUrl).toBeNull();
});

it('replaces the bound output and keeps legacy job-based ownership and its previous original', async () => {
  const gen = node('gen', 'imageNode', { generationLastJobId: 'historic' });
  const b = node('B', 'exportImageNode', { imageUrl: 'old', generationJobId: 'historic', generationJobState: 'succeeded' });
  useCanvasStore.setState({ nodes: [gen, b], edges: [edge('gen', 'B')] });
  const upload = chooseImage('gen', { nodeId: 'B', source: 'old' });
  upload.finish();
  await upload.result;
  const owner = requireImageTarget('gen', { nodeId: 'B', source: 'uploaded' });
  expect(imageVersions(owner).map(item => item.imageUrl)).toEqual(['old']);
  expect(useCanvasStore.getState().nodes[0].data.imageUrl).toBeNull();
});
