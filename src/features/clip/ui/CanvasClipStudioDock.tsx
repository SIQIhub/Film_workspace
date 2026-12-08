import {
  useEffect,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Folder,
  Loader2,
  Minus,
  Monitor,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ClipCreationIntent,
  ClipGroupDescriptor,
  ClipProject,
  TimelineClip,
} from '../domain/clipProject';
import {
  canSplitAtPlayhead,
  MINIMAX_EDITING_SCENES,
  type ClipAdjustmentPatch,
  type ClipComposerDraftPayload,
  type MiniMaxEditingSceneItem,
} from '../domain/openreelEngineBridge';
import { ClipMultiTrackTimeline } from './ClipMultiTrackTimeline';
import {
  pxPerSecToZoomSlider,
  stepZoomPxPerSec,
  zoomSliderToPxPerSec,
} from './clipTimecode';

interface Props {
  project: ClipProject;
  groups: readonly ClipGroupDescriptor[];
  openGroupIds: readonly string[];
  activeGroup: ClipGroupDescriptor | null;
  playheadSec: number;
  pxPerSec: number;
  fps: number;
  selectedClipIds: readonly string[];
  selectedCreationId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  previewOpen: boolean;
  exportingPercent: number | null;
  draftExportBusy: boolean;
  activeComposerDraft: ClipComposerDraftPayload | null;
  dockHeightPx: number;
  onDockHeightChange: (nextHeightPx: number) => void;
  onChangePxPerSec: (next: number) => void;
  onSelectGroupTab: (groupId: string) => void;
  onCloseGroupTab: (groupId: string) => void;
  onCreateGroup: (role: 'group' | 'assembly') => void;
  onRequestDeleteGroup: (group: ClipGroupDescriptor) => void;
  onLocateGroupOnCanvas: (group: ClipGroupDescriptor) => void;
  onRestoreMaterial: (groupId: string, materialId: string) => void;
  onSplitAtPlayhead: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onExportTimelineDraft: () => void;
  onExportVideoToCanvas: () => void;
  onSelectEditingScene: (scene: MiniMaxEditingSceneItem) => void;
  onAcceptComposerGhostTab: () => void;
  onDismissComposerDraft: () => void;
  onTogglePreview: () => void;
  onSwitchToFullEditor: () => void;
  onCloseDock?: () => void;
  onSeekPlayhead: (sec: number) => void;
  onSelectClip: (clipId: string | null, additive?: boolean) => void;
  onSelectCreation: (creationId: string | null) => void;
  onTrimClipEdge: (clipId: string, edge: 'left' | 'right', deltaSec: number) => void;
  onMoveOrReorderClip: (trackId: string, clipId: string, nextStartSec: number, targetOrderIdx?: number) => void;
  onToggleTrackState: (trackId: string, field: 'locked' | 'hidden' | 'muted' | 'solo') => void;
  onQuoteClipToChat: (clip: TimelineClip) => void;
  onRegenerateClip: (clip: TimelineClip) => void;
  onUpdateClipAdjustment: (clipId: string, patch: ClipAdjustmentPatch) => void;
  onDuplicateClip: (clipId: string) => void;
  onCloseGapBeforeClip: (clipId: string) => void;
  onSeparateClipAudio: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
  onInsertCreationAtTime: (kind: ClipCreationIntent['kind'], startSec: number, trackId: string) => void;
  onQuoteCreationToChat: (intent: ClipCreationIntent) => void;
  onTriggerCreationGenerate: (creationId: string) => void;
  onDeleteCreation: (creationId: string) => void;
}

const RESIZE_DIRECTIONS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;

