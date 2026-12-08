import { memo, useMemo, useRef, useState, useEffect, useLayoutEffect, type PointerEvent } from 'react';
import { Scissors } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Position,
  type EdgeProps,
  useReactFlow,
} from '@xyflow/react';

import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import {
  EMPTY_CANVAS_GEOMETRY_INDEX,
  getSharedCanvasGeometryIndex,
  getSharedCanvasNodeIndex,
} from '@/features/canvas/application/canvasGraphIndex';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useCanvasUiStore } from '../state/canvasUiStore';
import { filterBatchCellConnections, parseBatchCellHandle } from '../siqi/batch/canvas-batch-references';
import { sourceBatchNode } from '../siqi/batch/hostGraph';
import { CanvasConnectionPulse } from './CanvasConnectionPulse';
import { getFrameSideX, joinEdgeToFrames } from './edgeFrameEndpoints';
import { buildOrthogonalRoute } from './edgeRouting';

function closestPointOnWire(path: SVGPathElement, pointer: { x: number; y: number }) {
  const length = path.getTotalLength();
  let closest = path.getPointAtLength(0);
  let closestOffset = 0;
  let bestDistance = Infinity;
  function sample(offset: number) {
    const point = path.getPointAtLength(offset);
    const distance = (point.x - pointer.x) ** 2 + (point.y - pointer.y) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      closestOffset = offset;
      closest = point;
    }
  }
  const stride = length / 32;
  for (let i = 0; i <= 32; i++) sample(i * stride);
  for (let step = stride / 2; step > 0.05; step /= 2) {
    const center = closestOffset;
    sample(Math.max(0, center - step));
    sample(Math.min(length, center + step));
  }
  return { x: closest.x, y: closest.y };
}

