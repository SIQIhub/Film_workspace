import { CANVAS_NODE_TYPES, type CanvasNode, type VideoNodeData } from '../../domain/canvasNodes';
import { ensureAtLeastOneMinEdge, resolveSizeInsideTargetBox } from '../../application/imageNodeSizing';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

/** Signed URL renewal changes playback transport, not the media being edited. */
export function resolveVideoMediaIdentity(data: VideoNodeData): string {
  if (typeof data.storageKey === 'string' && data.storageKey) return data.storageKey;
  const source = data.localVideoUrl || data.videoUrl || '';
  if (!/^https?:\/\//i.test(source)) return source;
  try {
    const url = new URL(source);
    for (const key of Array.from(url.searchParams.keys())) {
      if (/^(x-amz-|x-goog-)/i.test(key) || /^(token|signature|expires|sig|se|sp|sv|sr|st|key-pair-id|policy|OSSAccessKeyId|AWSAccessKeyId)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch { return source; }
}

export interface VideoPlaybackMetadata { width: number; height: number; durationSeconds?: number; hasAudio?: boolean; thumbnailUrl?: string }

/** SIQI fitVideoNodeToSource, retaining host sizing, media fields and manual-size locks. */
export function withVideoPlaybackMetadata(node: CanvasNode, metadata: VideoPlaybackMetadata): CanvasNode {
  if (node.type !== CANVAS_NODE_TYPES.video) return node;
  const patch: Partial<VideoNodeData> = {};
  const { width, height, durationSeconds, hasAudio, thumbnailUrl } = metadata;
  const validSize = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  if (validSize) {
    if (node.data.naturalWidth !== width) patch.naturalWidth = width;
    if (node.data.naturalHeight !== height) patch.naturalHeight = height;
    const ratio = `${width}:${height}`;
    if (node.data.aspectRatio !== ratio) patch.aspectRatio = ratio;
  }
  if (durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
    && (typeof node.data.durationSeconds !== 'number' || Math.abs(node.data.durationSeconds - durationSeconds) > 0.001)) patch.durationSeconds = durationSeconds;
  if (typeof hasAudio === 'boolean' && hasAudio !== node.data.hasAudio) patch.hasAudio = hasAudio;
  if (thumbnailUrl && !node.data.thumbnailUrl) patch.thumbnailUrl = thumbnailUrl;
  let fitted = node;
  const nodeWidth = node.width || node.measured?.width || 384;
  const nodeHeight = node.height || node.measured?.height || 288;
  // Older saved videos did not record manual resizing; only the known placeholder is safe to refit.
  const placeholderSize = Math.abs(nodeWidth - 384) < 1 && Math.abs(nodeHeight - 288) < 1;
  if (validSize && placeholderSize && !node.data.isSizeManuallyAdjusted && !node.data.imagePositionLocked && !node.data.freeResize
    && Math.abs(nodeWidth / nodeHeight - width / height) / (width / height) > 0.02) {
    const size = ensureAtLeastOneMinEdge(resolveSizeInsideTargetBox(`${width}:${height}`, { width: 384, height: 288 }), { minWidth: 256, minHeight: 180 });
    fitted = { ...node, ...size, style: { ...node.style, ...size },
      position: { x: node.position.x + (nodeWidth - size.width) / 2, y: node.position.y + (nodeHeight - size.height) / 2 } };
  }
  return Object.keys(patch).length ? { ...fitted, data: { ...node.data, ...patch } } : fitted;
}

export function updateVideoPlaybackMetadata(nodeId: string, identity: string, metadata: VideoPlaybackMetadata): () => void {
  const projectId = useProjectStore.getState().currentProjectId;
  let unsubscribe: (() => void) | undefined;
  const apply = () => {
    const state = useCanvasStore.getState();
    if (state.dragHistorySnapshot) return;
    unsubscribe?.();
    const node = state.nodes.find(candidate => candidate.id === nodeId);
    if (useProjectStore.getState().currentProjectId !== projectId || !node || node.type !== CANVAS_NODE_TYPES.video
      || resolveVideoMediaIdentity(node.data as VideoNodeData) !== identity) return;
    const next = withVideoPlaybackMetadata(node, metadata);
    // Decoded metadata is an observation, not another user undo step; the host persistence watcher still saves it.
    if (next !== node) useCanvasStore.setState(current => current.revision === state.revision && current.nodes === state.nodes
      ? { nodes: state.nodes.map(candidate => candidate === node ? next : candidate), revision: state.revision + 1, history: state.history }
      : current);
  };
  if (useCanvasStore.getState().dragHistorySnapshot) unsubscribe = useCanvasStore.subscribe(apply);
  else apply();
  return () => unsubscribe?.();
}