export function CanvasClipStudioDock({
  project,
  groups,
  openGroupIds,
  activeGroup,
  playheadSec,
  pxPerSec,
  fps,
  selectedClipIds,
  selectedCreationId,
  canUndo,
  canRedo,
  previewOpen,
  exportingPercent,
  draftExportBusy,
  activeComposerDraft,
  dockHeightPx,
  onDockHeightChange,
  onChangePxPerSec,
  onSelectGroupTab,
  onCloseGroupTab,
  onCreateGroup,
  onRequestDeleteGroup,
  onLocateGroupOnCanvas,
  onRestoreMaterial,
  onSplitAtPlayhead,
  onUndo,
  onRedo,
  onExportTimelineDraft,
  onExportVideoToCanvas,
  onSelectEditingScene,
  onAcceptComposerGhostTab,
  onDismissComposerDraft,
  onTogglePreview,
  onSwitchToFullEditor,
  onCloseDock,
  onSeekPlayhead,
  onSelectClip,
  onSelectCreation,
  onTrimClipEdge,
  onMoveOrReorderClip,
  onToggleTrackState,
  onQuoteClipToChat,
  onRegenerateClip,
  onUpdateClipAdjustment,
  onDuplicateClip,
  onCloseGapBeforeClip,
  onSeparateClipAudio,
  onDeleteClip,
  onInsertCreationAtTime,
  onQuoteCreationToChat,
  onTriggerCreationGenerate,
  onDeleteCreation,
}: Props) {
  const [openPopover, setOpenPopover] = useState<'groups' | 'create' | 'scenes' | null>(null);
  const [expandedFolderIds, setExpandedFolderIds] = useState<Record<string, boolean>>({});
  const [adjustingClipId, setAdjustingClipId] = useState<string | null>(null);

  useEffect(() => {
    if (!openPopover) return undefined;
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-dock-popover-zone]')) {
        setOpenPopover(null);
      }
    };
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [openPopover]);

  const splitGate = useMemo(
    () => canSplitAtPlayhead(project, selectedClipIds, playheadSec),
    [project, selectedClipIds, playheadSec],
  );

  const openTabs = useMemo(
    () =>
      openGroupIds
        .map((id) => groups.find((g) => g.id === id))
        .filter((g): g is ClipGroupDescriptor => Boolean(g)),
    [openGroupIds, groups],
  );

  const adjustingClip = useMemo(() => {
    if (!adjustingClipId) return null;
    for (const track of project.timeline.tracks) {
      const found = track.clips.find((c) => c.id === adjustingClipId);
      if (found) return found;
    }
    return null;
  }, [project, adjustingClipId]);

  const handleNorthResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const initH = dockHeightPx;
    const onMove = (moveEvent: PointerEvent) => {
      const dy = startY - moveEvent.clientY;
      onDockHeightChange(Math.min(540, Math.max(196, Math.round(initH + dy))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      data-canvas-overlay=""
      data-clip-studio-presentation="canvas"
      data-canvas-v3-clip-dock="true"
      data-canvas-overlay-ui="true"
      aria-label="画布底部剪辑台停靠坞"
      style={{ height: `${dockHeightPx}px` }}
      className="dark absolute bottom-3 left-3 right-3 z-[10130] flex min-w-[680px] flex-col overflow-visible rounded-2xl border border-[var(--line-strong)] bg-surface/95 font-sans text-text-dark shadow-[var(--shadow-float)] backdrop-blur-2xl"
    >
      {/* 8-Direction Resize Hotzones (`data-clip-dock-resize`) */}
      {RESIZE_DIRECTIONS.map((dir) => (
        <div
          key={dir}
          data-clip-dock-resize={dir}
          onPointerDown={dir.includes('n') ? handleNorthResizePointerDown : undefined}
          className={
            dir === 'n'
              ? 'absolute -top-1 inset-x-4 z-30 h-2 cursor-ns-resize'
              : 'pointer-events-none absolute h-2 w-2'
          }
        />
      ))}

      {/* Active Agent Composer Capsule Strip (`[剪辑台 | / <模式名>]` + `[<当前剪辑组/素材名>]` + `帮我剪辑这组素材 按 Tab 键入`) */}
      {activeComposerDraft ? (
        <div
          data-testid="clip-composer-draft-strip"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              onAcceptComposerGhostTab();
            }
          }}
          className="flex items-center justify-between gap-2 rounded-t-2xl border-b border-[#00c1cd]/25 bg-[#0e1e26]/95 px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-[#00c1cd]"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {activeComposerDraft.chips.map((chip, idx) => (
              <span
                key={`${chip.kind}-${idx}`}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  chip.kind === 'clip-skill'
                    ? 'border border-[#7c5cff]/50 bg-[#7c5cff]/20 text-[#dcd3ff]'
                    : 'border border-[#00c1cd]/40 bg-[#00c1cd]/15 text-[#9ef7ff]'
                }`}
              >
                {chip.kind === 'clip-skill' ? <Sparkles className="h-3 w-3" /> : null}
                <span>[{chip.label}]</span>
              </span>
            ))}
            <button
              type="button"
              onClick={onAcceptComposerGhostTab}
              className="truncate text-[11px] text-white/55 transition hover:text-white/90"
            >
              {activeComposerDraft.ghostPrompt}
            </button>
          </div>
          <button
            type="button"
            aria-label="移除剪辑胶囊草稿"
            onClick={onDismissComposerDraft}
            className="rounded p-0.5 text-white/50 hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-2.5">
        <div className="flex min-w-0 items-center gap-1" data-dock-popover-zone="">
          <div className="relative">
            <button
              type="button"
              data-action-ui-id="clip-studio.canvas.group-list"
              title="项目素材 / 剪辑组"
              aria-label="剪辑组"
              aria-expanded={openPopover === 'groups'}
              onClick={() => setOpenPopover((cur) => (cur === 'groups' ? null : 'groups'))}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
                openPopover === 'groups'
                  ? 'bg-white/15 text-white'
                  : 'text-white/70 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Folder className="h-3.5 w-3.5" />
            </button>

            {openPopover === 'groups' ? (
              <div
                role="dialog"
                aria-label="剪辑组文件夹列表"
                className="absolute bottom-9 left-0 z-50 w-64 rounded-xl border border-white/12 bg-[#1c1f29]/98 p-2 text-xs shadow-[0_20px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl"
              >
                <div className="mb-1.5 flex items-center justify-between border-b border-white/8 pb-1.5 px-1">
                  <span className="font-semibold text-white/90">剪辑组 ({groups.length})</span>
                  <button
                    type="button"
                    title="新建剪辑组"
                    onClick={() => {
                      onCreateGroup('group');
                      setOpenPopover(null);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded hover:bg-white/12"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                {groups.length === 0 ? (
                  <p className="px-1.5 py-3 text-center text-[11px] text-white/45">
                    暂无剪辑组，点击右上角 + 创建
                  </p>
                ) : (
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {groups.map((grp) => {
                      const expanded = Boolean(expandedFolderIds[grp.id]);
                      const clipCount = grp.tracks.reduce((sum, t) => sum + t.clips.length, 0);
                      return (
                        <div key={grp.id} data-clip-folder-id={grp.id} className="rounded-lg bg-white/[0.03] p-1">
                          <div className="flex items-center justify-between gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedFolderIds((prev) => ({ ...prev, [grp.id]: !expanded }))
                              }
                              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-white/55 hover:bg-white/10"
                              aria-label={`展开 ${grp.name}`}
                            >
                              {expanded ? (
                                <ChevronDown className="h-3 w-3" />
                              ) : (
                                <ChevronRight className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                onSelectGroupTab(grp.id);
                                setOpenPopover(null);
                              }}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              <span className="truncate font-medium text-white/90">{grp.name}</span>
                              <span className="shrink-0 rounded bg-white/10 px-1 text-[10px] text-white/60">
                                {grp.clipRole === 'assembly' ? '成片组' : `${clipCount}镜`}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                data-action-ui-id="locate-clip"
                                title="定位到画布"
                                aria-label={`定位 ${grp.name} 到画布`}
                                onClick={() => {
                                  onLocateGroupOnCanvas(grp);
                                  setOpenPopover(null);
                                }}
                                className="flex h-5 w-5 items-center justify-center rounded text-white/55 hover:bg-white/12 hover:text-[#00c1cd]"
                              >
                                <Crosshair className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                data-action-ui-id="delete-clip"
                                title="删除剪辑组"
                                aria-label={`删除 ${grp.name}`}
                                onClick={() => {
                                  onRequestDeleteGroup(grp);
                                  setOpenPopover(null);
                                }}
                                className="flex h-5 w-5 items-center justify-center rounded text-white/55 hover:bg-rose-500/20 hover:text-rose-400"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          {expanded ? (
                            <div className="mt-1 space-y-0.5 border-t border-white/6 pl-5 pt-1">
                              {grp.memberMaterials.length === 0 ? (
                                <p className="py-1 text-[10px] text-white/40">组内暂无关联画布素材</p>
                              ) : (
                                grp.memberMaterials.map((mat) => (
                                  <div
                                    key={mat.id}
                                    className="flex items-center justify-between gap-1 rounded px-1 py-0.5 text-[11px] text-white/70 hover:bg-white/6"
                                  >
                                    <span className="min-w-0 flex-1 truncate">{mat.title}</span>
                                    <div className="flex shrink-0 items-center gap-1">
                                      {mat.removedFromTimeline ? (
                                        <button
                                          type="button"
                                          data-action-ui-id="restore-material"
                                          title="还原到画布/时间线"
                                          aria-label={`还原 ${mat.title}`}
                                          onClick={() => onRestoreMaterial(grp.id, mat.id)}
                                          className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-accent/20 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/30"
                                        >
                                          <RotateCcw className="h-2.5 w-2.5" />
                                          还原到画布
                                        </button>
                                      ) : (
                                        <span className="shrink-0 whitespace-nowrap text-[10px] text-white/40">
                                          已上轨
                                        </span>
                                      )}
                                      <button
                                        type="button"
                                        title={`再次添加 ${mat.title} 到轨道末尾`}
                                        aria-label={`添加 ${mat.title} 到轨道`}
                                        onClick={() => onRestoreMaterial(grp.id, mat.id)}
                                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-accent hover:text-white"
                                      >
                                        <Plus className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </div>
                                ))
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* 2. `+` Create Menu (`新建剪辑组` / `新建成片组`) */}
          <div className="relative">
            <button
              type="button"
              data-action-ui-id="clip-studio.canvas.group-create"
              title="新建剪辑组或成片组"
              aria-label="新建剪辑组菜单"
              aria-expanded={openPopover === 'create'}
              onClick={() => setOpenPopover((cur) => (cur === 'create' ? null : 'create'))}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/75 transition hover:bg-white/10 hover:text-white"
            >
              <Plus className="h-4 w-4" />
            </button>

            {openPopover === 'create' ? (
              <div
                role="menu"
                aria-label="新建剪辑组类型"
                className="absolute bottom-9 left-0 z-50 w-40 rounded-xl border border-white/12 bg-[#1c1f29]/98 p-1 text-xs shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCreateGroup('group');
                    setOpenPopover(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-white/90 hover:bg-white/10"
                >
                  <span>新建剪辑组</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onCreateGroup('assembly');
                    setOpenPopover(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-white/90 hover:bg-white/10"
                >
                  <span>新建成片组</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* 3. Open Clip Group Tabs */}
          <div className="flex max-w-[280px] items-center gap-1 overflow-x-auto">
            {openTabs.map((tab) => {
              const isActive = activeGroup?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  data-action-ui-id="clip-studio.canvas.clip-tab"
                  className={`group/tab flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs transition ${
                    isActive
                      ? 'bg-white/14 font-semibold text-white shadow-inner'
                      : 'text-white/60 hover:bg-white/8 hover:text-white/85'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectGroupTab(tab.id)}
                    className="max-w-[110px] truncate"
                  >
                    {tab.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`关闭标签 ${tab.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseGroupTab(tab.id);
                    }}
                    className="flex h-4 w-4 items-center justify-center rounded opacity-60 transition hover:bg-white/15 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* 4. Vertical Divider */}
          <span className="mx-1 h-3.5 w-px shrink-0 bg-white/10" />

          {/* 5. Strictly Gated Split (Scissors) Button */}
          <span title={splitGate.tooltip} className="inline-flex">
            <button
              type="button"
              data-action-ui-id="clip-studio.canvas.split"
              aria-label="分割片段"
              title={splitGate.tooltip}
              disabled={!splitGate.allowed}
              onClick={onSplitAtPlayhead}
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                splitGate.allowed
                  ? 'text-white hover:bg-[#00c1cd]/20 hover:text-[#00c1cd]'
                  : 'cursor-not-allowed text-white/30'
              }`}
            >
              <Scissors className="h-3.5 w-3.5" />
            </button>
          </span>

          {/* 6. Undo & Redo */}
          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.undo"
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            disabled={!canUndo}
            onClick={onUndo}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
              canUndo ? 'text-white/80 hover:bg-white/10 hover:text-white' : 'cursor-not-allowed text-white/25'
            }`}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.redo"
            aria-label="重做"
            title="重做 (Ctrl+Shift+Z)"
            disabled={!canRedo}
            onClick={onRedo}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
              canRedo ? 'text-white/80 hover:bg-white/10 hover:text-white' : 'cursor-not-allowed text-white/25'
            }`}
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5" data-dock-popover-zone="">
          <div
            data-timeline-zoom-controls=""
            className="mr-0.5 flex items-center gap-0.5"
          >
            <button
              type="button"
              aria-label="缩小时间线"
              title="缩小"
              onClick={() => onChangePxPerSec(stepZoomPxPerSec(pxPerSec, 'out'))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <input
              type="range"
              aria-label="时间线缩放滑块"
              min={0}
              max={100}
              value={pxPerSecToZoomSlider(pxPerSec)}
              onChange={(e) => onChangePxPerSec(zoomSliderToPxPerSec(Number(e.target.value)))}
              className="mx-0.5 h-1 w-[56px] accent-white/80"
            />
            <button
              type="button"
              aria-label="放大时间线"
              title="放大"
              onClick={() => onChangePxPerSec(stepZoomPxPerSec(pxPerSec, 'in'))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.toggle-mode"
            title="切换手动剪辑 (完整时间线界面)"
            aria-label="切换到完整剪辑台"
            onClick={onSwitchToFullEditor}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/70 transition hover:bg-white/10 hover:text-white"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                transform="translate(1.2 1.2) scale(.9)"
                d="M24.189 6.442V2.671l-4.535 2.383V4.91c.002-1.505-1.078-2.411-2.638-2.411H2.64C.993 2.5 0 3.407 0 4.91V8.72L6.354 12 0 15.316v3.8C0 20.595 1 21.5 2.64 21.5h14.373c1.56 0 2.639-.907 2.639-2.382v-.197l4.536 2.409v-3.828L13.64 12 24.19 6.443zM9.982 13.873l7.797 4.083H2.157l7.825-4.083zm7.741-7.828l-7.742 4.057-7.825-4.057h15.567z"
              />
            </svg>
          </button>

          {/* Secondary hidden/accessible hook for automated Studio draft export tests */}
          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.export-draft"
            title="导出时间线草稿"
            aria-label="导出草稿"
            disabled={draftExportBusy}
            onClick={onExportTimelineDraft}
            className="sr-only"
          >
            导出草稿
          </button>

          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.export"
            title={exportingPercent !== null ? `正在导出… ${exportingPercent}%` : '导出'}
            aria-label="导出"
            disabled={exportingPercent !== null}
            onClick={onExportVideoToCanvas}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/70 transition hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            {exportingPercent !== null ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00c1cd]" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
          </button>

          <div className="relative mx-0.5">
            <button
              type="button"
              data-action-ui-id="clip-studio.canvas.editing-skill"
              aria-label="Agent剪辑"
              aria-expanded={openPopover === 'scenes'}
              onClick={() => setOpenPopover((cur) => (cur === 'scenes' ? null : 'scenes'))}
              className="inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/16 bg-transparent px-2.5 text-[12.5px] font-medium leading-4 tracking-[-0.2px] text-white/80 transition hover:bg-white/10 hover:text-white"
            >
              <span>Agent剪辑</span>
            </button>

            {openPopover === 'scenes' ? (
              <div
                role="menu"
                aria-label="Agent剪辑场景菜单"
                className="absolute bottom-9 right-0 z-50 min-w-44 rounded-xl border border-white/14 bg-[#1c1d22]/98 p-1.5 text-xs shadow-[0_24px_56px_rgba(0,0,0,0.7)] backdrop-blur-xl"
              >
                {MINIMAX_EDITING_SCENES.map((scene) => (
                  <button
                    key={scene.id}
                    type="button"
                    role="menuitem"
                    data-editing-scene={scene.id}
                    onClick={() => {
                      onSelectEditingScene(scene);
                      setOpenPopover(null);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium text-white/90 transition hover:bg-white/10"
                  >
                    <span>{scene.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.toggle-preview"
            title="显示或收起预览"
            aria-label="显示或收起预览"
            aria-pressed={previewOpen}
            onClick={onTogglePreview}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
              previewOpen
                ? 'bg-white/14 text-white'
                : 'text-white/65 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Monitor className="h-3.5 w-3.5" />
          </button>

          {/* 6. 关闭 (`×` icon) */}
          {onCloseDock ? (
            <button
              type="button"
              data-action-ui-id="clip-studio.canvas.close"
              title="关闭剪辑台"
              aria-label="关闭剪辑台"
              onClick={onCloseDock}
              className="ml-0.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Floating Quick Clip Adjust Popover when triggered from Dock Context Menu `调整` */}
      {adjustingClip ? (
        <div
          role="dialog"
          aria-label="片段属性快速调整"
          className="absolute bottom-[calc(100%+8px)] left-44 z-50 w-72 rounded-xl border border-white/14 bg-[#1b1e28]/98 p-3 text-xs shadow-2xl backdrop-blur-xl"
        >
          <div className="mb-2 flex items-center justify-between border-b border-white/8 pb-1.5">
            <span className="font-semibold text-white">片段调整</span>
            <button
              type="button"
              onClick={() => setAdjustingClipId(null)}
              className="rounded p-0.5 text-white/55 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-2">
            <label className="flex items-center justify-between gap-2">
              <span className="text-white/70">音量 ({Math.round((adjustingClip.volume ?? 1) * 100)}%)</span>
              <input
                type="range"
                min={0}
                max={200}
                value={Math.round((adjustingClip.volume ?? 1) * 100)}
                onChange={(e) =>
                  onUpdateClipAdjustment(adjustingClip.id, { volume: Number(e.target.value) / 100 })
                }
                className="h-1 w-32 accent-[#00c1cd]"
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span className="text-white/70">倍速 ({(adjustingClip.speed ?? 1).toFixed(2)}x)</span>
              <input
                type="range"
                min={25}
                max={400}
                step={25}
                value={Math.round((adjustingClip.speed ?? 1) * 100)}
                onChange={(e) =>
                  onUpdateClipAdjustment(adjustingClip.id, { speed: Number(e.target.value) / 100 })
                }
                className="h-1 w-32 accent-[#00c1cd]"
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span className="text-white/70">不透明度 ({Math.round((adjustingClip.opacity ?? 1) * 100)}%)</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round((adjustingClip.opacity ?? 1) * 100)}
                onChange={(e) =>
                  onUpdateClipAdjustment(adjustingClip.id, { opacity: Number(e.target.value) / 100 })
                }
                className="h-1 w-32 accent-[#00c1cd]"
              />
            </label>
          </div>
        </div>
      ) : null}

      {/* Multi-Track Interactive Timeline */}
      {openTabs.length === 0 ? (
        <div className="flex flex-1 items-center justify-center gap-3 text-xs text-white/50">
          <span>当前未打开剪辑组标签</span>
          <button
            type="button"
            onClick={() => onCreateGroup('group')}
            className="rounded-lg bg-[#00c1cd]/20 px-2.5 py-1 text-[#00c1cd] hover:bg-[#00c1cd]/30"
          >
            + 新建剪辑组
          </button>
        </div>
      ) : (
        <ClipMultiTrackTimeline
          project={project}
          clipRole={activeGroup?.clipRole ?? 'group'}
          playheadSec={playheadSec}
          pxPerSec={pxPerSec}
          fps={fps}
          selectedClipIds={selectedClipIds}
          selectedCreationId={selectedCreationId}
          onSeekPlayhead={onSeekPlayhead}
          onSelectClip={onSelectClip}
          onSelectCreation={onSelectCreation}
          onTrimClipEdge={onTrimClipEdge}
          onMoveOrReorderClip={onMoveOrReorderClip}
          onToggleTrackState={onToggleTrackState}
          onQuoteClipToChat={onQuoteClipToChat}
          onRegenerateClip={onRegenerateClip}
          onOpenClipAdjust={(clip) => setAdjustingClipId(clip.id)}
          onDuplicateClip={onDuplicateClip}
          onSplitClipAtPlayhead={onSplitAtPlayhead}
          onCloseGapBeforeClip={onCloseGapBeforeClip}
          onSeparateClipAudio={onSeparateClipAudio}
          onDeleteClip={onDeleteClip}
          onInsertCreationAtTime={onInsertCreationAtTime}
          onQuoteCreationToChat={onQuoteCreationToChat}
          onTriggerCreationGenerate={onTriggerCreationGenerate}
          onDeleteCreation={onDeleteCreation}
        />
      )}
    </div>
  );
}
