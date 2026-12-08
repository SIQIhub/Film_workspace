import { useCallback, useEffect, useRef } from 'react';
import {
  Position,
  useReactFlow,
  useStoreApi,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type OnConnectStartParams,
} from '@xyflow/react';

import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { explainConnection as explainNodeConnection, type ConnectionExplanation } from '@/features/canvas/application/canvasConnectionRules';
import { clearBrowserTextSelection } from '@/features/canvas/application/textSelection';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { isAiVideoNode, isGroupNode, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import {
  getConnectMenuNodeTypes,
  getNodeDefinition,
  nodeCanStartManualConnection,
} from '@/features/canvas/domain/nodeRegistry';
import { getCanvasConnectionPreviewPath } from '@/features/canvas/edges/CanvasConnectionPreview';
import { useCanvasUiStore, type FlowPoint, type PendingConnection } from '@/features/canvas/state/canvasUiStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { getNodeIdFromTarget } from './domTargets';
import { appendSourceTextToTextNode } from './nodeCreation';

function absoluteNodePosition(node: CanvasNode, byId: ReadonlyMap<string, CanvasNode>): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  const seen = new Set<string>([node.id]);
  let parentId = node.parentId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

function sortNodesSpatially(list: readonly CanvasNode[], byId: ReadonlyMap<string, CanvasNode>): CanvasNode[] {
  return [...list].sort((a, b) => {
    const pa = absoluteNodePosition(a, byId);
    const pb = absoluteNodePosition(b, byId);
    return Math.abs(pa.y - pb.y) > 48 ? pa.y - pb.y : pa.x - pb.x;
  });
}

/**
 * Expand plain groups into their spatially ordered member nodes so dragging from a group
 * or multi-selection connects each member directly to the target (never the outer group box).
 */
export function expandConnectableSourceIds(anchorIds: readonly string[], nodes: readonly CanvasNode[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result: string[] = [];
  const seen = new Set<string>();
  const visit = (nodeId: string) => {
    if (seen.has(nodeId)) return;
    seen.add(nodeId);
    const node = byId.get(nodeId);
    if (!node) return;
    if (isGroupNode(node) && resolveContainerKind(node) === 'group') {
      const members = sortNodesSpatially(
        nodes.filter((child) => child.parentId === node.id),
        byId,
      );
      if (members.length > 0) {
        for (const member of members) visit(member.id);
        return;
      }
    }
    result.push(node.id);
  };
  for (const id of anchorIds) visit(id);
  return result;
}

function resolveBatchConnectSourceIds(anchorId: string, nodes: readonly CanvasNode[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const selected = nodes.filter((node) => node.selected);
  const rawAnchors = selected.length > 1 && selected.some((node) => node.id === anchorId)
    ? sortNodesSpatially(selected, byId).map((node) => node.id)
    : [anchorId];
  return expandConnectableSourceIds(rawAnchors, nodes);
}

const PORT_SNAP_RADIUS_PX = 26;

function clientPointOf(event: MouseEvent | TouchEvent): FlowPoint | null {
  if ('clientX' in event) return { x: event.clientX, y: event.clientY };
  const touch = event.changedTouches[0] ?? event.touches[0];
  return touch ? { x: touch.clientX, y: touch.clientY } : null;
}

function canStartFrom(nodeId: string | null | undefined): boolean {
  if (!nodeId) return false;
  const { nodes } = useCanvasStore.getState();
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return false;
  if (isGroupNode(node)) {
    return resolveContainerKind(node) !== 'group' || nodes.some((child) => child.parentId === node.id);
  }
  return nodeCanStartManualConnection(node.type);
}

/**
 * Connections: every user edge goes through the `edge.connect` command (validation, undo,
 * Agent parity). Dropping anywhere on a compatible node's card connects; dropping on empty
 * canvas opens the add-node menu pre-wired to the dragged handle.
 */
export function useCanvasConnections(scheduleCanvasPersist: (delayMs?: number) => void) {
  const reactFlow = useReactFlow<CanvasNode>();
  const flowStore = useStoreApi();
  const startRef = useRef<PendingConnection | null>(null);
  const stopHoverRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopHoverRef.current?.(), []);

  const preparePointerDown = useCallback(({ target }: Pick<PointerEvent, 'target'>) => {
    if (!(target instanceof Element) || !target.closest('.react-flow__handle')) return;
    // React Flow measures snap distance in canvas units and reads the radius at drag start.
    const { transform } = flowStore.getState();
    flowStore.setState({ connectionRadius: PORT_SNAP_RADIUS_PX / transform[2] });
  }, [flowStore]);

  /** While dragging, explain why the card under the pointer would refuse the connection. */
  const trackRejectedTarget = useCallback(() => {
    let frame = 0;
    let point: FlowPoint | null = null;
    const evaluate = () => {
      frame = 0;
      const start = startRef.current;
      if (!start || !point) return;
      const hoveredId = getNodeIdFromTarget(document.elementFromPoint(point.x, point.y));
      const ui = useCanvasUiStore.getState();
      if (!hoveredId || hoveredId === start.nodeId) {
        ui.setConnectionReject(null);
        return;
      }
      const { nodes, edges } = useCanvasStore.getState();
      const [sourceId, targetId] = start.handleType === 'source' ? [start.nodeId, hoveredId] : [hoveredId, start.nodeId];
      const explanation = explainNodeConnection(
        nodes.find((node) => node.id === sourceId),
        nodes.find((node) => node.id === targetId),
        { nodes, edges },
      );
      const reason = !explanation.ok
        ? explanation.reason
        : canStartFrom(sourceId) ? null : { type: 'sourceNotConnectable' as const };
      ui.setConnectionReject(reason ? { nodeId: hoveredId, reason } : null);
    };
    const onMove = (event: PointerEvent) => {
      point = { x: event.clientX, y: event.clientY };
      if (!frame) frame = requestAnimationFrame(evaluate);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  const connect = useCallback(async (sourceId: string, targetId: string, sourceHandle?: string | null, targetHandle?: string | null) => {
    const result = await canvasCommandRegistry.execute({
      type: 'edge.connect',
      version: CANVAS_COMMAND_VERSION,
      input: { sourceNodeId: sourceId, targetNodeId: targetId, sourceHandle: sourceHandle || undefined, targetHandle: targetHandle || undefined },
    }, 'ui');
    if (!result.ok) return false;
    appendSourceTextToTextNode(sourceId, targetId);
    scheduleCanvasPersist(0);
    return true;
  }, [scheduleCanvasPersist]);

  const explainConnection = useCallback((connection: Connection | Edge): ConnectionExplanation => {
    const { nodes, edges } = useCanvasStore.getState();
    const target = nodes.find((node) => node.id === connection.target);
    const expandedSources = connection.source
      ? resolveBatchConnectSourceIds(connection.source, nodes).filter((id) => id !== connection.target)
      : [];
    if (expandedSources.length > 0 && target) {
      let lastFailure: ConnectionExplanation = { ok: false, reason: { type: 'sourceNotConnectable' } };
      for (const srcId of expandedSources) {
        const src = nodes.find((node) => node.id === srcId);
        const sourceHandle = srcId === connection.source ? connection.sourceHandle : 'source';
        const explanation = explainNodeConnection(src, target, {
          sourceHandle,
          targetHandle: connection.targetHandle,
          nodes,
          edges,
        });
        if (explanation.ok && canStartFrom(srcId)) return explanation;
        lastFailure = explanation;
      }
      return lastFailure;
    }
    const source = nodes.find((node) => node.id === connection.source);
    const explanation = explainNodeConnection(source, target, {
      sourceHandle: connection.sourceHandle,
      targetHandle: connection.targetHandle,
      nodes,
      edges,
    });
    if (explanation.ok && !canStartFrom(connection.source)) {
      return { ok: false, reason: { type: 'sourceNotConnectable' } };
    }
    return explanation;
  }, []);

  const isValidConnection = useCallback((connection: Connection | Edge) => (
    explainConnection(connection).ok
  ), [explainConnection]);

  const onConnect = useCallback((connection: Connection) => {
    const { nodes, edges } = useCanvasStore.getState();
    const target = nodes.find((node) => node.id === connection.target);
    if (!target || !connection.source || !connection.target) return;
    const sourceIds = resolveBatchConnectSourceIds(connection.source, nodes).filter((id) => id !== connection.target);
    for (const srcId of sourceIds) {
      const source = nodes.find((node) => node.id === srcId);
      const sourceHandle = srcId === connection.source ? connection.sourceHandle ?? undefined : 'source';
      const targetHandle = connection.targetHandle ?? undefined;
      if (explainNodeConnection(source, target, { nodes, edges, sourceHandle, targetHandle }).ok && canStartFrom(srcId)) {
        void connect(srcId, connection.target, sourceHandle, targetHandle);
      }
    }
  }, [connect]);

  const onConnectStart = useCallback((_event: MouseEvent | TouchEvent, params: OnConnectStartParams) => {
    clearBrowserTextSelection();
    const ui = useCanvasUiStore.getState();
    ui.closeMenus();
    startRef.current = null;
    if (!params.nodeId || !params.handleType) return;
    if (params.handleType === 'source' && !canStartFrom(params.nodeId)) return;

    startRef.current = { nodeId: params.nodeId, handleType: params.handleType, handleId: params.handleId || undefined };
    ui.setConnecting(startRef.current);
    stopHoverRef.current?.();
    stopHoverRef.current = trackRejectedTarget();
  }, [trackRejectedTarget]);

  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    const start = startRef.current;
    startRef.current = null;
    stopHoverRef.current?.();
    stopHoverRef.current = null;
    useCanvasUiStore.getState().setConnecting(null);
    clearBrowserTextSelection();
    requestAnimationFrame(() => clearBrowserTextSelection());
    if (state.isValid || !start) return;

    const point = clientPointOf(event);
    if (!point) return;

    // The whole card is a drop target, not only the tiny handle.
    const dropNodeId = getNodeIdFromTarget(event.target)
      ?? getNodeIdFromTarget(document.elementFromPoint(point.x, point.y));
    if (dropNodeId) {
      if (dropNodeId === start.nodeId) return;
      const { nodes, edges } = useCanvasStore.getState();
      const hit = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('.react-flow__handle');
      if (start.handleType === 'source') {
        const target = nodes.find((node) => node.id === dropNodeId);
        const targetHandle = hit?.dataset.handleid;
        const sourceIds = resolveBatchConnectSourceIds(start.nodeId, nodes).filter((id) => id !== dropNodeId);
        for (const srcId of sourceIds) {
          const source = nodes.find((node) => node.id === srcId);
          const sourceHandle = srcId === start.nodeId ? start.handleId : 'source';
          if (explainNodeConnection(source, target, { nodes, edges, sourceHandle, targetHandle }).ok && canStartFrom(srcId)) {
            void connect(srcId, dropNodeId, sourceHandle, targetHandle);
          }
        }
      } else {
        const target = nodes.find((node) => node.id === start.nodeId);
        const sourceIds = resolveBatchConnectSourceIds(dropNodeId, nodes).filter((id) => id !== start.nodeId);
        for (const srcId of sourceIds) {
          const source = nodes.find((node) => node.id === srcId);
          const sourceHandle = srcId === dropNodeId ? hit?.dataset.handleid : 'source';
          const targetHandle = start.handleId;
          if (explainNodeConnection(source, target, { nodes, edges, sourceHandle, targetHandle }).ok && canStartFrom(srcId)) {
            void connect(srcId, start.nodeId, sourceHandle, targetHandle);
          }
        }
      }
      return;
    }

    if (!state.from || !state.fromNode) return;
    const flowPosition = reactFlow.screenToFlowPosition(point);
    const source = useCanvasStore.getState().nodes.find((node) => node.id === start.nodeId);
    const allowedTypes = getConnectMenuNodeTypes(start.handleType).filter((type) => (
      start.handleType !== 'source' || !source || !isAiVideoNode(source) || explainNodeConnection(source, {
        id: '', type, position: flowPosition, data: getNodeDefinition(type).createDefaultData(),
      }).ok
    ));
    if (allowedTypes.length === 0) return;
    const pointerPosition = reactFlow.screenToFlowPosition(point, { snapToGrid: false });
    const path = getCanvasConnectionPreviewPath({
      fromNode: state.fromNode,
      fromX: state.from.x,
      fromY: state.from.y,
      fromPosition: state.fromPosition,
      toNode: null,
      toX: pointerPosition.x,
      toY: pointerPosition.y,
      toPosition: start.handleType === 'source' ? Position.Left : Position.Right,
      connectionStatus: null,
    });
    const allNodes = useCanvasStore.getState().nodes;
    const expandedSourceIds = start.handleType === 'source'
      ? resolveBatchConnectSourceIds(start.nodeId, allNodes)
      : undefined;
    useCanvasUiStore.getState().openAddMenu({
      clientX: point.x,
      clientY: point.y,
      flowPosition,
      allowedTypes,
      connection: {
        ...start,
        ...(expandedSourceIds && expandedSourceIds.length > 0 ? { sourceNodeIds: expandedSourceIds } : {}),
        preview: { path, origin: reactFlow.flowToScreenPosition({ x: 0, y: 0 }), zoom: reactFlow.getZoom() },
      },
    });
  }, [connect, reactFlow]);

  return { preparePointerDown, onConnect, onConnectStart, onConnectEnd, isValidConnection, explainConnection };
}
