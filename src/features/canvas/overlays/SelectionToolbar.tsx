import { useCallback, useEffect, useRef, useState } from 'react';
import { Position, getBezierPath, useReactFlow, useStore, type ReactFlowState } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import {
  AlignHorizontalSpaceAround,
  AlignVerticalSpaceAround,
  BookmarkPlus,
  Boxes,
  Clapperboard,
  CopyPlus,
  Download,
  Group,
  LayoutGrid,
  MessageSquarePlus,
  MoreHorizontal,
  NotebookPen,
  Play,
  Plus,
  Tags,
  Trash2,
  Ungroup,
} from 'lucide-react';

import { MenuItem, MenuSurface, anchorBelow, Tooltip } from '@/components/ui';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { explainConnection as explainNodeConnection } from '@/features/canvas/application/canvasConnectionRules';
import { addNodesToFilmPreview } from '@/features/canvas/application/canvasProductionWorkflows';
import { canvasEventBus } from '@/features/canvas/application/canvasServices';
import { collectDownloadableMedia, saveNodesToAssets } from '@/features/canvas/application/selectionAssets';
import { downloadAssetSource } from '@/features/assets/ui/AssetMedia';
import { downloadAsset } from '@/features/assets/application/assetDownloads';
import { CANVAS_GENERATION_NODE_TYPES } from '@/features/canvas/domain/canvasCapabilities';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import {
  CANVAS_NODE_TYPES,
  isEligibleTagGroupMember,
  isGroupNode,
  type CanvasNode,
  type CanvasNodeType,
} from '@/features/canvas/domain/canvasNodes';
import { resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { getConnectMenuNodeTypes } from '@/features/canvas/domain/nodeRegistry';
import { CanvasConnectionPreviewStroke } from '@/features/canvas/edges/CanvasConnectionPreview';
import { useCanvasActions } from '@/features/canvas/engine/canvasActions';
import { getNodeIdFromTarget } from '@/features/canvas/engine/domTargets';
import { appendSourceTextToTextNode } from '@/features/canvas/engine/nodeCreation';
import { shortcutLabel } from '@/features/canvas/engine/shortcuts';
import { expandConnectableSourceIds } from '@/features/canvas/engine/useCanvasConnections';
import { useCanvasUiStore } from '@/features/canvas/state/canvasUiStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { SaveGroupTemplateDialog } from '@/features/library/ui/SaveGroupTemplateDialog';
import { openKnowledgeCapture } from '@/features/knowledge/ui/KnowledgeCaptureDialog';

const GENERATION_TYPES = new Set<CanvasNodeType>(CANVAS_GENERATION_NODE_TYPES);
const TAG_GROUP_PADDING = 28;
const NODE_TITLE_CLEARANCE = 32;
const TEMP_GROUP_PAD_FLOW = 20;

interface SelectionFrame {
  count: number;
  /** Screen-space top-centre of the selection bounds, relative to the canvas root. */
  x: number;
  y: number;
  screenBounds: { left: number; top: number; width: number; height: number };
  bounds: { x: number; y: number; width: number; height: number };
  singleGroup: boolean;
}

/** Recomputed on every flow change (pan/zoom/drag) but cheap, and equality-gated. */
function selectFrame(state: ReactFlowState): SelectionFrame | null {
  if (state.userSelectionActive) return null;
  let count = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of state.nodeLookup.values()) {
    if (!node.selected) continue;
    count += 1;
    const { x, y } = node.internals.positionAbsolute;
    const width = node.measured.width ?? 0;
    const height = node.measured.height ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }
  const singleGroup = false;
  if (count < 2) return null;
  const [tx, ty, zoom] = state.transform;
  const left = Math.round((minX - TEMP_GROUP_PAD_FLOW) * zoom + tx);
  const top = Math.round((minY - NODE_TITLE_CLEARANCE - 6) * zoom + ty);
  const right = Math.round((maxX + TEMP_GROUP_PAD_FLOW) * zoom + tx);
  const bottom = Math.round((maxY + TEMP_GROUP_PAD_FLOW) * zoom + ty);
  return {
    count,
    x: Math.round(((minX + maxX) / 2) * zoom + tx),
    y: top,
    screenBounds: {
      left,
      top,
      width: Math.max(48, right - left),
      height: Math.max(48, bottom - top),
    },
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    singleGroup,
  };
}

