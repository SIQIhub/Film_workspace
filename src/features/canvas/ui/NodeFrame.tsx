import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Handle, NodeResizeControl, Position, ResizeControlVariant, useNodeId, useReactFlow, useUpdateNodeInternals } from '@xyflow/react';
import { AlertTriangle, Ban, LoaderCircle, MoreHorizontal, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { CanvasNode, CanvasNodeType } from '@/features/canvas/domain/canvasNodes';
import {
  getNodeDefinition,
  nodeCanStartManualConnection,
  nodeHasSourceHandle,
  nodeHasTargetHandle,
} from '@/features/canvas/domain/nodeRegistry';
import { nodeAcceptsManualInput, type ConnectionRejectReason } from '@/features/canvas/application/canvasConnectionRules';
import { clearBrowserTextSelection } from '@/features/canvas/application/textSelection';
import { useCanvasUiStore } from '@/features/canvas/state/canvasUiStore';
import {
  classifyNodeForPickSession,
  handleCanvasNodePickClick,
  isCanvasTransferPickActive,
  useCanvasPickSessionStore,
} from '@/features/canvas/state/canvasPickSessionStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { connectionRejectText } from './connectionRejectText';
import { formatGenerationElapsedMs } from './generationElapsed';
import { anchorBelow } from '@/components/ui/Menu';

const EMPTY_PICK_NODES: readonly CanvasNode[] = [];

export type NodeFrameStatus =
  | { kind: 'generating'; startedAt: number | null; label?: string }
  | { kind: 'error'; label?: string }
  | { kind: 'attention'; label?: string };

export interface NodeFrameResize {
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
}

export const MEDIA_GENERATOR_RESIZE = {
  minWidth: 360, minHeight: 220, maxWidth: 1400, maxHeight: 1000,
} as const;

export interface NodeFrameProps {
  type: CanvasNodeType;
  selected?: boolean;
  icon?: ReactNode;
  title: string;
  /** Double-click the title to rename. Omit to make the title read-only. */
  onRename?: (title: string) => void;
  /** Short, scannable facts, e.g. "16:9 · 2K". */
  meta?: ReactNode;
  status?: NodeFrameStatus | null;
  /** Extra chips beside the title (batch index, duration…). */
  badges?: ReactNode;
  /** Small icon buttons at the right end of the title bar. */
  actions?: ReactNode;
  /** `media`: content fills the card edge to edge. `card`: padded content. `group`: a translucent container. */
  variant?: 'media' | 'card' | 'group';
  tone?: 'default' | 'error' | 'attention';
  /** Omit to fill the box React Flow gives the node (style-sized nodes such as groups). */
  width?: number;
  height?: number;
  resize?: NodeFrameResize;
  className?: string;
  bodyClassName?: string;
  bodyStyle?: CSSProperties;
  children?: ReactNode;
  /** Per-node handle visibility without changing registry defaults. */
  connectivity?: { sourceHandle?: boolean; targetHandle?: boolean };
}

const FALLBACK_BOX = { width: 320, height: 220 };

/**
 * The box a node renders at: its measured/stored size, else the registry default, never below
 * the resize minimum. Nodes created before a size was stored open at the registry default.
 */
export function resolveNodeBox(
  type: CanvasNodeType,
  width: number | undefined,
  height: number | undefined,
  resize: NodeFrameResize = {},
): { width: number; height: number } {
  const fallback = getNodeDefinition(type).defaultSize ?? FALLBACK_BOX;
  return {
    width: Math.max(resize.minWidth ?? 0, Math.round(width ?? fallback.width)),
    height: Math.max(resize.minHeight ?? 0, Math.round(height ?? fallback.height)),
  };
}

/**
 * The single node shell. Owns everything nodes used to re-implement: the title bar that
 * stays readable at any zoom, ⊕ connection points with a generous hit area, resize controls,
 * selection / error tone, and the live generation timer. Node components render content only.
 */
export const NodeFrame = memo(function NodeFrame({
  type,
  selected = false,
  icon,
  title,
  onRename,
  meta,
  status,
  badges,
  actions,
  variant = 'card',
  tone = 'default',
  width,
  height,
  resize,
  className = '',
  bodyClassName = '',
  bodyStyle,
  children,
  connectivity,
}: NodeFrameProps) {
  const resolvedTone = tone !== 'default'
    ? tone
    : status?.kind === 'error'
      ? 'error'
      : status?.kind === 'attention'
        ? 'attention'
        : 'default';
  const nodeId = useNodeId();
  const flow = useReactFlow();
  const { t } = useTranslation();
  // Only the card under a refused connection drag subscribes to a value; every other frame reads null.
  const imagePositionLocked = useCanvasStore(state => Boolean(selected && nodeId && state.nodes.find(node => node.id === nodeId)?.data.imagePositionLocked));
  const rejectReason = useCanvasUiStore((state) => (
    nodeId && state.connectionReject?.nodeId === nodeId ? state.connectionReject.reason : null
  ));
  const pickSession = useCanvasPickSessionStore((state) => state.session);
  const pickTransferActive = isCanvasTransferPickActive(pickSession);
  const pickNodes = useCanvasStore((state) => (pickTransferActive ? state.nodes : EMPTY_PICK_NODES));
  const pickClassification = useMemo(
    () => (pickTransferActive && nodeId ? classifyNodeForPickSession(pickNodes, pickSession, nodeId) : null),
    [pickTransferActive, nodeId, pickNodes, pickSession],
  );
  return (
    <div
      className={`node-frame ${className}`}
      data-variant={variant}
      data-tone={resolvedTone}
      data-selected={selected || undefined}
      data-generating={status?.kind === 'generating' || undefined}
      data-connection-reject={rejectReason ? '' : undefined}
      data-flow-owner={pickClassification?.state === 'owner' ? '' : undefined}
      data-flow-source={
        pickClassification?.state === 'candidate'
          ? 'candidate'
          : pickClassification?.state === 'blocked'
            ? 'blocked'
            : undefined
      }
      style={{ width: width ?? '100%', height: height ?? '100%' }}
      onClickCapture={pickTransferActive && nodeId ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        void handleCanvasNodePickClick(nodeId);
      } : undefined}
    >
      {rejectReason ? <ConnectionRejectChip reason={rejectReason} /> : null}
      {pickClassification && 'badge' in pickClassification && pickClassification.badge ? (
        <span className="node-transfer-badge" data-testid="node-transfer-badge">
          {pickClassification.badge}
        </span>
      ) : null}
      <div className="node-frame__title">
        <span className="node-frame__ident">
          {icon ? <span className="node-frame__icon">{icon}</span> : null}
          <NodeTitle title={title} onRename={onRename} />
        </span>
        {meta ? <span className="node-frame__meta">{meta}</span> : null}
        <span className="node-frame__spacer" />
        {badges}
        {status ? <NodeStatusChip status={status} /> : null}
        {actions ? <span className="node-frame__actions">{actions}</span> : null}
        {nodeId && <button type="button" className="nodrag node-frame__more" title={t('rework.canvas.moreActions')} aria-label={t('rework.canvas.moreActions')} aria-haspopup="menu" onClick={(event) => {
          event.stopPropagation();
          const ui = useCanvasUiStore.getState();
          if (ui.contextMenu?.anchor?.trigger === event.currentTarget) { ui.closeMenus(); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          useCanvasStore.getState().setSelectedNode(nodeId);
          useCanvasUiStore.getState().openContextMenu({ nodeId, clientX: rect.right, clientY: rect.bottom + 4, anchor: anchorBelow(event.currentTarget), flowPosition: flow.screenToFlowPosition({ x: rect.right, y: rect.bottom }) });
        }}><MoreHorizontal size={15} /></button>}
      </div>
      <div className={`node-frame__card ${bodyClassName}`} style={bodyStyle}>
        {children}
      </div>
      <NodeHandles type={type} width={width} height={height} connectivity={connectivity} />
      {selected && !imagePositionLocked && <NodeResizeCorner {...resize} />}
    </div>
  );
});

function ConnectionRejectChip({ reason }: { reason: ConnectionRejectReason }) {
  const { t } = useTranslation();
  return (
    <span className="node-frame__reject" role="status">
      <Ban />
      {connectionRejectText(reason, t)}
    </span>
  );
}

function NodeTitle({ title, onRename }: { title: string; onRename?: (title: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [editing, title]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  if (editing && onRename) {
    const commit = () => {
      const next = draft.trim();
      if (next && next !== title) onRename(next);
      setEditing(false);
    };
    return (
      <input
        ref={inputRef}
        className="nodrag nopan node-frame__title-input"
        value={draft}
        aria-label={title}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') setEditing(false);
        }}
      />
    );
  }

  return (
    <span
      className="node-frame__name"
      title={title}
      onDoubleClick={onRename ? (event) => {
        event.stopPropagation();
        setEditing(true);
      } : undefined}
    >
      {title}
    </span>
  );
}

function NodeStatusChip({ status }: { status: NodeFrameStatus }) {
  const { t } = useTranslation();
  if (status.kind === 'generating') {
    return (
      <span className="node-frame__status" data-kind="generating">
        <LoaderCircle className="node-frame__spin" />
        {status.label ?? t('rework.canvas.node.generating')}
        {status.startedAt ? <GenerationTimer startedAt={status.startedAt} /> : null}
      </span>
    );
  }
  return (
    <span className="node-frame__status" data-kind={status.kind}>
      <AlertTriangle />
      {status.label ?? t(status.kind === 'error' ? 'rework.canvas.node.failed' : 'rework.canvas.node.attention')}
    </span>
  );
}

/** Ticks on its own so a running job never re-renders the node body 10×/s. */
export function GenerationTimer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="node-frame__timer">{formatGenerationElapsedMs(Math.max(0, now - startedAt))}</span>;
}

