import { useSettingsStore } from '@/stores/settingsStore';
import { arrangeToolbarItems, normalizeWorkspacePreferences } from '@/features/settings/workspacePreferences';
import { ToolbarPreferencesDialog } from '@/features/settings/ToolbarPreferencesDialog';
import { memo, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useStore } from '@xyflow/react';
import { Check, ChevronDown, FolderOpen, MoreHorizontal, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useImageNodeResult } from '../application/imageNodeResult';
import { SiqiImageToolbarMenus } from './SiqiImageToolbarMenus';
import { useVideoNodeResult } from '../application/videoNodeResult';
import { SiqiVideoToolbarMenus } from './SiqiVideoToolbarMenus';
import { MenuItem, MenuSurface, Tooltip, UiModal, anchorBelow, type MenuAnchor } from '@/components/ui';
import { showErrorDialog } from '@/features/canvas/application/errorDialog';
import { resolveCanvasImageOriginalDisplayUrl } from '@/features/canvas/application/canvasImageThumbnails';
import type { CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { SafeNodeToolbar } from '@/features/canvas/ui/SafeNodeToolbar';
import { useCanvasStore } from '@/stores/canvasStore';
import { usePanelStateStore } from '@/stores/panelStateStore';
import { fitActionCount, useNodeActions, type DownloadTarget, type NodeAction } from './nodeActions';
import { BatchGroupToolbars, resolveBatchOverlayVariant } from './BatchGroupToolbars';
import { isGroupNode } from '@/features/canvas/domain/canvasNodes';

const TOOLBAR_OFFSET = 25;
/** Toolbar width never exceeds the canvas minus the left rail and both insets. */
const SIDE_MARGIN = 68 + 24;
const DEFAULT_NODE_TOOLBAR = normalizeWorkspacePreferences(undefined).nodeToolbar;
const GAP = 2;
const PADDING = 12;
const TRAILING_BUTTON_WIDTH = 30;
const TRAILING_DIVIDER_SPACE = 6;

/**
 * Selection toolbar for one node: actions from `useNodeActions`, as many as fit the canvas width,
 * the rest in "More". SafeNodeToolbar keeps it centered above the node.
 */
export const NodeToolbar = memo(function NodeToolbar({ node, collapsible = false }: {
  node: CanvasNode;
  collapsible?: boolean;
}) {
  const { t } = useTranslation();
  const actions = useNodeActions(node);
  const config = useSettingsStore((state) => state.workspacePreferences.nodeToolbar);
  const customized = config.limit !== DEFAULT_NODE_TOOLBAR.limit || config.hidden.length > 0
    || config.pinned.join('|') !== DEFAULT_NODE_TOOLBAR.pinned.join('|');
  const [customizing, setCustomizing] = useState(false);
  const canvasWidth = useStore((state) => state.width);
  const openPanel = usePanelStateStore((state) => state.openPanel);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [widths, setWidths] = useState<number[]>([]);
  const [expanded, setExpanded] = useState(!collapsible);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: 'more' | DownloadTarget[] } | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const imageOwner = useImageNodeResult(node.id);
  const videoOwner = useVideoNodeResult(node.id);
  const usesDedicatedStageToolbar = node.data.filmPreview === true
    || node.data.motionGraphicMode === true
    || node.type === 'panoramaNode'
    || node.data.toolbarPanoramaMode === true;
  const imageTarget = !usesDedicatedStageToolbar && imageOwner ? { nodeId: imageOwner.id, source: imageOwner.data.imageUrl } : undefined;
  const usesMediaMenus = !usesDedicatedStageToolbar && Boolean(imageTarget || videoOwner);
  const batchOverlay = isGroupNode(node) ? resolveBatchOverlayVariant(node) : null;
  const signature = actions.map((action) => `${action.id}:${action.label}`).join('|');

  useLayoutEffect(() => {
    const row = measureRef.current;
    if (!row) return;
    const next = Array.from(row.children, (child) => Math.ceil((child as HTMLElement).getBoundingClientRect().width));
    setWidths((old) => (old.length === next.length && old.every((width, index) => width === next[index]) ? old : next));
  }, [signature, expanded, customized]);

  useLayoutEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 1800);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const hasStagePriority = actions[0]?.id.startsWith('stage-');
  const arranged = hasStagePriority
    ? (() => {
        const leadingStageActions = actions.filter((a) => a.id.startsWith('stage-') && !config.hidden.includes(a.id));
        const stageOwnsFullToolbar = node.data.filmPreview === true
          || leadingStageActions.some((a) => a.id.startsWith('stage-link-') || a.id.includes('download'));
        const essentialRest = stageOwnsFullToolbar
          ? []
          : actions.filter((a) => (
              !a.id.startsWith('stage-')
              && !config.hidden.includes(a.id)
              && (a.id === 'ungroup' || a.id === 'download' || a.id === 'downloadText')
            ));
        const overflowRest = actions.filter((a) => (
          !a.id.startsWith('stage-')
          && !config.hidden.includes(a.id)
          && !essentialRest.includes(a)
        ));
        const maxPrimary = node.data.filmPreview === true ? 3 : Math.max(config.limit, 6);
        const visiblePrimary = [...leadingStageActions, ...essentialRest].slice(0, maxPrimary);
        const moreItems = [
          ...[...leadingStageActions, ...essentialRest].slice(visiblePrimary.length),
          ...overflowRest,
        ];
        return { visible: visiblePrimary, more: moreItems };
      })()
    : arrangeToolbarItems(actions, config);
  const available = Math.min(820, Math.max(0, canvasWidth - SIDE_MARGIN - PADDING));
  const trailingWidth = TRAILING_DIVIDER_SPACE + TRAILING_BUTTON_WIDTH
    + (collapsible ? TRAILING_BUTTON_WIDTH + GAP : 0);
  const desiredWidths = arranged.visible.map((action) => widths[actions.indexOf(action)] ?? 110);
  const fitted = fitActionCount(desiredWidths, available - trailingWidth - GAP, 0, GAP);
  const visible = arranged.visible.slice(0, fitted);
  const overflow = [...arranged.visible.slice(fitted), ...arranged.more];

  const trigger = async (action: NodeAction, element: HTMLElement) => {
    try { action.validate?.(); }
    catch (cause) { await showErrorDialog(cause instanceof Error ? cause.message : String(cause), t('common.error')); return; }
    const { effect } = action;
    if (effect.kind === 'panel') {
      element.dataset.panelAnchor = `${node.id}:${effect.panel}`;
      openPanel(effect.panel, { nodeId: node.id, imageTarget: action.imageTarget, buttonKey: effect.panel, fallbackRect: element.getBoundingClientRect() }, 'click');
      return;
    }
    if (effect.kind === 'preview') {
      // Durable sources (browser asset-media handles, desktop paths) become a session display URL here.
      try {
        const display = await resolveCanvasImageOriginalDisplayUrl(effect.source);
        if (effect.media === 'image') useCanvasStore.getState().openImageViewer(display);
        else setVideo(display);
      } catch (error) {
        await showErrorDialog(error instanceof Error ? error.message : String(error), t('common.error'));
      }
      return;
    }
    if (effect.kind === 'download' && effect.targets.length > 1) {
      setMenu(current => current?.anchor.trigger === element ? null : { anchor: anchorBelow(element), items: effect.targets });
      return;
    }
    try {
      if (effect.kind === 'download') {
        if (await effect.targets[0].save()) setFeedback({ text: t('nodeToolbar.downloadSuccess'), tone: 'ok' });
        return;
      }
      const message = await effect.run();
      if (message) setFeedback({ text: message, tone: 'ok' });
    } catch (error) {
      if (action.id === 'copy') setFeedback({ text: t('nodeToolbar.copyFailed'), tone: 'error' });
      else await showErrorDialog(error instanceof Error ? error.message : String(error),
        t(effect.kind === 'download' ? 'nodeToolbar.downloadFailed' : 'common.error'));
    }
  };

  const onAction = (action: NodeAction) => (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    void trigger(action, event.currentTarget);
  };

  const renderButton = (action: NodeAction, measuring = false) => (
    <button
      key={action.id}
      type="button"
      tabIndex={measuring ? -1 : undefined}
      className="canvas-action"
      data-tone={action.tone}
      aria-haspopup={action.disclosure ? 'dialog' : undefined}
      onClick={measuring ? undefined : onAction(action)}
    >
      {action.icon}
      {action.label}
      {action.disclosure ? <ChevronDown className="canvas-action__chevron" /> : null}
    </button>
  );

  const pickFromMenu = (target: DownloadTarget | NodeAction) => {
    const anchor = moreRef.current;
    setMenu(null);
    if ('effect' in target) {
      if (anchor) void trigger(target, anchor);
      return;
    }
    void target.save()
      .then((saved) => { if (saved) setFeedback({ text: t('nodeToolbar.downloadSuccess'), tone: 'ok' }); })
      .catch(error => showErrorDialog(error instanceof Error ? error.message : String(error), t('nodeToolbar.downloadFailed')));
  };

  const toolbar = batchOverlay ? (
    <BatchGroupToolbars node={node} />
  ) : (
    <div className="canvas-chrome node-toolbar" role="toolbar" aria-label={t('rework.canvas.menu.node')}>
      {!expanded ? (
        <button type="button" className="canvas-action" onClick={(event) => { event.stopPropagation(); setExpanded(true); }}>
          <SlidersHorizontal />{t('nodeToolbar.toolbarToggle')}
        </button>
      ) : (
        <>
          {imageTarget ? <SiqiImageToolbarMenus anchorId={node.id} target={imageTarget} actions={actions}
            onAction={(action, anchor) => void trigger(action, anchor)} onCustomize={() => setCustomizing(true)}
            customActions={customized ? visible : undefined} compact={available < 640} /> : videoOwner ?
            <SiqiVideoToolbarMenus nodeId={videoOwner.id} actions={actions} onAction={(action, anchor) => void trigger(action, anchor)}
              onCustomize={() => setCustomizing(true)} customActions={customized ? visible : undefined} compact={available < 640} />
            : visible.map((action) => renderButton(action))}
          <div className="node-toolbar__trailing">
            {!usesMediaMenus && <Tooltip label={t('rework.canvas.moreActions')} side="top">
              <button
                ref={moreRef}
                type="button"
                className="canvas-action canvas-action--icon"
                aria-label={t('rework.canvas.moreActions')}
                aria-haspopup="menu"
                aria-expanded={menu?.items === 'more'}
                onClick={(event) => {
                  event.stopPropagation();
                  setMenu(menu?.items === 'more' ? null : { anchor: anchorBelow(event.currentTarget), items: 'more' });
                }}
              >
                <MoreHorizontal />
              </button>
            </Tooltip>}
            {collapsible ? (
              <button type="button" className="canvas-action canvas-action--icon" aria-label={t('nodeToolbar.collapseToolbar')} onClick={(event) => { event.stopPropagation(); setExpanded(false); }}>
                <ChevronDown className="rotate-180" />
              </button>
            ) : null}
          </div>
        </>
      )}
      {/* Off-screen copy of every action, measured to decide how many fit. */}
      {expanded && (!usesMediaMenus || customized) ? (
        <div ref={measureRef} className="node-toolbar__measure" aria-hidden="true">
          {actions.map((action) => renderButton(action, true))}
        </div>
      ) : null}
      {feedback ? (
        <span className="node-toolbar__feedback" role="status" data-tone={feedback.tone}>
          {feedback.tone === 'ok' ? <Check /> : null}{feedback.text}
        </span>
      ) : null}
    </div>
  );

  return (
    <>
      <SafeNodeToolbar nodeId={node.id} offset={TOOLBAR_OFFSET} className="pointer-events-auto">
        {toolbar}
      </SafeNodeToolbar>
      {menu ? (
        <MenuSurface anchor={menu.anchor} onClose={() => setMenu(null)} width={menu.items === 'more' ? 220 : 280}>
          {menu.items === 'more'
            ? overflow.map((action) => (
              <MenuItem key={action.id} icon={action.icon} label={action.label} tone={action.tone} onClick={() => pickFromMenu(action)} />
            ))
            : menu.items.map((target, index) => (
              <MenuItem key={target.label} icon={index === 0 && target.label === t('nodeToolbar.saveAs') ? undefined : <FolderOpen />} label={target.label} onClick={() => pickFromMenu(target)} />
            ))}
          {menu.items === 'more' && <MenuItem icon={<SlidersHorizontal />} label="自定义工具栏…" onClick={() => { setMenu(null); setCustomizing(true); }} />}
        </MenuSurface>
      ) : null}
      {customizing && <ToolbarPreferencesDialog target="nodeToolbar" items={actions.map(({ id, label }) => ({ id, label }))} onClose={() => setCustomizing(false)} />}
      <UiModal isOpen={video !== null} title={t('nodeToolbar.zoomPreview')} onClose={() => setVideo(null)} widthClassName="w-[min(94vw,1080px)]">
        {video ? <video src={video} className="max-h-[78vh] w-full rounded-lg bg-black object-contain" controls autoPlay playsInline /> : null}
      </UiModal>
    </>
  );
});
