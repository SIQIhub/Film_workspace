import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasEdge } from '../domain/canvasNodes';
import { canvasNodeFactory } from './canvasServices';
import { generatedVideoVersions } from './videoNodeResult';
import { requireVideoTarget, type VideoActionTarget } from './videoToolbarOperations';

function requireVersion(target: VideoActionTarget, versionId: string, original: string, editing: boolean) {
  requireVideoTarget(target);
  const state = useCanvasStore.getState();
  const anchor = state.nodes.find(node => node.id === target.anchorId);
  const versions = generatedVideoVersions(target.anchorId, state.nodes, state.edges);
  const version = versions.ready.find(node => node.id === versionId);
  if (!anchor || !version || (version.data.localVideoUrl || version.data.videoUrl) !== original) throw new Error('视频版本已改变或移除，请重新选择');
  if (editing) {
    if (anchor.data.imagePositionLocked || anchor.draggable === false) throw new Error('请先解锁节点');
    if (anchor.data.isGenerating || versions.latest?.data.isGenerating || anchor.data.fileUpload) throw new Error('请等待视频生成或上传结束');
  }
  return { state, anchor, version, versions };
}

function commitVersionGraph(nodes: CanvasNode[], edges: CanvasEdge[], selectedNodeId: string | null) {
  const state = useCanvasStore.getState();
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges, selectedNodeId }) === null) throw new Error('画布已更新，请重试');
  const next = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(next.nodes, next.edges, next.currentViewport, next.history);
}

export function adoptVideoVersion(target: VideoActionTarget, versionId: string, original: string) {
  const { state, versions } = requireVersion(target, versionId, original, true);
  commitVersionGraph(state.nodes.map(node => node.id === target.anchorId ? { ...node, data: { ...node.data,
    videoVersionSelection: { latestResultId: versions.latestResultId || '', resultId: versionId },
  } } : node), state.edges, state.selectedNodeId);
}

/** Match image history: remove the entry without deleting shared media or connected result nodes. */
export function deleteVideoVersion(target: VideoActionTarget, versionId: string, original: string) {
  const { state, anchor } = requireVersion(target, versionId, original, true);
  if (target.sourceId === versionId) throw new Error('当前版本不能删除');
  const hidden = Array.isArray(anchor.data.hiddenVideoVersionIds) ? anchor.data.hiddenVideoVersionIds : [];
  commitVersionGraph(state.nodes.map(node => node.id === anchor.id ? { ...node, data: { ...node.data,
    hiddenVideoVersionIds: [...hidden, versionId],
  } } : node), state.edges, state.selectedNodeId);
}

export function extractVideoVersion(target: VideoActionTarget, versionId: string, original: string) {
  const { state, anchor, version, versions } = requireVersion(target, versionId, original, false);
  const data = version.data;
  const child = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, state.findNodePosition(version.id, 384, 288), {
    videoUrl: data.videoUrl, localVideoUrl: data.localVideoUrl, thumbnailUrl: data.thumbnailUrl,
    aspectRatio: data.aspectRatio, durationSeconds: data.durationSeconds, naturalWidth: data.naturalWidth, naturalHeight: data.naturalHeight,
    sourcePrompt: data.sourcePrompt, subtitleEntries: structuredClone(data.subtitleEntries), subtitleStyle: structuredClone(data.subtitleStyle),
    displayName: `${anchor.data.displayName || '视频'} · V${versions.ready.findIndex(item => item.id === versionId) + 1}`,
  });
  commitVersionGraph([...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), { ...child, selected: true }], state.edges, child.id);
  return child.id;
}
