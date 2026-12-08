import { useCanvasStore } from '@/stores/canvasStore';
import { CANVAS_NODE_TYPES, EXPORT_RESULT_NODE_MIN_WIDTH, EXPORT_RESULT_NODE_MIN_HEIGHT } from '@/features/canvas/domain/canvasNodes';
import { resolveMinEdgeFittedSize } from '@/features/canvas/application/imageNodeSizing';
import type { PoseCanvasImage } from '../domain/types';

export function insertPoseImages(images: PoseCanvasImage[], position: { x: number; y: number }) {
  if (!images.length) return [];
  const unique = [...new Map(images.map(image => [`${image.itemId}:${image.imageSha256}`, image])).values()];
  const state = useCanvasStore.getState();
  let x = position.x;
  let y = position.y;
  let rowHeight = 0;
  const inputs = unique.map((image, index) => {
    if (index > 0 && index % 4 === 0) { x = position.x; y += rowHeight + 48; rowHeight = 0; }
    const aspectRatio = `${image.width || 1}:${image.height || 1}`;
    const dimensions = resolveMinEdgeFittedSize(aspectRatio, { minWidth: EXPORT_RESULT_NODE_MIN_WIDTH, minHeight: EXPORT_RESULT_NODE_MIN_HEIGHT });
    const nodePosition = { x, y };
    x += dimensions.width + 48;
    rowHeight = Math.max(rowHeight, dimensions.height);
    return { type: CANVAS_NODE_TYPES.upload, position: nodePosition, dimensions,
      data: { imageUrl: image.source, previewImageUrl: image.thumbnailUrl || null,
        aspectRatio, assetId: image.assetId, displayName: image.name,
        poseLibraryItemId: image.itemId, poseSourceKey: image.sourceKey, poseImageSha256: image.imageSha256, poseAngle: image.angle } };
  });
  const ids = state.addNodesBatch(inputs);
  state.setSelectedNodeIds(ids);
  state.setSelectedNode(ids.length === 1 ? ids[0] : null);
  return ids;
}
