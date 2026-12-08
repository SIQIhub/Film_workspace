import { useCanvasStore } from '@/stores/canvasStore';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasNodeData } from '../domain/canvasNodes';
import { canvasNodeFactory } from './canvasServices';
import catalog from './imageCreativeCatalog.json';

export interface ImageCreativePreset {
  id: string;
  label: string;
  group: string;
  ratio: 'original' | '16:9' | '3:2';
  prompt: string;
}

// The local catalog contains the original SIQI tool instructions, without its CDN assets or UI.
export const IMAGE_CREATIVE_PRESETS: readonly ImageCreativePreset[] = catalog.presets.map(item => ({
  ...item, ratio: item.ratio === '16:9' || item.ratio === '3:2' ? item.ratio : 'original',
}));
export const IMAGE_STYLES: readonly { id: string; label: string; prompt: string }[] = catalog.styles;

function referenceEdge(source: string, target: string) {
  return { id: crypto.randomUUID(), type: 'disconnectableEdge', source, target, sourceHandle: 'source', targetHandle: 'target' };
}

/** Commit derived nodes and all their references together so undo never leaves an orphan. */
export function commitImageChildren(sourceId: string, children: CanvasNode[], focusId: string,
  extraReferences: { source: string; target: string }[] = [], directChildren = children) {
  const graph = useCanvasStore.getState();
  if (!graph.nodes.some(node => node.id === sourceId)) throw new Error('原图节点已移除');
  const edges = [...directChildren.map(child => referenceEdge(sourceId, child.id)), ...extraReferences.map(ref => referenceEdge(ref.source, ref.target))];
  const result = graph.commitGraphTransaction({
    expectedRevision: graph.revision,
    nodes: [...graph.nodes.map(node => node.selected ? { ...node, selected: false } : node),
      ...children.map(node => ({ ...node, selected: node.id === focusId }))],
    edges: [...graph.edges, ...edges], selectedNodeId: focusId,
  });
  if (result === null) throw new Error('画布已更新，请重新选择原图');
}

export function createImageToolDraft(sourceId: string, data: Partial<CanvasNodeData>, guide?: { imageUrl: string; aspectRatio: string; displayName?: string }) {
  const state = useCanvasStore.getState();
  const [position, guidePosition] = state.findNodePositions(sourceId, guide ? 2 : 1, 384, 288);
  const draft = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, position, data);
  if (guide) {
    const guideNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload, guidePosition, { ...guide, displayName: guide.displayName ?? '编辑标注参考' });
    commitImageChildren(sourceId, [draft, guideNode], draft.id, [{ source: guideNode.id, target: draft.id }]);
  } else {
    commitImageChildren(sourceId, [draft], draft.id);
  }
  return draft.id;
}

export function createImagePresetDraft(sourceNodeId: string, preset: ImageCreativePreset): string {
  return createImageToolDraft(sourceNodeId, { displayName: preset.label, imageCreativePresetId: preset.id, prompt: '' });
}
