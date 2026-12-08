import { Position, type InternalNode } from '@xyflow/react';

export function getFrameSideX(node: InternalNode | undefined, position: Position | undefined, handleX: number): number {
  if (!node) return handleX;
  const left = node.internals.positionAbsolute.x;
  if (position === Position.Left) return Math.max(left, handleX);
  const width = node.measured.width ?? node.width ?? node.initialWidth;
  if (position === Position.Right && width !== undefined) return Math.min(left + width, handleX);
  return handleX;
}

export function joinEdgeToFrames(
  path: string,
  source: { handleX: number; frameX: number; y: number },
  target: { handleX: number; frameX: number; y: number },
): string {
  // Keep the curve through the floating handles and draw one uninterrupted stroke to both cards.
  const start = source.frameX === source.handleX ? path : `M${source.frameX},${source.y} L${path.slice(1)}`;
  return target.frameX === target.handleX ? start : `${start} L${target.frameX},${target.y}`;
}
