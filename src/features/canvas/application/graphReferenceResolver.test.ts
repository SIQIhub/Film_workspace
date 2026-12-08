import { expect, it } from 'vitest';
import { CANVAS_NODE_TYPES, type CanvasEdge, type CanvasNode, type VideoNodeData } from '../domain/canvasNodes';
import { nodeCanStartManualConnection } from '../domain/nodeRegistry';
import { explainConnection } from './canvasConnectionRules';
import { collectInputReferences } from './graphReferenceResolver';
import { planNodeReferenceRemoval } from './removeNodeReference';

function generator(id: string): CanvasNode {
  return { id, type: CANVAS_NODE_TYPES.aiVideo, position: { x: 0, y: 0 }, data: { prompt: '' } };
}

function video(id: string, data: Partial<VideoNodeData>): CanvasNode {
  return { id, type: CANVAS_NODE_TYPES.video, position: { x: 0, y: 0 }, data: { videoUrl: null, aspectRatio: '16:9', ...data } };
}

function link(source: string, target: string): CanvasEdge {
  return { id: `${source}-${target}`, source, target };
}

it('shares the newest usable video through the generator port and retains result lineage on disconnect', () => {
  const source = generator('upstream');
  const consumer = generator('consumer');
  const referenceEdge = link(source.id, consumer.id);
  const firstLineage = link(source.id, 'first');
  const secondLineage = link(source.id, 'second');
  const failedLineage = link(source.id, 'failed');
  const failed = video('failed', { videoUrl: '/stale.mp4', generationJobState: 'failed' });
  const first = video('first', { videoUrl: '/first.mp4' });
  const pending = video('second', { videoUrl: '/placeholder.mp4', isGenerating: true });
  const ready = video('second', { videoUrl: '/second.mp4', localVideoUrl: '/local-second.mp4', generationJobState: 'succeeded' });
  const edges = [referenceEdge, firstLineage, secondLineage, failedLineage];

  expect(nodeCanStartManualConnection(source.type)).toBe(true);
  expect(explainConnection(source, consumer).ok).toBe(true);
  expect(collectInputReferences(consumer.id, [source, consumer], [referenceEdge])).toEqual([]);
  expect(collectInputReferences(consumer.id, [source, consumer, pending, failed], edges)).toEqual([]);
  expect(collectInputReferences(consumer.id, [source, consumer, first, pending, failed], edges)).toMatchObject([
    { kind: 'video', sourceNodeId: first.id, videoUrl: '/first.mp4' },
  ]);

  const nodes = [source, consumer, first, ready, failed];
  const direct = link(ready.id, consumer.id);
  const aliasedEdges = [...edges, direct];
  const references = collectInputReferences(consumer.id, nodes, aliasedEdges);
  expect(references).toMatchObject([{ kind: 'video', sourceNodeId: ready.id, videoUrl: '/local-second.mp4', token: '@视频1' }]);
  const removal = planNodeReferenceRemoval({ nodeId: consumer.id, reference: references[0], nodes, edges: aliasedEdges, prompt: '镜头 @视频1' });
  expect(removal?.edges).toEqual([firstLineage, secondLineage, failedLineage]);
  expect(removal?.nodes.find(node => node.id === ready.id)).toBe(ready);
});
