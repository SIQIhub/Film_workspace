import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';

export interface MediaKitScene { videoUrl: string; label: string; startSeconds: number; endSeconds: number }
export function readMediaKitScenes(value: unknown): MediaKitScene[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is MediaKitScene => item && typeof item.videoUrl === 'string' && typeof item.label === 'string'
    && Number.isFinite(item.startSeconds) && Number.isFinite(item.endSeconds));
}
export function addMediaKitScenes(reportId: string, indices: number[]): void {
  const state = useCanvasStore.getState();
  const report = state.nodes.find(node => node.id === reportId);
  if (!report || report.data.mediaKitTool !== 'segment-scenes' || report.data.isGenerating || report.data.enabled === false || report.draggable === false) throw new Error('场景报告已改变或不可用');
  const scenes = readMediaKitScenes(report.data.mediaKitScenes);
  const wanted = [...new Set(indices)].sort((a, b) => a - b);
  if (wanted.some(index => !Number.isInteger(index) || !scenes[index])) throw new Error('所选片段不存在');
  const nodes = [...state.nodes], edges = [...state.edges];
  for (const index of wanted) {
    if (nodes.some(node => node.data.mediaKitSceneReportId === reportId && node.data.mediaKitSceneIndex === index)) continue;
    const scene = scenes[index];
    const node = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, { x: report.position.x + (report.width || 760) + 80, y: report.position.y + index * 260 }, {
      displayName: scene.label, videoUrl: scene.videoUrl, localVideoUrl: scene.videoUrl, durationSeconds: scene.endSeconds - scene.startSeconds,
      mediaKitSceneReportId: reportId, mediaKitSceneIndex: index, mediaKitSceneStartSeconds: scene.startSeconds, mediaKitSceneEndSeconds: scene.endSeconds,
    });
    nodes.push(node); edges.push({ id: crypto.randomUUID(), source: reportId, target: node.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' });
  }
  if (nodes.length === state.nodes.length) return;
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges, selectedNodeId: reportId }) === null) throw new Error('画布已改变，请重试');
  const updated = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(updated.nodes, updated.edges, updated.currentViewport, updated.history);
}
