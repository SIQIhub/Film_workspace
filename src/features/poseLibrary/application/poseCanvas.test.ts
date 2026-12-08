import { beforeEach, expect, it } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import type { PoseCanvasImage } from '../domain/types';
import { insertPoseImages } from './poseCanvas';

const pose = (index: number, width: number, height: number): PoseCanvasImage => ({
  itemId: `pose-${index}`, assetId: `asset-${index}`, source: `/pose-${index}.png`, thumbnailUrl: `/thumb-${index}.png`,
  width, height, mimeType: 'image/png', name: `姿势 ${index}`, angle: '正面', sourceKey: 'test', imageSha256: `${index}`,
});

beforeEach(() => useCanvasStore.setState({ nodes: [], edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] } }));

it('lays out mixed portrait and landscape nodes without overlap and selects the inserted set', () => {
  const oldId = useCanvasStore.getState().addNode('uploadNode', { x: -500, y: -500 });
  useCanvasStore.getState().setSelectedNodeIds([oldId]);
  const images = Array.from({ length: 9 }, (_, index) => index % 2 ? pose(index, 100, 300) : pose(index, 500, 100));
  const ids = insertPoseImages(images, { x: 20, y: 30 });
  const state = useCanvasStore.getState();
  const nodes = state.nodes.filter((node) => ids.includes(node.id));
  expect(nodes).toHaveLength(9);
  expect(state.nodes.filter((node) => node.selected).map((node) => node.id)).toEqual(ids);
  expect(state.selectedNodeId).toBeNull();
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]; const aw = Number(a.style?.width); const ah = Number(a.style?.height);
    expect(aw / ah).toBeCloseTo(images[i].width / images[i].height);
    for (const b of nodes.slice(i + 1)) {
      expect(a.position.x + aw <= b.position.x || b.position.x + Number(b.style?.width) <= a.position.x
        || a.position.y + ah <= b.position.y || b.position.y + Number(b.style?.height) <= a.position.y).toBe(true);
    }
  }
  expect(state.undo()).toBe(true);
  expect(useCanvasStore.getState().nodes.map((node) => node.id)).toEqual([oldId]);
  expect(useCanvasStore.getState().redo()).toBe(true);
  expect(useCanvasStore.getState().nodes.filter((node) => ids.includes(node.id))).toHaveLength(9);
});

it('selects a single inserted node and deduplicates the same selected pose', () => {
  const image = pose(1, 100, 200);
  const ids = insertPoseImages([image, image], { x: 0, y: 0 });
  expect(ids).toHaveLength(1);
  expect(useCanvasStore.getState().selectedNodeId).toBe(ids[0]);
  expect(useCanvasStore.getState().nodes[0].selected).toBe(true);
});
