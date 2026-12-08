import { describe, expect, it } from 'vitest';
import { normalizeCanvasGraph, useCanvasStore } from '@/stores/canvasStore';
import { type CanvasEdge, type CanvasNode, type CanvasNodeType } from '../domain/canvasNodes';
import type { GenerationHistoryRecord } from '@/features/library/history/history';
import { generatedImageVersions, resolveImageNodeResult } from './imageNodeResult';
import { selectGeneratedImageVersion } from './imageToolbarOperations';

function picture(id: string, type: CanvasNodeType, data: Record<string, unknown> = {}): CanvasNode {
  return { id, type, position: { x: 0, y: 0 }, data: { prompt: '', imageUrl: null, aspectRatio: '1:1', ...data } };
}
function edge(source: string, target: string, generated = false): CanvasEdge {
  return { id: source + '-' + target, source, target, ...(generated ? { data: { provenance: 'generationResult' } } : {}) };
}

describe('AI image preview and tool source', () => {
  const generator = picture('g', 'imageNode');
  const a = picture('a', 'uploadNode', { imageUrl: 'ref.png' });
  const b = picture('b', 'exportImageNode', { imageUrl: 'result.png', generationLastJobId: 'job-B' });
  const all = [generator, a, b];

  it('saves the result relationship and shows the same original after reload and disconnect', () => {
    useCanvasStore.setState({ nodes: all, edges: [edge('a', 'g')] });
    useCanvasStore.getState().addEdge('g', 'b', { provenance: 'generationResult' });
    const saved = JSON.parse(JSON.stringify(useCanvasStore.getState().edges)) as CanvasEdge[];
    const loaded = normalizeCanvasGraph(all, saved);
    expect(resolveImageNodeResult('g', loaded.nodes, loaded.edges)?.data.imageUrl).toBe('result.png');
    expect(resolveImageNodeResult('g', all, [edge('a', 'g')])).toBeNull();
    expect(resolveImageNodeResult('g', all, [edge('g', 'b')])).toBeNull();
    expect(resolveImageNodeResult('b', all, [])?.data.imageUrl).toBe('result.png');
    expect(resolveImageNodeResult('a', all, [])?.data.imageUrl).toBe('ref.png');
  });

  it('uses only ready originals in the newest batch and prefers the primary picture', () => {
    const siblings = [
      picture('c', 'exportImageNode', { batchId: 'new', batchIndex: 2, imageUrl: 'c.png' }),
      picture('d', 'exportImageNode', { batchId: 'new', batchIndex: 0, imageUrl: 'd.png' }),
      picture('e', 'exportImageNode', { batchId: 'new', batchIndex: 1, imageUrl: 'e.png', batchPrimary: true }),
    ];
    const oldTail = picture('late', 'exportImageNode', { imageUrl: 'late.png', generationLastJobId: 'job-B' });
    const nodes = [...all, ...siblings, oldTail];
    const edges = [b, ...siblings, oldTail].map(result => edge('g', result.id, true));
    expect(resolveImageNodeResult('g', nodes, edges)?.id).toBe('e');
    expect(resolveImageNodeResult('g', nodes.filter(n => n.id !== 'e'), edges)?.id).toBe('d');
    const failed = picture('d', 'exportImageNode', { batchId: 'new', generationJobState: 'failed', imageUrl: 'stale.png' });
    const running = picture('c', 'exportImageNode', { batchId: 'new', previewImageUrl: 'thumbnail.png', isGenerating: true });
    expect(resolveImageNodeResult('g', [...all, failed, running, oldTail], edges)).toBeNull();
  });

  it('compares and restores earlier owned results without replacing any original, then follows a new submission', () => {
    const next = picture('new', 'exportImageNode', { imageUrl: 'new.png' });
    const unrelated = picture('other', 'exportImageNode', { imageUrl: 'other.png' });
    const nodes = [...all, next, unrelated];
    const edges = [edge('g', 'b', true), edge('g', 'new', true), edge('g', 'other')];
    useCanvasStore.setState({ nodes, edges });
    const target = { nodeId: 'new', source: 'new.png' };
    expect(generatedImageVersions('g', nodes, edges).ready.map(item => item.id)).toEqual(['b', 'new']);
    expect(() => selectGeneratedImageVersion('g', target, 'other', 'other.png')).toThrow();
    selectGeneratedImageVersion('g', target, 'b', 'result.png');
    const saved = normalizeCanvasGraph(JSON.parse(JSON.stringify(useCanvasStore.getState().nodes)), edges);
    expect(resolveImageNodeResult('g', saved.nodes, saved.edges)?.id).toBe('b');
    expect(resolveImageNodeResult('new', saved.nodes, [])?.data.imageUrl).toBe('new.png');
    expect(resolveImageNodeResult('g', saved.nodes, saved.edges.filter(e => e.target !== 'b'))?.id).toBe('new');
    const later = picture('later', 'exportImageNode', { imageUrl: 'third.png' });
    expect(resolveImageNodeResult('g', [...saved.nodes, later], [...saved.edges, edge('g', later.id, true)])?.id).toBe('later');
  });

  it('requires a live edge and matching saved attribution for unmarked legacy results', () => {
    const records: GenerationHistoryRecord[] = [{ id: 'r', surface: 'canvas', createdAt: 1, modelRef: 'm', prompt: 'p',
      references: [], params: {}, status: 'succeeded', outputs: [], projectId: 'project', nodeId: 'g', jobIds: ['job-B'] }];
    expect(resolveImageNodeResult('g', all, [edge('g', 'b')], records, 'other')).toBeNull();
    expect(resolveImageNodeResult('g', all, [edge('g', 'b')], records, 'project')?.id).toBe('b');
    expect(resolveImageNodeResult('g', all, [], records, 'project')).toBeNull();
    const legacy = picture('g', 'imageNode', { imageUrl: 'old.png', resultNodeId: 'b' });
    expect(resolveImageNodeResult('g', [legacy, b], [edge('g', 'b')])?.id).toBe('b');
    expect(resolveImageNodeResult('g', [legacy, b], [])?.data.imageUrl).toBe('old.png');
    const pending = picture('b', 'exportImageNode', { isGenerating: true, previewImageUrl: 'thumb.png' });
    expect(resolveImageNodeResult('g', [legacy, pending], [edge('g', 'b', true)])?.data.imageUrl).toBe('old.png');
  });
});
