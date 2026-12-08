import { getBezierPath, type ConnectionLineComponentProps } from '@xyflow/react';
import type { CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { CanvasConnectionPulse } from './CanvasConnectionPulse';
import { getFrameSideX, joinEdgeToFrames } from './edgeFrameEndpoints';

type WireEndpoints = Pick<ConnectionLineComponentProps,
  'fromNode' | 'fromX' | 'fromY' | 'fromPosition' | 'toX' | 'toY' | 'toPosition' | 'toNode' | 'connectionStatus'>;

export function getCanvasConnectionPreviewPath({
  fromNode,
  fromX,
  fromY,
  fromPosition,
  toX,
  toY,
  toPosition,
  toNode,
  connectionStatus,
}: WireEndpoints) {
  const [curve] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    sourcePosition: fromPosition,
    targetX: toX,
    targetY: toY,
    targetPosition: toPosition,
  });
  return joinEdgeToFrames(curve, {
    handleX: fromX,
    frameX: getFrameSideX(fromNode, fromPosition, fromX),
    y: fromY,
  }, {
    handleX: toX,
    frameX: connectionStatus === 'valid' ? getFrameSideX(toNode ?? undefined, toPosition, toX) : toX,
    y: toY,
  });
}

export function CanvasConnectionPreview(props: ConnectionLineComponentProps<CanvasNode>) {
  return <CanvasConnectionPreviewStroke path={getCanvasConnectionPreviewPath(props)} connectionStatus={props.connectionStatus} />;
}

export function CanvasConnectionPreviewStroke({ path, connectionStatus }: { path: string; connectionStatus?: WireEndpoints['connectionStatus'] }) {
  return (
    <g className="canvas-wire-preview" data-status={connectionStatus ?? undefined}>
      <path className="canvas-wire-preview__line" d={path} />
      {connectionStatus !== 'invalid' && (
        <g className="canvas-wire-preview__glint canvas-wire-light">
          <CanvasConnectionPulse path={path} sweepDuration={1.55} />
        </g>
      )}
    </g>
  );
}