export const DisconnectableEdge = memo(function DisconnectableEdge(props: EdgeProps) {
  const {
    id,
    source,
    target,
    selected,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    targetHandleId,
    markerEnd,
    style,
  } = props;
  const deleteEdge = useCanvasStore((state) => state.deleteEdge);
  const batchTarget = useCanvasStore((state) => {
    const node = getSharedCanvasNodeIndex(state.nodes).get(target);
    return node?.type === CANVAS_NODE_TYPES.batchTable ? node : undefined;
  });
  const batchScroll = useCanvasUiStore((state) => state.batchScrolls[target]);
  const batchCellVisible = !batchTarget || !parseBatchCellHandle(targetHandleId ?? undefined) || filterBatchCellConnections([{
    connection: { id, fromNodeId: source, toNodeId: target, toHandleId: targetHandleId ?? undefined },
    to: sourceBatchNode(batchTarget),
  }], batchScroll ? { [target]: batchScroll } : {}, selected ? id : null).length > 0;
  const endpointFocused = useCanvasStore(({ selectedNodeId }) => (
    selectedNodeId === source || selectedNodeId === target
  ));
  const { t } = useTranslation();
  const { getInternalNode, screenToFlowPosition } = useReactFlow();
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const [touchSelection, setTouchSelection] = useState(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  const pointer = useRef({ x: 0, y: 0 });
  const hitPath = useRef<SVGPathElement>(null);
  const cutButton = useRef<HTMLButtonElement>(null);
  const renderedPaths = useRef<NodeListOf<SVGPathElement> | null>(null);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const canvasEdgeRoutingMode = useSettingsStore((state) => state.canvasEdgeRoutingMode);
  const geometryIndex = useCanvasStore((state) => (
    canvasEdgeRoutingMode === 'smartOrthogonal'
      ? getSharedCanvasGeometryIndex(state.nodes)
      : EMPTY_CANVAS_GEOMETRY_INDEX
  ));
  const isProcessingEdge = useCanvasStore((state) => {
    const edge = state.edges.find((entry) => entry.id === id);
    if (edge?.data?.provenance === 'process') return true;

    const nodeIndex = getSharedCanvasNodeIndex(state.nodes);
    const sourceNode = nodeIndex.get(source);
    const targetNode = nodeIndex.get(target);

    if (!sourceNode || !targetNode || targetNode.type !== CANVAS_NODE_TYPES.exportImage) {
      return false;
    }

    const isSupportedSource =
      sourceNode.type === CANVAS_NODE_TYPES.storyboardGen ||
      sourceNode.type === CANVAS_NODE_TYPES.imageEdit;
    if (!isSupportedSource) {
      return false;
    }

    return (targetNode.data as { isGenerating?: boolean } | undefined)?.isGenerating === true;
  });

  const { edgePath: routedPath, labelX, labelY } = useMemo(() => {
    if (canvasEdgeRoutingMode === 'spline') {
      const [path, nextLabelX, nextLabelY] = getBezierPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
      });
      return {
        edgePath: path,
        labelX: nextLabelX,
        labelY: nextLabelY,
      };
    }

    const route = buildOrthogonalRoute({
      sourceId: source,
      targetId: target,
      sourceX,
      sourceY,
      sourcePosition: sourcePosition ?? Position.Right,
      targetX,
      targetY,
      targetPosition: targetPosition ?? Position.Left,
      geometryIndex,
      smartAvoidance: canvasEdgeRoutingMode === 'smartOrthogonal',
    });
    return {
      edgePath: route.path,
      labelX: route.labelX,
      labelY: route.labelY,
    };
  }, [
    canvasEdgeRoutingMode,
    geometryIndex,
    source,
    sourcePosition,
    sourceX,
    sourceY,
    target,
    targetPosition,
    targetX,
    targetY,
  ]);
  const edgePath = joinEdgeToFrames(routedPath, {
    handleX: sourceX,
    frameX: getFrameSideX(getInternalNode(source), sourcePosition, sourceX),
    y: sourceY,
  }, {
    handleX: targetX,
    frameX: batchTarget ? targetX : getFrameSideX(getInternalNode(target), targetPosition, targetX),
    y: targetY,
  });

  const geometry = useRef<{ edgePath: string; labelX: number; labelY: number } | null>(null);
  if (geometry.current === null) geometry.current = { edgePath, labelX, labelY };
  const committedGeometry = geometry.current;
  // React owns artwork, metadata and interactions; the layout effect updates coordinates on drag.
  // Reusing this element avoids rebuilding every edge subtree for every node-drag coordinate update.
  const artwork = useMemo(() => {
    function showCut() {
      hoverTimer.current = undefined;
      if (!hitPath.current) return;
      const flowPoint = screenToFlowPosition(pointer.current, { snapToGrid: false });
      setHoverPoint(closestPointOnWire(hitPath.current, flowPoint));
    }
    function trackHover(event: PointerEvent<SVGPathElement>) {
      if (event.buttons || event.pointerType === 'touch' || props.deletable === false) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      if (hoverPoint) showCut();
      else if (hoverTimer.current === undefined) hoverTimer.current = window.setTimeout(showCut, 1000);
    }
    function stopHover(event: PointerEvent) {
      const next = event.relatedTarget;
      if (next instanceof Node && (cutButton.current?.contains(next) || next === hitPath.current)) return;
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = undefined;
      setHoverPoint(null);
    }
    return (
      <>
        <BaseEdge
          id={id}
          path={committedGeometry.edgePath}
          markerEnd={markerEnd}
          interactionWidth={0}
          className={isProcessingEdge ? 'canvas-edge__base is-processing' : 'canvas-edge__base'}
          style={style}
          data-cut-visible={hoverPoint ? '' : undefined}
        />
        {isProcessingEdge ? (
          <path d={committedGeometry.edgePath} fill="none" className="canvas-edge__flow is-active" />
        ) : endpointFocused && !selected && (
          <g className="canvas-edge__flow canvas-wire-light" data-endpoint-focus="">
            <CanvasConnectionPulse path={committedGeometry.edgePath} />
          </g>
        )}
        <path
          ref={hitPath}
          d={committedGeometry.edgePath}
          fill="none"
          stroke="transparent"
          vectorEffect="non-scaling-stroke"
          strokeWidth={22}
          className="canvas-edge__hit"
          onPointerEnter={trackHover}
          onPointerMove={trackHover}
          onPointerLeave={stopHover}
          onPointerCancel={stopHover}
          onPointerDown={(event) => setTouchSelection(event.pointerType === 'touch')}
        />
        {(hoverPoint || (selected && touchSelection)) && props.deletable !== false && (
          <EdgeLabelRenderer>
            <button
              type="button"
              ref={cutButton}
              className="nodrag nopan canvas-edge__cut"
              style={{ transform: `translate(-50%, -50%) translate(${hoverPoint?.x ?? committedGeometry.labelX}px, ${hoverPoint?.y ?? committedGeometry.labelY}px) scale(var(--canvas-handle-scale, 1))` }}
              onPointerLeave={stopHover}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); deleteEdge(id); }}
              title={t('rework.canvas.disconnect')}
              aria-label={t('rework.canvas.disconnect')}
            >
              <Scissors className="h-3.5 w-3.5" />
            </button>
          </EdgeLabelRenderer>
        )}
      </>
    );
  }, [committedGeometry, deleteEdge, endpointFocused, hoverPoint, id, isProcessingEdge, markerEnd, props.deletable, screenToFlowPosition, selected, style, t, touchSelection]);

  useLayoutEffect(() => {
    renderedPaths.current = hitPath.current?.parentElement?.querySelectorAll<SVGPathElement>(
      '.react-flow__edge-path, .react-flow__edge-interaction, path.canvas-edge__flow, .canvas-wire-light path, .canvas-edge__hit',
    ) ?? null;
    return () => { renderedPaths.current = null; };
  }, [artwork, batchCellVisible]);

  useLayoutEffect(() => {
    committedGeometry.edgePath = edgePath;
    committedGeometry.labelX = labelX;
    committedGeometry.labelY = labelY;
    if (renderedPaths.current) for (const path of renderedPaths.current) path.setAttribute('d', edgePath);
    if (cutButton.current && !hoverPoint) {
      cutButton.current.style.transform = `translate(-50%, -50%) translate(${labelX}px, ${labelY}px) scale(var(--canvas-handle-scale, 1))`;
    }
  }, [artwork, batchCellVisible, committedGeometry, edgePath, hoverPoint, labelX, labelY]);

  return batchCellVisible ? artwork : null;
});