function movePortArtwork(event: ReactPointerEvent<HTMLDivElement>) {
  if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
  const handle = event.currentTarget;
  const origin = handle.getBoundingClientRect();
  const dx = event.clientX - origin.x;
  const dy = event.clientY - origin.y;
  const pull = Math.min(0.75, 12 / Math.hypot(dx, dy));
  handle.style.setProperty('--node-port-follow-x', `${dx * pull}px`);
  handle.style.setProperty('--node-port-follow-y', `${dy * pull}px`);
}

function resetPortArtwork(event: ReactPointerEvent<HTMLDivElement>) {
  event.currentTarget.style.removeProperty('--node-port-follow-x');
  event.currentTarget.style.removeProperty('--node-port-follow-y');
}

/** Left = input / reference, right = output. Rendered from the node registry. */
export function NodeHandles({ type, width, height, connectivity }: { type: CanvasNodeType; width?: number; height?: number; connectivity?: { sourceHandle?: boolean; targetHandle?: boolean } }) {
  const showTarget = connectivity?.targetHandle ?? nodeHasTargetHandle(type);
  const showSource = connectivity?.sourceHandle ?? nodeHasSourceHandle(type);
  const canOutput = showSource && (connectivity?.sourceHandle === true || nodeCanStartManualConnection(type));
  const canInput = showTarget && (connectivity?.targetHandle === true || nodeAcceptsManualInput(type));
  const nodeId = useNodeId();
  const updateNodeInternals = useUpdateNodeInternals();
  useLayoutEffect(() => {
    // Flow may retain handle bounds from the previous card size or LOD body.
    // Refresh after this body commits. The canvas bridge handles settled zoom changes.
    if (!nodeId) return;
    // The initial parent Flow effect installs domNode after child layout effects.
    // Defer the lookup as well as the measurement so a first mount is included.
    const frame = requestAnimationFrame(() => updateNodeInternals(nodeId));
    return () => cancelAnimationFrame(frame);
  }, [height, nodeId, type, updateNodeInternals, width]);
  return (
    <>
      {showTarget ? (
        // Material/result cards keep the handle for internal result edges but refuse manual input.
        <Handle
          type="target"
          id="target"
          position={Position.Left}
          className="node-handle"
          isConnectableStart={canInput}
          isConnectableEnd={canInput}
          data-passive={canInput ? undefined : 'true'}
          onPointerMove={canInput ? movePortArtwork : undefined}
          onPointerLeave={canInput ? resetPortArtwork : undefined}
          onPointerDownCapture={clearBrowserTextSelection}
        >
          {canInput ? <span className="node-handle__dot" aria-hidden="true"><Plus /></span> : null}
        </Handle>
      ) : null}
      {showSource ? (
        <Handle
          type="source"
          id="source"
          position={Position.Right}
          className="node-handle"
          data-passive={canOutput ? undefined : 'true'}
          isConnectableStart={canOutput}
          isConnectableEnd={canOutput}
          onPointerMove={canOutput ? movePortArtwork : undefined}
          onPointerLeave={canOutput ? resetPortArtwork : undefined}
          // Dragging out of a node with selected text would otherwise drag the text.
          onPointerDownCapture={clearBrowserTextSelection}
        >
          {canOutput ? <span className="node-handle__dot" aria-hidden="true"><Plus /></span> : null}
        </Handle>
      ) : null}
    </>
  );
}

export function NodeResizeCorner({
  minWidth = 160,
  minHeight = 100,
  maxWidth = 2400,
  maxHeight = 2400,
}: NodeFrameResize) {
  return (
    <div className="node-resize-corner">
      <NodeResizeControl
        position="bottom-right"
        variant={ResizeControlVariant.Handle}
        autoScale={false}
        minWidth={minWidth}
        minHeight={minHeight}
        maxWidth={maxWidth}
        maxHeight={maxHeight}
        keepAspectRatio
        className="node-resize"
      />
    </div>
  );
}