function sameFrame(a: SelectionFrame | null, b: SelectionFrame | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.count === b.count && a.x === b.x && a.y === b.y && a.singleGroup === b.singleGroup
    && a.screenBounds.left === b.screenBounds.left
    && a.screenBounds.top === b.screenBounds.top
    && a.screenBounds.width === b.screenBounds.width
    && a.screenBounds.height === b.screenBounds.height
    && a.bounds.width === b.bounds.width && a.bounds.height === b.bounds.height;
}

export function SelectionToolbar({ scheduleCanvasPersist }: { scheduleCanvasPersist: (delayMs?: number) => void }) {
  const { t } = useTranslation();
  const actions = useCanvasActions();
  const reactFlow = useReactFlow<CanvasNode>();
  const frame = useStore(selectFrame, sameFrame);
  const [moreAnchor, setMoreAnchor] = useState<{ x: number; y: number } | null>(null);
  const [templateGroupId, setTemplateGroupId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [tempDragPreview, setTempDragPreview] = useState<{ fromX: number; fromY: number; toX: number; toY: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const startTempGroupConnect = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const root = event.currentTarget.closest('.canvas-root') as HTMLElement | null;
    const rootRect = root?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const handleRect = event.currentTarget.getBoundingClientRect();
    const startX = handleRect.left + handleRect.width / 2 - rootRect.left;
    const startY = handleRect.top + handleRect.height / 2 - rootRect.top;
    const allNodes = useCanvasStore.getState().nodes;
    const selectedAnchorIds = allNodes.filter((n) => n.selected).map((n) => n.id);
    const expandedSourceIds = expandConnectableSourceIds(selectedAnchorIds, allNodes);
    if (expandedSourceIds.length === 0) return;

    useCanvasUiStore.getState().closeMenus();
    useCanvasUiStore.getState().setConnecting({
      nodeId: expandedSourceIds[0],
      sourceNodeIds: expandedSourceIds,
      handleType: 'source',
      handleId: 'source',
    });
    setTempDragPreview({ fromX: startX, fromY: startY, toX: startX, toY: startY });

    const onMove = (moveEvt: PointerEvent) => {
      setTempDragPreview({
        fromX: startX,
        fromY: startY,
        toX: moveEvt.clientX - rootRect.left,
        toY: moveEvt.clientY - rootRect.top,
      });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragCleanupRef.current = null;
      setTempDragPreview(null);
      useCanvasUiStore.getState().setConnecting(null);
    };

    const onCancel = () => {
      cleanup();
    };

    const onUp = (upEvt: PointerEvent) => {
      cleanup();
      const dropNodeId = getNodeIdFromTarget(upEvt.target)
        ?? getNodeIdFromTarget(document.elementFromPoint(upEvt.clientX, upEvt.clientY));
      const { nodes: latestNodes, edges: latestEdges } = useCanvasStore.getState();
      if (dropNodeId) {
        const target = latestNodes.find((n) => n.id === dropNodeId);
        if (!target) return;
        const hit = document.elementFromPoint(upEvt.clientX, upEvt.clientY)?.closest<HTMLElement>('.react-flow__handle');
        const targetHandle = hit?.dataset.handleid;
        let connectedCount = 0;
        for (const srcId of expandedSourceIds) {
          if (srcId === dropNodeId) continue;
          const src = latestNodes.find((n) => n.id === srcId);
          if (!src) continue;
          if (!explainNodeConnection(src, target, { nodes: latestNodes, edges: latestEdges, sourceHandle: 'source', targetHandle }).ok) {
            continue;
          }
          const res = canvasCommandRegistry.execute({
            type: 'edge.connect',
            version: CANVAS_COMMAND_VERSION,
            input: { sourceNodeId: srcId, targetNodeId: dropNodeId, sourceHandle: 'source', targetHandle },
          }, 'ui');
          void Promise.resolve(res).then((r) => {
            if (r.ok) appendSourceTextToTextNode(srcId, dropNodeId);
          });
          connectedCount += 1;
        }
        if (connectedCount > 0) scheduleCanvasPersist(0);
        return;
      }

      const flowPosition = reactFlow.screenToFlowPosition({ x: upEvt.clientX, y: upEvt.clientY });
      const startFlow = reactFlow.screenToFlowPosition({
        x: rootRect.left + startX,
        y: rootRect.top + startY,
      });
      const [path] = getBezierPath({
        sourceX: startFlow.x,
        sourceY: startFlow.y,
        sourcePosition: Position.Right,
        targetX: flowPosition.x,
        targetY: flowPosition.y,
        targetPosition: Position.Left,
      });
      useCanvasUiStore.getState().openAddMenu({
        clientX: upEvt.clientX,
        clientY: upEvt.clientY,
        flowPosition,
        allowedTypes: getConnectMenuNodeTypes('source'),
        connection: {
          nodeId: expandedSourceIds[0],
          sourceNodeIds: expandedSourceIds,
          handleType: 'source',
          handleId: 'source',
          preview: {
            path,
            origin: reactFlow.flowToScreenPosition({ x: 0, y: 0 }),
            zoom: reactFlow.getZoom(),
          },
        },
      });
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }, [reactFlow, scheduleCanvasPersist]);

  if (!frame) return <>{templateGroupId && <SaveGroupTemplateDialog groupId={templateGroupId} onClose={() => setTemplateGroupId(null)} />}</>;

  // Read at render time: this component re-renders whenever the selection frame changes.
  const nodes: CanvasNode[] = useCanvasStore.getState().nodes.filter((node) => node.selected);
  const canGenerate = nodes.some((node) => GENERATION_TYPES.has(node.type));
  const tagMembers = nodes.filter(isEligibleTagGroupMember);
  const specializedGroupSelection = nodes.filter((node) => isGroupNode(node) && resolveContainerKind(node.data) !== 'group');
  const groupDisabledReason = specializedGroupSelection.length > 0
    ? `已选 ${specializedGroupSelection.length} 个特化组，需先转为普通组再打组`
    : null;

  const createTagGroup = () => {
    if (tagMembers.length < 2) return;
    const nodeId = `tag-group-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
    void canvasCommandRegistry.execute({
      type: 'node.create',
      version: CANVAS_COMMAND_VERSION,
      input: {
        nodeType: CANVAS_NODE_TYPES.tagGroup,
        nodeId,
        position: { x: frame.bounds.x - TAG_GROUP_PADDING, y: frame.bounds.y - TAG_GROUP_PADDING },
        dimensions: {
          width: Math.max(420, Math.min(1400, frame.bounds.width + TAG_GROUP_PADDING * 2)),
          height: Math.max(260, Math.min(1000, frame.bounds.height + TAG_GROUP_PADDING * 2)),
        },
        configuration: { displayName: t('node.menu.tagGroup'), memberNodeIds: tagMembers.map((node) => node.id) },
      },
    }, 'ui').then((result) => {
      if (!result.ok) return;
      useCanvasStore.getState().setSelectedNode(nodeId);
      scheduleCanvasPersist(0);
    });
  };

  const report = (tone: 'ok' | 'error', text: string) => {
    setFeedback({ tone, text });
    window.setTimeout(() => setFeedback((current) => (current?.text === text ? null : current)), 2600);
  };
  const selectedIds = () => useCanvasStore.getState().nodes.filter((node) => node.selected).map((node) => node.id);
  const saveSelectionToAssets = async () => {
    try {
      const result = await saveNodesToAssets(selectedIds());
      report(result.assetIds.length ? 'ok' : 'error', result.assetIds.length
        ? t('rework.canvas.savedToAssets', { count: result.assetIds.length })
        : t('rework.canvas.saveToAssetsNothing'));
    } catch (error) { report('error', error instanceof Error ? error.message : String(error)); }
  };
  /** Visible members only: collapsed stack secondaries are skipped by collectDownloadableMedia. */
  const downloadSelection = async () => {
    const media = collectDownloadableMedia(selectedIds());
    if (!media.length) { report('error', t('rework.canvas.downloadNothing')); return; }
    try {
      for (const item of media) {
        if (item.kind === 'text') await downloadAsset({ id: item.nodeId, kind: 'text', source: item.source, name: item.fileStem });
        else await downloadAssetSource(item.source, item.fileStem);
      }
      report('ok', t('rework.canvas.downloaded', { count: media.length }));
    } catch (error) { report('error', error instanceof Error ? error.message : String(error)); }
  };
  const mergeStoryboard = async () => {
    const result = await canvasCommandRegistry.execute({ type: 'storyboard.merge', version: CANVAS_COMMAND_VERSION, input: { nodeIds: selectedIds() } }, 'ui');
    if (!result.ok) { report('error', result.error.message); return; }
    scheduleCanvasPersist(0);
  };
  const dragPreviewPath = tempDragPreview
    ? getBezierPath({
        sourceX: tempDragPreview.fromX,
        sourceY: tempDragPreview.fromY,
        sourcePosition: Position.Right,
        targetX: tempDragPreview.toX,
        targetY: tempDragPreview.toY,
        targetPosition: Position.Left,
      })[0]
    : null;

  return (
    <>
      <div
        className="canvas-temp-group-frame"
        data-testid="selection-temp-group-frame"
        style={{
          left: frame.screenBounds.left,
          top: frame.screenBounds.top,
          width: frame.screenBounds.width,
          height: frame.screenBounds.height,
        }}
      >
        <Tooltip label="拖线批量连接所选节点" side="right">
          <button
            type="button"
            className="canvas-temp-group-handle"
            data-testid="selection-temp-group-connect-handle"
            aria-label="拖线批量连接所选节点"
            onPointerDown={startTempGroupConnect}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </div>
      {dragPreviewPath ? (
        <svg className="canvas-connection-preview" aria-hidden="true">
          <CanvasConnectionPreviewStroke path={dragPreviewPath} />
        </svg>
      ) : null}
      <div
        className="canvas-chrome canvas-selection-bar"
        data-canvas-overlay=""
        style={{ left: frame.x, top: Math.max(56, frame.y - 10) }}
      >
      {frame.singleGroup ? (
        <Tooltip label={t('rework.canvas.menu.ungroup')} shortcut={shortcutLabel('organize.ungroup')} side="top">
          <button type="button" className="canvas-action" onClick={actions.ungroupSelection}>
            <Ungroup />{t('rework.canvas.menu.ungroup')}
          </button>
        </Tooltip>
      ) : (
        <Tooltip label={groupDisabledReason ?? t('rework.canvas.menu.group')} shortcut={shortcutLabel('organize.group')} side="top">
          <button type="button" className="canvas-action" disabled={Boolean(groupDisabledReason)} onClick={actions.groupSelection}>
            <Group />{t('rework.canvas.menu.group')}
          </button>
        </Tooltip>
      )}
      <Tooltip label={t('rework.canvas.menu.duplicate')} shortcut={shortcutLabel('edit.duplicate')} side="top">
        <button type="button" className="canvas-action" aria-label={t('rework.canvas.menu.duplicate')} onClick={actions.duplicateSelection}>
          <CopyPlus />创建副本
        </button>
      </Tooltip>
      <Tooltip label="添加到成片" side="top">
        <button
          type="button"
          className="canvas-action canvas-action--icon"
          aria-label="添加到成片"
          onClick={() => {
            const ids = selectedIds();
            ids.forEach((nodeId) => canvasEventBus.publish('canvas/add-to-film', { nodeId }));
            void addNodesToFilmPreview(ids)
              .then(() => { scheduleCanvasPersist(0); report('ok', '已添加到成片预览'); })
              .catch((err) => report('error', err instanceof Error ? err.message : String(err)));
          }}
        >
          <Clapperboard />
        </button>
      </Tooltip>
      <Tooltip label={t('rework.canvas.downloadSelection')} side="top">
        <button
          type="button"
          className="canvas-action canvas-action--icon"
          aria-label={t('rework.canvas.downloadSelection')}
          onClick={() => void downloadSelection()}
        >
          <Download />
        </button>
      </Tooltip>
      <Tooltip label={t('rework.more')} side="top">
        <button
          type="button"
          className="canvas-action canvas-action--icon"
          aria-label={t('rework.more')}
          aria-expanded={Boolean(moreAnchor)}
          onClick={(event) => {
            setMoreAnchor(moreAnchor ? null : anchorBelow(event.currentTarget));
          }}
        >
          <MoreHorizontal />
        </button>
      </Tooltip>
      {moreAnchor ? (
        <MenuSurface anchor={moreAnchor} onClose={() => setMoreAnchor(null)} width={220}>
          {canGenerate ? (
            <MenuItem icon={<Play />} label={t('rework.canvas.selection.generate')} onClick={() => { setMoreAnchor(null); actions.generateSelection(); }} />
          ) : null}
          {!frame.singleGroup ? (
            <>
              <MenuItem icon={<LayoutGrid />} label={t('rework.canvas.menu.arrangeGrid')} onClick={() => { setMoreAnchor(null); actions.layoutSelection('grid'); }} />
              <MenuItem icon={<AlignHorizontalSpaceAround />} label={t('rework.canvas.selection.arrangeRow')} onClick={() => { setMoreAnchor(null); actions.layoutSelection('horizontal'); }} />
              <MenuItem icon={<AlignVerticalSpaceAround />} label={t('rework.canvas.selection.arrangeColumn')} onClick={() => { setMoreAnchor(null); actions.layoutSelection('vertical'); }} />
              {nodes.length >= 2 ? (
                <MenuItem icon={<Clapperboard />} label={t('ui.canvas.mergeStoryboard')} onClick={() => { setMoreAnchor(null); void mergeStoryboard(); }} />
              ) : null}
              {tagMembers.length >= 2 ? (
                <MenuItem icon={<Tags />} label={t('canvas.batchToolbar.tagGroup')} onClick={() => { setMoreAnchor(null); createTagGroup(); }} />
              ) : null}
            </>
          ) : null}
          <MenuItem icon={<BookmarkPlus />} label={t('rework.canvas.saveToAssets')} onClick={() => { setMoreAnchor(null); void saveSelectionToAssets(); }} />
          <MenuItem icon={<MessageSquarePlus />} label={t('rework.canvas.addToChat')} onClick={() => { setMoreAnchor(null); canvasEventBus.publish('agent/attach-nodes', { nodeIds: selectedIds() }); }} />
          <MenuItem icon={<NotebookPen />} label={t('rework.knowledge.captureTitle')} onClick={() => { setMoreAnchor(null); openKnowledgeCapture(selectedIds()); }} />
          {frame.singleGroup ? (
            <>
              <MenuItem icon={<Boxes />} label={t('rework.toolbox.saveGroup')} onClick={() => { setMoreAnchor(null); setTemplateGroupId(nodes.find(node => node.type === CANVAS_NODE_TYPES.group)?.id ?? null); }} />
            </>
          ) : null}
          <MenuItem icon={<Trash2 />} label={t('common.delete')} tone="danger" onClick={() => { setMoreAnchor(null); actions.deleteSelection(); }} />
        </MenuSurface>
      ) : null}
      {feedback ? (
        <span role={feedback.tone === 'error' ? 'alert' : 'status'} className="canvas-selection-bar__feedback" data-tone={feedback.tone}>{feedback.text}</span>
      ) : null}
      {templateGroupId && <SaveGroupTemplateDialog groupId={templateGroupId} onClose={() => setTemplateGroupId(null)} />}
      </div>
    </>
  );
}
