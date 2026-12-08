import {
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowUpDown,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Captions,
  Film,
  Filter,
  FolderOpen,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Magnet,
  Maximize2,
  Mic,
  Minimize2,
  Minus,
  MousePointer2,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  Search,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Upload,
  UserRound,
  Wand2,
  X,
} from 'lucide-react';
import { pickFiles } from '@/features/canvas/io/pickFiles';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { openGlobalErrorDialog } from '@/features/app/errorDialogEvents';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { useCanvasAgentPanelStore } from '@/features/canvas/agent/ui/agentPanelStore';
import {
  OpenReelAdjustWorkspacePanel,
  OpenReelAudioWorkspacePanel,
  OpenReelFilterLooksWorkspacePanel,
  OpenReelTextCaptionWorkspacePanel,
  OpenReelTransitionsPanel,
  OpenReelWipFeaturePanel,
} from './OpenReelEditorPanels';
import {
  MINIMAX_CLIP_PRESETS,
  type ClipEditingPreset,
} from '../application/clipPresets';
import { useImageModelCatalog } from '@/features/canvas/application/modelCatalog';
import { useVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';
import {
  SEEDANCE_REFERENCE_MODES,
  readClipMediaDuration,
  type CanvasDiscoveredAsset,
} from '../application/seedanceGenerationBridge';
import {
  buildDefaultTimelineDraftSavePath,
  createDefaultDraftSettings,
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_COLOR_GRADING,
  type ClipCreationIntent,
  type ClipDraftSettings,
  type ClipGroupDescriptor,
  type ClipProject,
  type ClipTransform,
  type TimelineClip,
} from '../domain/clipProject';
import {
  canSplitAtPlayhead,
  MINIMAX_EDITING_SCENES,
  type ClipAdjustmentPatch,
  type ClipComposerDraftPayload,
  type MiniMaxEditingSceneItem,
} from '../domain/openreelEngineBridge';
import { ClipCompositePreviewStage } from './ClipCompositePreviewStage';
import { ClipMultiTrackTimeline } from './ClipMultiTrackTimeline';
import {
  formatRulerTick,
  formatTimecodeHMSF,
  pxPerSecToZoomSlider,
  stepZoomPxPerSec,
  zoomSliderToPxPerSec,
} from './clipTimecode';

type EditorTopTabId =
  | 'media'
  | 'audio'
  | 'subtitle'
  | 'sticker'
  | 'effect'
  | 'transition'
  | 'caption'
  | 'translate'
  | 'filter'
  | 'adjust'
  | 'template'
  | 'avatar'
  | 'library';

type MediaSubNavId = 'import-media' | 'import-subdraft' | 'mine' | 'ai' | 'cloud' | 'official';

interface Props {
  project: ClipProject;
  projectSummaryText: string;
  groups: readonly ClipGroupDescriptor[];
  activeGroup: ClipGroupDescriptor | null;
  canvasAssets: readonly CanvasDiscoveredAsset[];
  playheadSec: number;
  durationSec: number;
  isPlaying: boolean;
  pxPerSec: number;
  fps: number;
  selectedClipIds: readonly string[];
  selectedCreationId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  exportingPercent: number | null;
  draftExportBusy: boolean;
  seedanceGeneratingId: string | null;
  activeComposerDraft: ClipComposerDraftPayload | null;
  canSwitchToCanvasDock: boolean;
  onSwitchToCanvasDock: () => void;
  onClose?: () => void;
  onSelectGroupTab: (groupId: string) => void;
  onCreateGroup: (role: 'group' | 'assembly') => void;
  onTogglePlay: () => void;
  onSeekPlayhead: (sec: number) => void;
  onChangePxPerSec: (next: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtPlayhead: () => void;
  onExportTimelineDraft: () => void;
  onExportVideoToCanvas: () => void;
  onSelectEditingScene: (scene: MiniMaxEditingSceneItem) => void;
  onAcceptComposerGhostTab: () => void;
  onDismissComposerDraft: () => void;
  onAddMediaAndPlace: (input: {
    url: string;
    title: string;
    kind: 'video' | 'image' | 'audio';
    durationSeconds: number;
    nodeId?: string;
    assetId?: string;
    thumbnailUrl?: string;
  }) => void;
  onAddMediaOnly: (input: { url: string; title: string; durationSeconds?: number; kind?: 'video' | 'image' | 'audio'; thumbnailUrl?: string }) => void;
  onPlaceExistingMedia: (mediaId: string, duration: number) => void;
  onAddSubtitleAtPlayhead: (text: string) => void;
  onCreateNewAiSlotAtPlayhead: () => ClipCreationIntent;
  onUpdateDraftSettings: (patch: Partial<ClipDraftSettings>) => void;
  onReframe: () => void;
  onSelectClip: (clipId: string | null, additive?: boolean) => void;
  onSelectCreation: (creationId: string | null) => void;
  onTrimClipEdge: (clipId: string, edge: 'left' | 'right', deltaSec: number) => void;
  onMoveOrReorderClip: (trackId: string, clipId: string, nextStartSec: number, targetOrderIdx?: number) => void;
  onToggleTrackState: (trackId: string, field: 'locked' | 'hidden' | 'muted' | 'solo') => void;
  onQuoteClipToChat: (clip: TimelineClip) => void;
  onRegenerateClip: (clip: TimelineClip) => void;
  onUpdateClipAdjustment: (clipId: string, patch: ClipAdjustmentPatch) => void;
  onUpdateCreationSlot: (creationId: string, patch: Partial<Omit<ClipCreationIntent, 'id'>>) => void;
  onRunSeedanceGenerate: (input: {
    creationId: string;
    prompt: string;
    genMediaType: 'video' | 'image';
    genMode: 'free' | 'local-edit';
    referenceMode: 'omni' | 'first-last' | 'motion';
    modelId: string;
    referenceAssetIds: string[];
  }) => void;
  onCutSilences: (clipId?: string) => void;
  onDuplicateClip: (clipId: string) => void;
  onCloseGapBeforeClip: (clipId: string) => void;
  onSeparateClipAudio: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
  onInsertCreationAtTime: (kind: ClipCreationIntent['kind'], startSec: number, trackId: string) => void;
  onQuoteCreationToChat: (intent: ClipCreationIntent) => void;
  onDeleteCreation: (creationId: string) => void;
  onUpdateStageTransform: (target: { kind: 'clip' | 'creation'; id: string }, next: Partial<ClipTransform>) => void;
}

const EDITOR_TOP_TABS: ReadonlyArray<{ id: EditorTopTabId; label: string; icon: typeof Film }> = [
  { id: 'media', label: '素材', icon: Film },
  { id: 'audio', label: '音频', icon: Music },
  { id: 'subtitle', label: '文本', icon: Type },
  { id: 'sticker', label: '贴纸', icon: Smile },
  { id: 'effect', label: '特效', icon: Sparkles },
  { id: 'transition', label: '转场', icon: Layers },
  { id: 'caption', label: '字幕', icon: Captions },
  { id: 'translate', label: '视频翻译', icon: Wand2 },
  { id: 'filter', label: '滤镜', icon: Palette },
  { id: 'adjust', label: '调节', icon: SlidersHorizontal },
  { id: 'template', label: '模板', icon: LayoutGrid },
  { id: 'avatar', label: '数字人', icon: UserRound },
  { id: 'library', label: '图库', icon: FolderOpen },
];

export function ClipEditorNleView({
  project,
  projectSummaryText,
  groups,
  activeGroup,
  canvasAssets,
  playheadSec,
  durationSec,
  isPlaying,
  pxPerSec,
  fps,
  selectedClipIds,
  selectedCreationId,
  canUndo,
  canRedo,
  exportingPercent,
  draftExportBusy,
  seedanceGeneratingId,
  activeComposerDraft,
  canSwitchToCanvasDock,
  onSwitchToCanvasDock,
  onClose,
  onSelectGroupTab,
  onCreateGroup,
  onTogglePlay,
  onSeekPlayhead,
  onChangePxPerSec,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onExportTimelineDraft,
  onExportVideoToCanvas,
  onSelectEditingScene,
  onAcceptComposerGhostTab,
  onDismissComposerDraft,
  onAddMediaAndPlace,
  onAddMediaOnly,
  onPlaceExistingMedia,
  onAddSubtitleAtPlayhead,
  onCreateNewAiSlotAtPlayhead,
  onUpdateDraftSettings,
  onReframe,
  onSelectClip,
  onSelectCreation,
  onTrimClipEdge,
  onMoveOrReorderClip,
  onToggleTrackState,
  onQuoteClipToChat,
  onRegenerateClip,
  onUpdateClipAdjustment,
  onUpdateCreationSlot,
  onRunSeedanceGenerate,
  onCutSilences,
  onDuplicateClip,
  onCloseGapBeforeClip,
  onSeparateClipAudio,
  onDeleteClip,
  onInsertCreationAtTime,
  onQuoteCreationToChat,
  onDeleteCreation,
  onUpdateStageTransform,
}: Props) {
  // Left assistant is unified with the main Canvas Agent Panel
  const [assistantWidth, setAssistantWidth] = useState<number>(286);

  const [activeTopTab, setActiveTopTab] = useState<EditorTopTabId>('media');
  const [activeSubNav, setActiveSubNav] = useState<MediaSubNavId>('import-media');
  const [importTreeExpanded, setImportTreeExpanded] = useState<boolean>(true);
  const [aiTypeFilter, setAiTypeFilter] = useState<'video' | 'image'>('video');
  const imageModels = useImageModelCatalog();
  const videoModels = useVideoModelCatalog();
  const [searchFilename, setSearchFilename] = useState<string>('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [browserWidth, setBrowserWidth] = useState<number>(480);
  const [inspectorWidth, setInspectorWidth] = useState<number>(308);
  const [timelineHeightPct, setTimelineHeightPct] = useState<number>(43);

  const [sceneMenuOpen, setSceneMenuOpen] = useState<boolean>(false);
  const [subtitleDraft, setSubtitleDraft] = useState<string>('关键分镜台词字幕');
  const [timelineMarkers, setTimelineMarkers] = useState<number[]>([]);
  const [activeToolMode, setActiveToolMode] = useState<'select' | 'razor'>('select');
  const [toolMenuOpen, setToolMenuOpen] = useState<boolean>(false);

  const [mainTrackMagnet, setMainTrackMagnet] = useState<boolean>(true);
  const [autoSnap, setAutoSnap] = useState<boolean>(true);
  const [linkageEnabled, setLinkageEnabled] = useState<boolean>(true);

  const [refPickerOpen, setRefPickerOpen] = useState<boolean>(false);

  const settings = useMemo(
    () => project.settings ?? createDefaultDraftSettings(project.name ?? '未命名主体'),
    [project.settings, project.name],
  );

  const splitGate = useMemo(
    () => canSplitAtPlayhead(project, selectedClipIds, playheadSec),
    [project, selectedClipIds, playheadSec],
  );

  const placedMediaIds = useMemo(
    () => new Set(project.timeline.tracks.flatMap((t) => t.clips.map((c) => c.mediaId))),
    [project.timeline.tracks],
  );

  const placedSourceNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of project.mediaLibrary.items) {
      if (item.sourceNodeId && placedMediaIds.has(item.id)) {
        ids.add(item.sourceNodeId);
      }
    }
    return ids;
  }, [project.mediaLibrary.items, placedMediaIds]);

  const selectedClip = useMemo((): TimelineClip | null => {
    if (!selectedClipIds.length) return null;
    for (const track of project.timeline.tracks) {
      const hit = track.clips.find((c) => c.id === selectedClipIds[0]);
      if (hit) return hit;
    }
    return null;
  }, [project.timeline.tracks, selectedClipIds]);

  const selectedCreation = useMemo((): ClipCreationIntent | null => {
    if (!selectedCreationId) return null;
    return (
      (project.timeline.creationIntents ?? []).find(
        (c) => c.id === selectedCreationId && c.status !== 'filled',
      ) ?? null
    );
  }, [project.timeline.creationIntents, selectedCreationId]);
  const generationModels = ((selectedCreation?.genMediaType ?? aiTypeFilter) === 'image' ? imageModels : videoModels)
    .filter((model) => model.usable);

  const inspectorMode: 'seedance' | 'clip' | 'draft' =
    selectedCreation || (activeTopTab === 'media' && activeSubNav === 'ai')
      ? 'seedance'
      : selectedClip || activeTopTab === 'adjust'
        ? 'clip'
        : 'draft';

  // Unified material list for `导入 -> 素材` (combines project.mediaLibrary.items + any un-imported canvasAssets)
  const unifiedImportMaterials = useMemo(() => {
    const list: Array<{
      id: string;
      mediaId?: string;
      nodeId?: string;
      assetId?: string;
      title: string;
      url: string;
      thumbnailUrl?: string;
      durationSeconds: number;
      kind: 'video' | 'image' | 'audio';
      addedToTimeline: boolean;
    }> = [];

    const seenNodeIds = new Set<string>();
    const seenUrls = new Set<string>();

    for (const item of project.mediaLibrary.items) {
      if (item.sourceNodeId) seenNodeIds.add(item.sourceNodeId);
      if (item.url) seenUrls.add(item.url);
      list.push({
        id: item.id,
        mediaId: item.id,
        nodeId: item.sourceNodeId,
        assetId: item.assetId,
        title: item.title ?? item.id,
        url: item.url ?? '',
        thumbnailUrl: item.thumbnailUrl ?? (item.kind === 'image' ? item.url : undefined),
        durationSeconds: item.durationSeconds ?? 0,
        kind: item.kind ?? 'video',
        addedToTimeline: placedMediaIds.has(item.id),
      });
    }

    for (const ca of canvasAssets) {
      if (seenNodeIds.has(ca.nodeId) || (ca.url && seenUrls.has(ca.url))) continue;
      list.push({
        id: ca.id,
        nodeId: ca.nodeId,
        assetId: ca.assetId,
        title: ca.title,
        url: ca.url,
        thumbnailUrl: ca.thumbnailUrl,
        durationSeconds: ca.durationSeconds,
        kind: ca.kind,
        addedToTimeline: placedSourceNodeIds.has(ca.nodeId),
      });
    }

    const q = searchFilename.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => m.title.toLowerCase().includes(q));
  }, [project.mediaLibrary.items, canvasAssets, placedMediaIds, placedSourceNodeIds, searchFilename]);

  const handleImportExternalFiles = async () => {
    const failed: string[] = [];
    for (const file of await pickFiles({ accept: 'video/*,audio/*,image/*', multiple: true })) {
      const probe = URL.createObjectURL(file);
      try {
        const isAudio = file.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name);
        const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(file.name);
        const kind: 'video' | 'image' | 'audio' = isAudio ? 'audio' : isImage ? 'image' : 'video';
        const durationSeconds = await readClipMediaDuration(probe, kind);
        if (isImage) (await createImageBitmap(file)).close();
        const url = await persistAssetBlob(file);
        onAddMediaOnly({ url, title: file.name, durationSeconds, kind, thumbnailUrl: isImage ? url : undefined });
      } catch (error) {
        failed.push(file.name + '：' + (error instanceof Error ? error.message : String(error)));
      } finally {
        URL.revokeObjectURL(probe);
      }
    }
    if (failed.length) openGlobalErrorDialog({ title: '部分剪辑素材无法导入', message: failed.join('\n') });
  };

  const applyPresetToScopedAgent = (
    preset: Pick<ClipEditingPreset, 'id' | 'skillHint' | 'promptStarter'>,
  ) => {
    try {
      const store = useCanvasAgentPanelStore.getState();
      store.setOpen(true);
      store.setActiveView('conversation');
    } catch {
      // Headless fallback
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('osc:commit-clip-composer-draft', {
          detail: {
            tabAcceptText: preset.promptStarter,
            skillHint: preset.skillHint,
          },
        }),
      );
    }
  };

  const handleColResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    target: 'assistant' | 'browser' | 'inspector',
  ) => {
    event.preventDefault();
    const startX = event.clientX;
    const initW =
      target === 'assistant'
        ? assistantWidth
        : target === 'browser'
          ? browserWidth
          : inspectorWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (target === 'assistant') {
        setAssistantWidth(Math.min(420, Math.max(240, Math.round(initW + dx))));
      } else if (target === 'browser') {
        setBrowserWidth(Math.min(680, Math.max(320, Math.round(initW + dx))));
      } else {
        setInspectorWidth(Math.min(440, Math.max(260, Math.round(initW - dx))));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleRowResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const initPct = timelineHeightPct;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const onMove = (moveEvent: PointerEvent) => {
      const dy = startY - moveEvent.clientY;
      const nextPct = Math.min(62, Math.max(26, Math.round(initPct + (dy / vh) * 100)));
      setTimelineHeightPct(nextPct);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // All referenceable candidates for Seedance `[+ 参考]`
  const referenceCandidates = useMemo(() => {
    const list: Array<{ id: string; label: string; kind: 'video' | 'image' | 'audio'; token: string }> = [];
    let vidIdx = 1;
    let imgIdx = 1;
    for (const item of project.mediaLibrary.items) {
      const k = item.kind ?? 'video';
      const token = k === 'image' ? `@图片${imgIdx++}` : `@视频${vidIdx++}`;
      list.push({
        id: item.assetId ?? item.id,
        label: item.title ?? item.id,
        kind: k,
        token,
      });
    }
    for (const ca of canvasAssets) {
      if (list.some((x) => x.id === (ca.assetId ?? ca.id))) continue;
      const token = ca.kind === 'image' ? `@图片${imgIdx++}` : `@视频${vidIdx++}`;
      list.push({
        id: ca.assetId ?? ca.id,
        label: ca.title,
        kind: ca.kind,
        token,
      });
    }
    return list;
  }, [project.mediaLibrary.items, canvasAssets]);

  return (
    <div
      data-canvas-overlay=""
      data-clip-studio-presentation="editor"
      aria-label="剪辑工作区"
      className="dark flex h-full w-full min-h-0 flex-row overflow-hidden bg-[#131417] font-sans text-[#e5e6eb] select-none"
    >
      {/* Hidden Project Summary Hook for Automated Diagnostics */}
      <span className="sr-only" data-testid="clip-project-summary">
        {projectSummaryText}
      </span>

      {/* =====================================================================
          RIGHT MAIN NLE COLUMN (Quadrants 2, 3, 4 on Top + Quadrant 5 Timeline on Bottom)
         ===================================================================== */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Active Composer Capsule Strip (when triggered from Agent剪辑) */}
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
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#00c1cd]/25 bg-[#0e1e26] px-3 py-1 text-xs outline-none"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {activeComposerDraft.chips.map((chip, idx) => (
                <span
                  key={`${chip.kind}-${idx}`}
                  className="inline-flex items-center gap-1 rounded bg-[#00c1cd]/20 px-2 py-0.5 text-[11px] font-medium text-[#9ef7ff]"
                >
                  [{chip.label}]
                </span>
              ))}
              <button
                type="button"
                onClick={onAcceptComposerGhostTab}
                className="text-[11px] text-white/60 hover:text-white"
              >
                {activeComposerDraft.ghostPrompt}
              </button>
            </div>
            <button
              type="button"
              onClick={onDismissComposerDraft}
              className="rounded p-0.5 text-white/50 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {/* UPPER 3-QUADRANT REGION: Quadrant 2 (Asset Browser) | Quadrant 3 (Player) | Quadrant 4 (Inspector) */}
        <div
          style={{ height: `${100 - timelineHeightPct}%` }}
          className="flex min-h-[260px] w-full overflow-hidden"
        >
          {/* -----------------------------------------------------------------
              QUADRANT 2 (Top-Left): Timeline Studio 12-Tab Resource & Import Panel (Fig 1 & Fig 2)
             ----------------------------------------------------------------- */}
          <section
            aria-label="剪辑资源与素材管理面板"
            style={{ width: `${browserWidth}px` }}
            className="flex shrink-0 flex-col overflow-hidden bg-[#1c1d22]"
          >
            {/* Top 12-Icon Tab Bar (`素材`, `音频`, `文本`, `贴纸`, `特效`, `转场`, `字幕`, `视频翻译`, `滤镜`, `调节`, `模板`, `数字人`, `图库`) */}
            <header className="flex h-[50px] shrink-0 items-center justify-between border-b border-[var(--line)] bg-chrome px-2">
              <nav
                aria-label="顶部素材功能栏"
                className="no-scrollbar flex flex-1 items-center gap-0.5 overflow-x-auto"
              >
                {EDITOR_TOP_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTopTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setActiveTopTab(tab.id);
                        if (tab.id === 'media' && activeSubNav === 'ai') {
                          // keep current sub-nav
                        }
                      }}
                      className={`flex h-10 min-w-[42px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 text-[10.5px] transition ${
                        active
                          ? 'text-[#00c1cd] font-semibold'
                          : 'text-white/60 hover:bg-white/[0.04] hover:text-white/90'
                      }`}
                    >
                      <Icon className={`h-4 w-4 ${active ? 'text-[#00c1cd]' : ''}`} />
                      <span className="whitespace-nowrap">{tab.label}</span>
                    </button>
                  );
                })}
              </nav>
            </header>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {activeTopTab === 'media' ? (
                <>
                  <aside
                    aria-label="素材库分类树"
                    className="flex w-[108px] shrink-0 flex-col gap-1 border-r border-white/[0.06] bg-[#18191d] p-2 text-xs"
                  >
                    {/* 1. 导入 (Expandable) */}
                    <div>
                      <button
                        type="button"
                        onClick={() => setImportTreeExpanded((v) => !v)}
                        className={`flex h-8 w-full items-center justify-between rounded-md px-2.5 text-xs font-medium transition ${
                          activeSubNav === 'import-media' || activeSubNav === 'import-subdraft'
                            ? 'bg-[#25272e] text-[#00c1cd]'
                            : 'text-white/80 hover:bg-white/[0.05]'
                        }`}
                      >
                        <span>导入</span>
                        {importTreeExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5 opacity-70" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                        )}
                      </button>

                      {importTreeExpanded ? (
                        <div className="mt-0.5 flex flex-col gap-0.5 pl-2">
                          <button
                            type="button"
                            onClick={() => setActiveSubNav('import-media')}
                            className={`flex h-7 w-full items-center rounded-md px-2.5 text-left text-xs transition ${
                              activeSubNav === 'import-media'
                                ? 'font-semibold text-[#00c1cd]'
                                : 'text-white/65 hover:text-white'
                            }`}
                          >
                            素材
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveSubNav('import-subdraft')}
                            className={`flex h-7 w-full items-center rounded-md px-2.5 text-left text-xs transition ${
                              activeSubNav === 'import-subdraft'
                                ? 'font-semibold text-[#00c1cd]'
                                : 'text-white/65 hover:text-white'
                            }`}
                          >
                            子草稿
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {/* 2. 我的 */}
                    <button
                      type="button"
                      onClick={() => setActiveSubNav('mine')}
                      className={`flex h-8 w-full items-center justify-between rounded-md px-2.5 text-xs font-medium transition ${
                        activeSubNav === 'mine'
                          ? 'bg-[#25272e] text-[#00c1cd]'
                          : 'bg-[#25272e]/60 text-white/80 hover:bg-[#25272e]'
                      }`}
                    >
                      <span>我的</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </button>

                    {/* 3. AI 生成 */}
                    <button
                      type="button"
                      onClick={() => setActiveSubNav('ai')}
                      className={`flex h-8 w-full items-center justify-between rounded-md px-2.5 text-xs font-medium transition ${
                        activeSubNav === 'ai'
                          ? 'bg-[#25272e] text-[#00c1cd]'
                          : 'bg-[#25272e]/60 text-white/80 hover:bg-[#25272e]'
                      }`}
                    >
                      <span>AI 生成</span>
                    </button>

                    {/* 4. 云素材 */}
                    <button
                      type="button"
                      onClick={() => setActiveSubNav('cloud')}
                      className={`flex h-8 w-full items-center justify-between rounded-md px-2.5 text-xs font-medium transition ${
                        activeSubNav === 'cloud'
                          ? 'bg-[#25272e] text-[#00c1cd]'
                          : 'bg-[#25272e]/60 text-white/80 hover:bg-[#25272e]'
                      }`}
                    >
                      <span>云素材</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </button>

                    {/* 5. 官方素材 */}
                    <button
                      type="button"
                      onClick={() => setActiveSubNav('official')}
                      className={`flex h-8 w-full items-center justify-between rounded-md px-2.5 text-xs font-medium transition ${
                        activeSubNav === 'official'
                          ? 'bg-[#25272e] text-[#00c1cd]'
                          : 'bg-[#25272e]/60 text-white/80 hover:bg-[#25272e]'
                      }`}
                    >
                      <span>官方素材</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                    </button>
                  </aside>

                  {/* Right Content Area of `素材` */}
                  <div className="ui-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
                    {activeSubNav === 'ai' ? (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2">
                          {(['video', 'image'] as const).map((kind) => {
                            const active = aiTypeFilter === kind;
                            return (
                              <button
                                key={kind}
                                type="button"
                                onClick={() => setAiTypeFilter(kind)}
                                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                                  active
                                    ? 'bg-white/15 text-white'
                                    : 'bg-white/[0.04] text-white/55 hover:text-white/85'
                                }`}
                              >
                                {kind === 'video' ? '视频' : '图片'}
                              </button>
                            );
                          })}
                        </div>

                        <p className="text-[11px] text-white/50">
                          <span className="text-[#00c1cd]">同步</span> 即可查看 AI 生成的历史记录
                        </p>

                        <div className="flex flex-wrap gap-3 pt-1">
                          <div className="flex flex-col gap-1.5">
                            <div
                              data-testid="new-ai-clip-card"
                              role="button"
                              tabIndex={0}
                              onClick={() => onCreateNewAiSlotAtPlayhead()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  onCreateNewAiSlotAtPlayhead();
                                }
                              }}
                              className="group relative flex h-[74px] w-[124px] cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-white/12 bg-gradient-to-br from-[#2b3040] via-[#343b52] to-[#4e5878] shadow-md transition hover:border-[#00c1cd]"
                            >
                              <div className="flex h-8 w-9 items-center justify-center rounded-lg border border-white/25 bg-black/25 text-white">
                                <Play className="h-3.5 w-3.5 fill-current" />
                                <Plus className="-ml-0.5 h-3 w-3 stroke-[2.5]" />
                              </div>
                            </div>
                            <span className="text-xs text-white/85">新建 AI 片段</span>
                          </div>

                          {/* Existing pending AI slots */}
                          {(project.timeline.creationIntents ?? [])
                            .filter((c) => c.status !== 'filled')
                            .map((intent) => (
                              <div key={intent.id} className="flex flex-col gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onSelectClip(null);
                                    onSelectCreation(intent.id);
                                  }}
                                  className={`relative flex h-[74px] w-[124px] flex-col items-center justify-center rounded-xl border p-2 text-center transition ${
                                    selectedCreationId === intent.id
                                      ? 'border-[#00c1cd] bg-[#00c1cd]/15'
                                      : 'border-white/12 bg-[#23252d] hover:border-white/30'
                                  }`}
                                >
                                  <Sparkles className="h-4 w-4 text-[#00c1cd]" />
                                  <span className="mt-1 font-mono text-[10px] text-white/70">
                                    {formatRulerTick(intent.duration)}
                                  </span>
                                </button>
                                <span className="max-w-[124px] truncate text-xs text-white/80">
                                  {intent.label}
                                </span>
                              </div>
                            ))}
                        </div>
                      </div>
                    ) : (
                      <div className="flex min-h-0 flex-1 flex-col gap-3">
                        <div className="flex items-center gap-2">
                          <div className="inline-flex h-7 shrink-0 items-center rounded-full bg-[#262830] p-0.5">
                            <button
                              type="button"
                              aria-label="导入素材"
                              onClick={() => void handleImportExternalFiles()}
                              className="inline-flex h-6 items-center gap-1.5 rounded-l-full px-2.5 text-xs font-medium text-white transition hover:bg-white/10"
                            >
                              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#00c1cd] text-black">
                                <Plus className="h-3 w-3 stroke-[2.5]" />
                              </span>
                              <span>导入</span>
                            </button>
                            <span className="h-3.5 w-px bg-white/12" />
                            <button
                              type="button"
                              title="批量导入画布与本地素材"
                              onClick={() => void handleImportExternalFiles()}
                              className="inline-flex h-6 items-center justify-center rounded-r-full px-2 text-white/75 hover:bg-white/10 hover:text-white"
                            >
                              <LayoutGrid className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {/* Search Filename Input */}
                          <div className="relative min-w-0 flex-1">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
                            <input
                              type="text"
                              aria-label="搜索文件名"
                              value={searchFilename}
                              onChange={(e) => setSearchFilename(e.target.value)}
                              placeholder="搜索文件名"
                              className="h-7 w-full rounded-md border border-white/[0.07] bg-[#141519] pl-8 pr-2.5 text-xs text-white placeholder:text-white/35 outline-none focus:border-[#00c1cd]/60"
                            />
                          </div>

                          {/* Right View / Sort / Filter Icons */}
                          <div className="flex shrink-0 items-center gap-1 text-white/60">
                            <button
                              type="button"
                              title={viewMode === 'grid' ? '切换列表视图' : '切换网格视图'}
                              onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
                              className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/10 hover:text-white"
                            >
                              {viewMode === 'grid' ? (
                                <LayoutGrid className="h-3.5 w-3.5" />
                              ) : (
                                <List className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              title="排序素材"
                              className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/10 hover:text-white"
                            >
                              <ArrowUpDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="筛选素材类型"
                              className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/10 hover:text-white"
                            >
                              <Filter className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="text-xs font-medium text-white/80">全部</div>

                        {unifiedImportMaterials.length === 0 ? (
                          <div
                            onClick={() => void handleImportExternalFiles()}
                            role="button"
                            tabIndex={0}
                            className="flex min-h-[160px] flex-1 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/12 bg-white/[0.02] p-6 text-center transition hover:border-[#00c1cd]/50 hover:bg-white/[0.04]"
                          >
                            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#00c1cd]/15 text-[#00c1cd]">
                              <Plus className="h-5 w-5" />
                            </div>
                            <div className="text-xs font-medium text-white/85">
                              点击「+ 导入」添加外部素材，或自动同步画布中的视频/图片节点
                            </div>
                          </div>
                        ) : (
                          <div
                            className={
                              viewMode === 'grid'
                                ? 'grid grid-cols-2 gap-3 sm:grid-cols-3'
                                : 'flex flex-col gap-2'
                            }
                          >
                            {unifiedImportMaterials.map((item) => (
                              <div
                                key={item.id}
                                className="group/card flex flex-col gap-1.5"
                              >
                                <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-white/10 bg-[#101217] transition group-hover/card:border-[#00c1cd]/70">
                                  {item.thumbnailUrl ? (
                                    <AssetMedia
                                      source={item.thumbnailUrl}
                                      kind="image"
                                      alt={item.title}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : item.url && (item.kind === 'video' || item.kind === 'image') ? (
                                    <AssetMedia
                                      source={item.url}
                                      kind={item.kind}
                                      alt={item.title}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#16222f] via-[#1c2333] to-[#12151e]">
                                      <Film className="h-6 w-6 text-white/25" />
                                    </div>
                                  )}

                                  {/* Top-Left `已添加` Badge */}
                                  {item.addedToTimeline ? (
                                    <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white/90">
                                      已添加
                                    </span>
                                  ) : null}

                                  <span className="absolute right-1.5 top-1.5 rounded bg-black/65 px-1 py-0.5 font-mono text-[10px] text-white/90">
                                    {item.durationSeconds ? formatRulerTick(Math.round(item.durationSeconds)) : '时长待确认'}
                                  </span>

                                  {/* Bottom-Right Watermark `LibTV` */}
                                  <span className="pointer-events-none absolute bottom-1 right-1.5 text-[9px] font-semibold tracking-tight text-white/70 drop-shadow">
                                    LibTV
                                  </span>

                                  {/* Bottom-Right Cyan `+` Add-to-Timeline Button (Visible on hover or focus) */}
                                  <button
                                    type="button"
                                    title={`添加 ${item.title} 到时间线`}
                                    aria-label={`添加 ${item.title} 到时间线`}
                                    onClick={async () => {
                                      try {
                                        const duration = item.durationSeconds || await readClipMediaDuration(item.url, item.kind);
                                        if (item.mediaId) onPlaceExistingMedia(item.mediaId, duration);
                                        else onAddMediaAndPlace({ ...item, durationSeconds: duration });
                                      } catch (cause) {
                                        openGlobalErrorDialog({ title: '无法添加到时间线', message: String(cause) });
                                      }
                                    }}
                                    className="absolute bottom-1.5 right-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-[#00c1cd] text-black opacity-0 shadow-md transition group-hover/card:opacity-100 focus:opacity-100"
                                  >
                                    <Plus className="h-4 w-4 stroke-[2.5]" />
                                  </button>
                                </div>

                                <span
                                  className="truncate text-[11.5px] text-white/75"
                                  title={item.title}
                                >
                                  {item.title}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : activeTopTab === 'audio' ? (
                <OpenReelAudioWorkspacePanel
                  playheadSec={playheadSec}
                  fps={fps}
                  selectedClip={selectedClip}
                  onAddAudioMediaAndPlace={(input) => onAddMediaAndPlace(input)}
                  onCutSilences={onCutSilences}
                  onSeparateClipAudio={onSeparateClipAudio}
                />
              ) : activeTopTab === 'subtitle' || activeTopTab === 'caption' ? (
                <OpenReelTextCaptionWorkspacePanel
                  playheadSec={playheadSec}
                  fps={fps}
                  subtitleDraft={subtitleDraft}
                  onChangeSubtitleDraft={setSubtitleDraft}
                  onAddSubtitleAtPlayhead={(text) => onAddSubtitleAtPlayhead(text)}
                />
              ) : activeTopTab === 'transition' ? (
                <OpenReelTransitionsPanel
                  selectedClip={selectedClip}
                  onUpdateClipAdjustment={onUpdateClipAdjustment}
                />
              ) : activeTopTab === 'effect' || activeTopTab === 'filter' ? (
                <OpenReelFilterLooksWorkspacePanel
                  mode={activeTopTab === 'filter' ? 'filter' : 'effect'}
                  selectedClip={selectedClip}
                  onUpdateClipAdjustment={onUpdateClipAdjustment}
                />
              ) : activeTopTab === 'adjust' ? (
                <OpenReelAdjustWorkspacePanel
                  selectedClip={selectedClip}
                  onUpdateClipAdjustment={onUpdateClipAdjustment}
                />
              ) : (
                <OpenReelWipFeaturePanel
                  featureName={
                    EDITOR_TOP_TABS.find((t) => t.id === activeTopTab)?.label ?? '扩展模块'
                  }
                  description="该模块（数字人 / 模板 / 贴纸 / 视频翻译 / 图库）正在接入中，当前可使用素材、音频、文本、字幕、特效、转场、滤镜与调节面板。"
                />
              )}
            </div>
          </section>

          {/* Vertical Splitter (Browser <-> Player) */}
          <div
            onPointerDown={(e) => handleColResize(e, 'browser')}
            className="w-[3px] shrink-0 cursor-col-resize bg-black/50 transition-colors hover:bg-[#00c1cd]/60"
          />

          {/* -----------------------------------------------------------------
              QUADRANT 3 (Top-Center): Player (`播放器-时间线01`) (Exact Fig 1)
             ----------------------------------------------------------------- */}
          <section
            aria-label="播放器-时间线01"
            className="flex min-w-[280px] flex-1 flex-col overflow-hidden bg-[#18191d]"
          >
            {/* Header: `播放器-时间线01` + Right Menu */}
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] px-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-medium text-white/90">播放器-时间线01</span>
                <select
                  aria-label="当前剪辑组选择"
                  value={activeGroup?.id ?? ''}
                  onChange={(e) => {
                    if (e.target.value === '__new_group__') onCreateGroup('group');
                    else if (e.target.value === '__new_assembly__') onCreateGroup('assembly');
                    else onSelectGroupTab(e.target.value);
                  }}
                  className="rounded border border-white/10 bg-[#23252d] px-2 py-0.5 text-[11px] text-white/80 outline-none hover:border-white/25"
                >
                  {groups.map((g) => (
                    <option key={g.id} value={g.id} className="bg-[#18191d]">
                      {g.name}
                    </option>
                  ))}
                  <option value="__new_group__" className="bg-[#18191d]">+ 新建剪辑组</option>
                  <option value="__new_assembly__" className="bg-[#18191d]">+ 新建成片组</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                {canSwitchToCanvasDock ? (
                  <button
                    type="button"
                    data-action-ui-id="clip-studio.canvas.toggle-mode"
                    title="切换回画布底部停靠坞 (Agent 剪辑模式)"
                    aria-label="切换回画布底部停靠坞"
                    onClick={onSwitchToCanvasDock}
                    className="flex h-6 items-center gap-1 rounded border border-white/12 bg-white/[0.05] px-2 text-[11px] text-white/80 hover:bg-white/12"
                  >
                    <Minimize2 className="h-3 w-3" />
                    <span>画布停靠</span>
                  </button>
                ) : null}
                {onClose ? (
                  <button
                    type="button"
                    data-action-ui-id="clip-studio.canvas.close"
                    aria-label="关闭"
                    onClick={onClose}
                    className="flex h-6 w-6 items-center justify-center rounded text-white/60 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            </div>

            {/* Stage Viewport */}
            <div className="min-h-0 flex-1">
              <ClipCompositePreviewStage
                project={project}
                playheadSec={playheadSec}
                isPlaying={isPlaying}
                aspectRatio={settings.aspectRatio}
                selectedClipIds={selectedClipIds}
                selectedCreationId={selectedCreationId}
                onSelectCreation={(id) => {
                  onSelectClip(null);
                  onSelectCreation(id);
                }}
                onRegenerateCreation={(id) => {
                  const slot = (project.timeline.creationIntents ?? []).find((c) => c.id === id);
                  if (!slot) return;
                  onRunSeedanceGenerate({
                    creationId: slot.id,
                    prompt: slot.prompt ?? '',
                    genMediaType: slot.genMediaType ?? 'video',
                    genMode: slot.genMode ?? 'free',
                    referenceMode: slot.referenceMode ?? 'omni',
                    modelId: slot.modelId ?? '',
                    referenceAssetIds: slot.referenceAssetIds ?? [],
                  });
                }}
                onUpdateTransform={onUpdateStageTransform}
              />
            </div>

            {/* Bottom Player Controls (`00:00:07:01 / 00:00:50:04` | `▶` | `原画` `16:9` `⛶`) */}
            <div className="flex h-9 shrink-0 items-center justify-between border-t border-white/[0.06] bg-[#18191d] px-3 text-xs">
              <div className="font-mono text-[11px]" data-testid="nle-player-timecode">
                <span className="text-[#00c1cd]">{formatTimecodeHMSF(playheadSec, fps)}</span>
                <span className="text-white/35"> / </span>
                <span className="text-white/60">{formatTimecodeHMSF(durationSec, fps)}</span>
              </div>

              <button
                type="button"
                aria-label={isPlaying ? '暂停' : '播放'}
                onClick={onTogglePlay}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white hover:bg-white/10"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
              </button>

              <div className="flex items-center gap-1.5">
                <span className="rounded border border-white/12 px-1.5 py-0.5 text-[10px] text-white/70">
                  原画
                </span>
                <select
                  aria-label="播放器画幅比例"
                  value={settings.aspectRatio}
                  onChange={(e) =>
                    onUpdateDraftSettings({
                      aspectRatio: e.target.value as ClipDraftSettings['aspectRatio'],
                    })
                  }
                  className="h-6 rounded border border-white/12 bg-[#23252d] px-1 text-[10.5px] text-white/85 outline-none"
                >
                  <option value="16:9" className="bg-[#18191d]">16:9</option>
                  <option value="9:16" className="bg-[#18191d]">9:16</option>
                  <option value="1:1" className="bg-[#18191d]">1:1</option>
                  <option value="4:3" className="bg-[#18191d]">4:3</option>
                </select>
                <button type="button" onClick={onReframe} className="h-6 rounded border border-white/12 px-1.5 text-[10.5px] text-white/85 hover:bg-white/10">人物居中</button>
                {selectedClip?.subtitleText && <label className="flex items-center gap-1 text-[10.5px] text-white/85">
                  <input type="checkbox" checked={selectedClip.subtitleStyle?.faceSafePlacement !== false}
                    onChange={event => onUpdateClipAdjustment(selectedClip.id, { subtitleStyle: { faceSafePlacement: event.target.checked } })} />
                  字幕避脸
                </label>}
                <button
                  type="button"
                  title="全屏预览"
                  aria-label="全屏预览"
                  onClick={(event) => {
                    const stageEl = event.currentTarget
                      .closest('[aria-label="播放器-时间线01"]')
                      ?.querySelector('[data-clip-preview-stage="true"]') as HTMLElement | null;
                    if (!stageEl) return;
                    if (document.fullscreenElement) {
                      void document.exitFullscreen?.();
                    } else {
                      void stageEl.requestFullscreen?.();
                    }
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded text-white/65 hover:bg-white/10 hover:text-white"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </section>

          {/* Vertical Splitter (Player <-> Inspector) */}
          <div
            onPointerDown={(e) => handleColResize(e, 'inspector')}
            className="w-[3px] shrink-0 cursor-col-resize bg-black/50 transition-colors hover:bg-[#00c1cd]/60"
          />

          {/* -----------------------------------------------------------------
              QUADRANT 4 (Top-Right): Contextual Inspector (`AI 生成` | `片段调整` | `草稿参数`)
             ----------------------------------------------------------------- */}
          <aside
            aria-label="上下文属性检查器"
            style={{ width: `${inspectorWidth}px` }}
            className="flex shrink-0 flex-col overflow-hidden bg-[#1c1d22]"
          >
            {/* Inspector Top Bar + Export Buttons */}
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#18191d] px-3 text-xs">
              <span className="font-semibold text-white/90">
                {inspectorMode === 'seedance'
                  ? 'AI 生成'
                  : inspectorMode === 'clip'
                    ? '片段调整'
                    : '草稿参数'}
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-action-ui-id="clip-studio.canvas.export-draft"
                  disabled={draftExportBusy}
                  onClick={onExportTimelineDraft}
                  className="flex h-6 items-center gap-1 rounded border border-white/12 bg-[#25272e] px-2 text-[11px] text-white/85 hover:border-[#00c1cd]/50 hover:text-white"
                >
                  {draftExportBusy ? <Loader2 className="h-3 w-3 animate-spin text-[#00c1cd]" /> : null}
                  <span>导出草稿</span>
                </button>
                <button
                  type="button"
                  data-action-ui-id="clip-studio.canvas.export"
                  disabled={exportingPercent !== null}
                  onClick={onExportVideoToCanvas}
                  className="flex h-6 items-center gap-1 rounded bg-[#00c1cd] px-2.5 text-[11px] font-semibold text-black hover:brightness-110 disabled:opacity-60"
                >
                  {exportingPercent !== null ? (
                    <span>{exportingPercent}%</span>
                  ) : (
                    <>
                      <Upload className="h-3 w-3" />
                      <span>导出</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="ui-scrollbar min-h-0 flex-1 overflow-y-auto p-3 text-xs">
              {inspectorMode === 'seedance' ? (
                <div className="flex h-full flex-col justify-between gap-3" data-testid="inspector-seedance-ai">
                  <div className="space-y-3">
                    <div
                      role="tablist"
                      aria-label="AI 生成类型"
                      className="grid grid-cols-2 rounded-lg bg-[#141519] p-0.5"
                    >
                      {(['video', 'image'] as const).map((mType) => {
                        const active = (selectedCreation?.genMediaType ?? aiTypeFilter) === mType;
                        return (
                          <button
                            key={mType}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              setAiTypeFilter(mType);
                              if (selectedCreation) {
                                onUpdateCreationSlot(selectedCreation.id, { genMediaType: mType, modelId: undefined });
                              }
                            }}
                            className={`rounded-md py-1.5 text-xs font-medium transition ${
                              active
                                ? 'bg-[#2a2c35] text-white shadow'
                                : 'text-white/55 hover:text-white/85'
                            }`}
                          >
                            {mType === 'video' ? '视频生成' : '图片生成'}
                          </button>
                        );
                      })}
                    </div>

                    {/* Generation Method Row (`生成方式`: `自由生成` | `局部编辑`) */}
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-white/75">生成方式</span>
                      <div className="inline-flex rounded-md bg-[#141519] p-0.5">
                        {(
                          [
                            { id: 'free', label: '自由生成' },
                            { id: 'local-edit', label: '局部编辑' },
                          ] as const
                        ).map((mode) => {
                          const active = (selectedCreation?.genMode ?? 'free') === mode.id;
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => {
                                if (selectedCreation) {
                                  onUpdateCreationSlot(selectedCreation.id, { genMode: mode.id });
                                }
                              }}
                              className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                                active
                                  ? 'bg-[#2a2c35] text-white'
                                  : 'text-white/50 hover:text-white/80'
                              }`}
                            >
                              {mode.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* `[+ 参考]` Multimodal Reference Slot + Prompt Textarea */}
                    <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#22242c] p-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="relative">
                          <button
                            type="button"
                            aria-label="添加多模态参考素材"
                            onClick={() => setRefPickerOpen((v) => !v)}
                            className="flex h-14 w-14 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-white/20 bg-white/[0.04] text-[11px] text-white/70 transition hover:border-[#00c1cd] hover:text-[#00c1cd]"
                          >
                            <Plus className="h-4 w-4" />
                            <span>参考</span>
                          </button>

                          {refPickerOpen ? (
                            <div className="absolute left-0 top-16 z-50 w-60 rounded-xl border border-white/14 bg-[#1c1f29] p-1.5 shadow-2xl">
                              <div className="px-2 py-1 text-[10px] text-white/45">
                                选择画布或时间线参考素材
                              </div>
                              {referenceCandidates.length === 0 ? (
                                <p className="px-2 py-2 text-[11px] text-white/45">暂无可选素材</p>
                              ) : (
                                <div className="max-h-40 overflow-y-auto">
                                  {referenceCandidates.map((cand) => {
                                    const attached = (
                                      selectedCreation?.referenceAssetIds ?? []
                                    ).includes(cand.id);
                                    return (
                                      <button
                                        key={cand.id}
                                        type="button"
                                        onClick={() => {
                                          const targetSlot =
                                            selectedCreation ?? onCreateNewAiSlotAtPlayhead();
                                          const prevRefs = targetSlot.referenceAssetIds ?? [];
                                          const nextRefs = attached
                                            ? prevRefs.filter((r) => r !== cand.id)
                                            : [...prevRefs, cand.id];
                                          const prevPrompt = targetSlot.prompt ?? '';
                                          const nextPrompt =
                                            !attached && !prevPrompt.includes(cand.token)
                                              ? `${prevPrompt}${prevPrompt ? ' ' : ''}${cand.token}`
                                              : prevPrompt;
                                          onUpdateCreationSlot(targetSlot.id, {
                                            referenceAssetIds: nextRefs,
                                            prompt: nextPrompt,
                                          });
                                          setRefPickerOpen(false);
                                        }}
                                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[11px] hover:bg-white/10"
                                      >
                                        <span className="truncate text-white">
                                          {cand.token} · {cand.label}
                                        </span>
                                        {attached ? <Check className="h-3 w-3 text-[#00c1cd]" /> : null}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>

                        {(selectedCreation?.referenceAssetIds ?? []).map((refId, idx) => {
                          const found = referenceCandidates.find((c) => c.id === refId);
                          return (
                            <span
                              key={refId}
                              className="inline-flex items-center gap-1 rounded-md border border-[#00c1cd]/40 bg-[#00c1cd]/15 px-2 py-1 text-[10px] text-[#9ef7ff]"
                            >
                              <span>{found?.token ?? `@参考${idx + 1}`}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!selectedCreation) return;
                                  onUpdateCreationSlot(selectedCreation.id, {
                                    referenceAssetIds: (
                                      selectedCreation.referenceAssetIds ?? []
                                    ).filter((r) => r !== refId),
                                  });
                                }}
                                className="hover:text-white"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          );
                        })}
                      </div>

                      <textarea
                        rows={5}
                        aria-label="Seedance 生成提示词"
                        placeholder="Seedance 2.0模型支持上传视频、图片、音频参考，可输入：参考@视频1的动作，生成@图片1和@图片2打斗的画面"
                        value={selectedCreation?.prompt ?? ''}
                        onChange={(e) => {
                          const targetSlot = selectedCreation ?? onCreateNewAiSlotAtPlayhead();
                          onUpdateCreationSlot(targetSlot.id, { prompt: e.target.value });
                        }}
                        className="w-full resize-none bg-transparent text-xs leading-5 text-white placeholder:text-white/35 outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-white/[0.06] pt-2.5">
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="参考模式"
                        value={selectedCreation?.referenceMode ?? 'omni'}
                        onChange={(e) => {
                          const targetSlot = selectedCreation ?? onCreateNewAiSlotAtPlayhead();
                          onUpdateCreationSlot(targetSlot.id, {
                            referenceMode: e.target.value as 'omni' | 'first-last' | 'motion',
                          });
                        }}
                        className="h-7 rounded-md border border-white/10 bg-[#25272e] px-2 text-[11px] text-white outline-none"
                      >
                        {SEEDANCE_REFERENCE_MODES.map((rm) => (
                          <option key={rm.id} value={rm.id} className="bg-[#18191d]">
                            {rm.label}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label="生成模型选择"
                        value={selectedCreation?.modelId ?? ''}
                        onChange={(e) => {
                          const targetSlot = selectedCreation ?? onCreateNewAiSlotAtPlayhead();
                          onUpdateCreationSlot(targetSlot.id, { modelId: e.target.value });
                        }}
                        className="h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-[#25272e] px-2 text-[11px] text-white outline-none"
                      >
                        <option value="" className="bg-[#18191d]">
                          {generationModels.length ? '请选择生成模型' : '暂无可用模型'}
                        </option>
                        {selectedCreation?.modelId && !generationModels.some((model) => model.id === selectedCreation.modelId)
                          ? <option value={selectedCreation.modelId} disabled>原所选模型不可用</option> : null}
                        {generationModels.map((m) => (
                          <option key={m.id} value={m.id} className="bg-[#18191d]">
                            {m.modelLabel} · {m.providerLabel}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        disabled={Boolean(
                          selectedCreation && (seedanceGeneratingId === selectedCreation.id || selectedCreation.status === 'generating'),
                        )}
                        onClick={() => {
                          const targetSlot = selectedCreation ?? onCreateNewAiSlotAtPlayhead();
                          onRunSeedanceGenerate({
                            creationId: targetSlot.id,
                            prompt: targetSlot.prompt ?? '',
                            genMediaType: targetSlot.genMediaType ?? 'video',
                            genMode: targetSlot.genMode ?? 'free',
                            referenceMode: targetSlot.referenceMode ?? 'omni',
                            modelId: targetSlot.modelId ?? '',
                            referenceAssetIds: targetSlot.referenceAssetIds ?? [],
                          });
                        }}
                        className="flex h-7 shrink-0 items-center justify-center gap-1 rounded-md bg-[#00c1cd] px-3 text-xs font-semibold text-black transition hover:brightness-110 disabled:opacity-60"
                      >
                        {selectedCreation && seedanceGeneratingId === selectedCreation.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : null}
                        <span>开始生成</span>
                      </button>
                    </div>
                    <p className="text-[10px] text-white/35">此内容由 AI 生成，请遵守平台创作规范</p>
                  </div>
                </div>
              ) : inspectorMode === 'clip' && selectedClip ? (
                /* State B: `片段调整` */
                <div className="space-y-3" data-testid="inspector-clip-adjust">
                  <div className="space-y-2 rounded-xl border border-white/8 bg-white/[0.03] p-2.5">
                    <div className="font-medium text-white/85">基础与变速</div>
                    <InspectorSliderRow
                      label="音量"
                      display={`${Math.round((selectedClip.volume ?? 1) * 100)}%`}
                      min={0}
                      max={200}
                      value={Math.round((selectedClip.volume ?? 1) * 100)}
                      onChange={(val) => onUpdateClipAdjustment(selectedClip.id, { volume: val / 100 })}
                    />
                    <InspectorSliderRow
                      label="速度"
                      display={`${(selectedClip.speed ?? 1).toFixed(2)}x`}
                      min={25}
                      max={400}
                      step={25}
                      value={Math.round((selectedClip.speed ?? 1) * 100)}
                      onChange={(val) => onUpdateClipAdjustment(selectedClip.id, { speed: val / 100 })}
                    />
                    <InspectorSliderRow
                      label="不透明度"
                      display={`${Math.round((selectedClip.opacity ?? 1) * 100)}%`}
                      min={0}
                      max={100}
                      value={Math.round((selectedClip.opacity ?? 1) * 100)}
                      onChange={(val) => onUpdateClipAdjustment(selectedClip.id, { opacity: val / 100 })}
                    />
                  </div>

                  <div className="space-y-2 rounded-xl border border-white/8 bg-white/[0.03] p-2.5">
                    <div className="font-medium text-white/85">画面缩放与位置</div>
                    <InspectorSliderRow
                      label="缩放"
                      display={`${Math.round((selectedClip.transform?.scale ?? DEFAULT_CLIP_TRANSFORM.scale) * 100)}%`}
                      min={25}
                      max={300}
                      value={Math.round((selectedClip.transform?.scale ?? 1) * 100)}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { transform: { scale: val / 100 } })
                      }
                    />
                    <InspectorSliderRow
                      label="位置 X"
                      display={`${Math.round(selectedClip.transform?.x ?? 0)}px`}
                      min={-Math.max(320, Math.ceil(Math.abs(selectedClip.transform?.x ?? 0)))}
                      max={Math.max(320, Math.ceil(Math.abs(selectedClip.transform?.x ?? 0)))}
                      value={selectedClip.transform?.x ?? 0}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { transform: { x: val } })
                      }
                    />
                    <InspectorSliderRow
                      label="位置 Y"
                      display={`${Math.round(selectedClip.transform?.y ?? 0)}px`}
                      min={-Math.max(240, Math.ceil(Math.abs(selectedClip.transform?.y ?? 0)))}
                      max={Math.max(240, Math.ceil(Math.abs(selectedClip.transform?.y ?? 0)))}
                      value={selectedClip.transform?.y ?? 0}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { transform: { y: val } })
                      }
                    />
                  </div>

                  <div className="space-y-2 rounded-xl border border-white/8 bg-white/[0.03] p-2.5">
                    <div className="font-medium text-white/85">色彩调节 (Color Grading)</div>
                    <InspectorSliderRow
                      label="亮度"
                      display={`${selectedClip.colorGrading?.brightness ?? DEFAULT_COLOR_GRADING.brightness}`}
                      min={-50}
                      max={50}
                      value={selectedClip.colorGrading?.brightness ?? 0}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { colorGrading: { brightness: val } })
                      }
                    />
                    <InspectorSliderRow
                      label="对比度"
                      display={`${selectedClip.colorGrading?.contrast ?? 0}`}
                      min={-50}
                      max={50}
                      value={selectedClip.colorGrading?.contrast ?? 0}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { colorGrading: { contrast: val } })
                      }
                    />
                    <InspectorSliderRow
                      label="饱和度"
                      display={`${selectedClip.colorGrading?.saturation ?? 0}`}
                      min={-100}
                      max={100}
                      value={selectedClip.colorGrading?.saturation ?? 0}
                      onChange={(val) =>
                        onUpdateClipAdjustment(selectedClip.id, { colorGrading: { saturation: val } })
                      }
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => onCutSilences(selectedClip.id)}
                    className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[#00c1cd]/40 bg-[#00c1cd]/15 font-medium text-[#00c1cd] hover:bg-[#00c1cd]/25"
                  >
                    <Scissors className="h-3.5 w-3.5" />
                    <span>智能切静音</span>
                  </button>
                </div>
              ) : (
                /* State C: `草稿参数` */
                <div className="space-y-3" data-testid="inspector-draft-params">
                  <div className="space-y-1">
                    <label className="text-[11px] text-white/55">草稿名称</label>
                    <input
                      type="text"
                      aria-label="草稿名称"
                      value={settings.draftName}
                      onChange={(e) =>
                        onUpdateDraftSettings({
                          draftName: e.target.value,
                          savePath: buildDefaultTimelineDraftSavePath(e.target.value),
                        })
                      }
                      className="h-8 w-full rounded-lg border border-white/10 bg-[#141519] px-2.5 text-xs text-white outline-none focus:border-[#00c1cd]"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-white/55">时间线草稿保存位置</span>
                    <div className="break-all rounded-lg border border-white/8 bg-[#141519] p-2 font-mono text-[10px] leading-4 text-white/70">
                      {settings.savePath}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="rounded-lg border border-white/8 bg-white/[0.03] p-2">
                      <div className="text-[10px] text-white/45">色彩空间</div>
                      <select
                        aria-label="色彩空间"
                        value={settings.colorSpace}
                        onChange={(e) =>
                          onUpdateDraftSettings({
                            colorSpace: e.target.value as ClipDraftSettings['colorSpace'],
                          })
                        }
                        className="mt-1 w-full bg-transparent text-xs font-medium text-white outline-none"
                      >
                        <option value="Rec.709 SDR" className="bg-[#18191d]">Rec.709 SDR</option>
                        <option value="Rec.2020 HDR" className="bg-[#18191d]">Rec.2020 HDR</option>
                      </select>
                    </div>
                    <div className="rounded-lg border border-white/8 bg-white/[0.03] p-2">
                      <div className="text-[10px] text-white/45">帧率</div>
                      <select
                        aria-label="帧率"
                        value={settings.fps}
                        onChange={(e) => onUpdateDraftSettings({ fps: Number(e.target.value) })}
                        className="mt-1 w-full bg-transparent text-xs font-medium text-white outline-none"
                      >
                        <option value={24} className="bg-[#18191d]">24.00帧/秒</option>
                        <option value={25} className="bg-[#18191d]">25.00帧/秒</option>
                        <option value={30} className="bg-[#18191d]">30.00帧/秒</option>
                        <option value={60} className="bg-[#18191d]">60.00帧/秒</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2">
                    <span className="text-white/60">画幅比例</span>
                    <span className="font-mono font-semibold text-[#00c1cd]">{settings.aspectRatio}</span>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Horizontal Splitter (Upper 3-Pane <-> Bottom Multi-Track Timeline) */}
        <div
          onPointerDown={handleRowResize}
          className="h-[3px] shrink-0 cursor-row-resize bg-black/60 transition-colors hover:bg-[#00c1cd]/60"
        />

        {/* =====================================================================
            QUADRANT 5 (Bottom Full-Width): Timeline Studio Multi-Track Timeline (Fig 1)
           ===================================================================== */}
        <div
          style={{ height: `${timelineHeightPct}%` }}
          className="flex min-h-[190px] flex-col overflow-hidden bg-[#15161a]"
        >
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#1a1b20] px-3 text-xs">
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="新建待生成 AI 片段槽位"
                onClick={() => onCreateNewAiSlotAtPlayhead()}
                className="flex h-6 w-6 items-center justify-center rounded text-white/75 hover:bg-white/10 hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>

              <div className="relative">
                <button
                  type="button"
                  title="选择工具 (A) / 剃刀工具 (B)"
                  onClick={() => setToolMenuOpen((v) => !v)}
                  className="flex h-6 items-center gap-0.5 rounded bg-white/10 px-1.5 text-accent"
                >
                  {activeToolMode === 'razor' ? <Scissors className="h-3.5 w-3.5" /> : <MousePointer2 className="h-3.5 w-3.5" />}
                  <ChevronDown className="h-2.5 w-2.5 opacity-70" />
                </button>
                {toolMenuOpen ? (
                  <div
                    role="menu"
                    className="absolute bottom-8 left-0 z-50 w-36 rounded-lg border border-[var(--line-strong)] bg-elevated p-1 text-xs shadow-xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActiveToolMode('select');
                        setToolMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${
                        activeToolMode === 'select' ? 'bg-accent/15 text-accent' : 'text-text-dark hover:bg-[var(--hover)]'
                      }`}
                    >
                      <MousePointer2 className="h-3.5 w-3.5" />
                      <span>选择工具 (A)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActiveToolMode('razor');
                        setToolMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${
                        activeToolMode === 'razor' ? 'bg-accent/15 text-accent' : 'text-text-dark hover:bg-[var(--hover)]'
                      }`}
                    >
                      <Scissors className="h-3.5 w-3.5" />
                      <span>分割剃刀 (B)</span>
                    </button>
                  </div>
                ) : null}
              </div>

              <span className="mx-1 h-3.5 w-px bg-white/10" />

              <button
                type="button"
                data-action-ui-id="clip-studio.canvas.undo"
                aria-label="撤销"
                title="撤销 (Ctrl+Z)"
                disabled={!canUndo}
                onClick={onUndo}
                className="flex h-6 w-6 items-center justify-center rounded text-white/75 hover:bg-white/10 disabled:opacity-30"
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
                className="flex h-6 w-6 items-center justify-center rounded text-white/75 hover:bg-white/10 disabled:opacity-30"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>

              <span className="mx-1 h-3.5 w-px bg-white/10" />

              <span title={splitGate.tooltip} className="inline-flex">
                <button
                  type="button"
                  data-action-ui-id="clip-studio.canvas.split"
                  aria-label="分割"
                  title={splitGate.tooltip}
                  disabled={!splitGate.allowed}
                  onClick={onSplitAtPlayhead}
                  className={`flex h-6 w-6 items-center justify-center rounded transition ${
                    splitGate.allowed
                      ? 'text-white hover:bg-[#00c1cd]/20 hover:text-[#00c1cd]'
                      : 'cursor-not-allowed text-white/30'
                  }`}
                >
                  <Scissors className="h-3.5 w-3.5" />
                </button>
              </span>

              <button
                type="button"
                title="删除选中片段 (Delete)"
                disabled={!selectedClip && !selectedCreation}
                onClick={() => {
                  if (selectedCreation) onDeleteCreation(selectedCreation.id);
                  else if (selectedClip) onDeleteClip(selectedClip.id);
                }}
                className="flex h-6 w-6 items-center justify-center rounded text-white/75 hover:bg-white/10 disabled:opacity-30"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                title={`在播放头添加标记 (M)${timelineMarkers.length ? ` · 已标 ${timelineMarkers.length} 处` : ''}`}
                aria-label="添加时间线标记"
                onClick={() => {
                  const rounded = Math.round(playheadSec * 100) / 100;
                  setTimelineMarkers((prev) =>
                    prev.some((m) => Math.abs(m - rounded) < 0.08)
                      ? prev.filter((m) => Math.abs(m - rounded) >= 0.08)
                      : [...prev, rounded].sort((a, b) => a - b),
                  );
                }}
                className={`flex h-6 items-center gap-1 rounded px-1.5 hover:bg-white/10 ${
                  timelineMarkers.length > 0 ? 'text-warning' : 'text-white/75'
                }`}
              >
                <Bookmark className="h-3.5 w-3.5" />
                {timelineMarkers.length > 0 ? (
                  <span className="font-mono text-[10px]">{timelineMarkers.length}</span>
                ) : null}
              </button>

              <span className="mx-1 h-3.5 w-px bg-white/10" />

              {/* AI Smart Cut / Silence Removal / Preset Menu */}
              <button
                type="button"
                title="智能切静音 / 气口切除"
                onClick={() => onCutSilences(selectedClip?.id)}
                className="flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-white/75 hover:bg-white/10 hover:text-[#00c1cd]"
              >
                <Sparkles className="h-3 w-3 text-[#00c1cd]" />
                <span className="hidden md:inline">智能切静音</span>
              </button>

              <div className="relative">
                <button
                  type="button"
                  data-action-ui-id="clip-studio.canvas.editing-skill"
                  onClick={() => setSceneMenuOpen((v) => !v)}
                  className="flex h-6 items-center gap-1 rounded bg-[#00c1cd]/15 px-2 text-[11px] font-medium text-[#00c1cd] hover:bg-[#00c1cd]/25"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>Agent剪辑</span>
                  <ChevronDown className="h-3 w-3" />
                </button>
                {sceneMenuOpen ? (
                  <div
                    role="menu"
                    aria-label="Agent剪辑场景菜单"
                    className="absolute bottom-8 left-0 z-50 w-52 rounded-xl border border-white/14 bg-[#1c1f29] p-1.5 text-xs shadow-2xl"
                  >
                    {MINIMAX_EDITING_SCENES.map((scene) => (
                      <button
                        key={scene.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onSelectEditingScene(scene);
                          const matchedPreset = MINIMAX_CLIP_PRESETS.find((p) => p.label === scene.label);
                          if (matchedPreset) applyPresetToScopedAgent(matchedPreset);
                          setSceneMenuOpen(false);
                        }}
                        className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
                      >
                        <span className="font-medium text-white">{scene.label}</span>
                        <span className="truncate text-[10px] text-white/45">{scene.description}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {/* Right Tool Cluster: `[🎤 配音]` | `[主轨磁吸]` `[自动吸附]` `[联动]` | `[— 缩放滑块 +]` */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                title="打开 OpenReel 配音与音轨工作台"
                aria-label="配音"
                onClick={() => setActiveTopTab('audio')}
                className={`flex h-6 w-6 items-center justify-center rounded transition hover:bg-white/10 ${
                  activeTopTab === 'audio' ? 'text-accent' : 'text-white/70 hover:text-white'
                }`}
              >
                <Mic className="h-3.5 w-3.5" />
              </button>

              <span className="h-3.5 w-px bg-white/10" />

              <button
                type="button"
                title="主轨磁吸 (P)"
                aria-pressed={mainTrackMagnet}
                onClick={() => setMainTrackMagnet((v) => !v)}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] transition ${
                  mainTrackMagnet ? 'text-[#00c1cd]' : 'text-white/45 hover:text-white/75'
                }`}
              >
                <Magnet className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                title="自动吸附 (N)"
                aria-pressed={autoSnap}
                onClick={() => setAutoSnap((v) => !v)}
                className={`hidden h-6 items-center rounded px-1.5 text-[10.5px] transition sm:inline-flex ${
                  autoSnap ? 'text-[#00c1cd]' : 'text-white/45 hover:text-white/75'
                }`}
              >
                <span>自动吸附</span>
              </button>

              <button
                type="button"
                title="联动 (`)"
                aria-pressed={linkageEnabled}
                onClick={() => setLinkageEnabled((v) => !v)}
                className={`hidden h-6 items-center rounded px-1.5 text-[10.5px] transition md:inline-flex ${
                  linkageEnabled ? 'text-[#00c1cd]' : 'text-white/45 hover:text-white/75'
                }`}
              >
                <span>联动</span>
              </button>

              <div
                data-timeline-zoom-controls=""
                className="flex items-center gap-1 rounded-lg bg-white/[0.04] px-1.5 py-0.5"
              >
                <button
                  type="button"
                  aria-label="缩小时间线"
                  onClick={() => onChangePxPerSec(stepZoomPxPerSec(pxPerSec, 'out'))}
                  className="flex h-5 w-5 items-center justify-center rounded text-white/65 hover:bg-white/10"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <input
                  type="range"
                  aria-label="时间线缩放滑块"
                  min={0}
                  max={100}
                  value={pxPerSecToZoomSlider(pxPerSec)}
                  onChange={(e) => onChangePxPerSec(zoomSliderToPxPerSec(Number(e.target.value)))}
                  className="h-1 w-[68px] accent-[#00c1cd]"
                />
                <button
                  type="button"
                  aria-label="放大时间线"
                  onClick={() => onChangePxPerSec(stepZoomPxPerSec(pxPerSec, 'in'))}
                  className="flex h-5 w-5 items-center justify-center rounded text-white/65 hover:bg-white/10"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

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
            onOpenClipAdjust={(clip) => onSelectClip(clip.id)}
            onDuplicateClip={onDuplicateClip}
            onSplitClipAtPlayhead={onSplitAtPlayhead}
            onCloseGapBeforeClip={onCloseGapBeforeClip}
            onSeparateClipAudio={onSeparateClipAudio}
            onDeleteClip={onDeleteClip}
            onInsertCreationAtTime={onInsertCreationAtTime}
            onQuoteCreationToChat={onQuoteCreationToChat}
            onTriggerCreationGenerate={(creationId) => {
              const slot = (project.timeline.creationIntents ?? []).find((c) => c.id === creationId);
              if (!slot) return;
              onRunSeedanceGenerate({
                creationId: slot.id,
                prompt: slot.prompt ?? '',
                genMediaType: slot.genMediaType ?? 'video',
                genMode: slot.genMode ?? 'free',
                referenceMode: slot.referenceMode ?? 'omni',
                modelId: slot.modelId ?? '',
                referenceAssetIds: slot.referenceAssetIds ?? [],
              });
            }}
            onDeleteCreation={onDeleteCreation}
          />
        </div>
      </div>
    </div>
  );
}

function InspectorSliderRow({
  label,
  display,
  min,
  max,
  step = 1,
  value,
  onChange,
}: {
  label: string;
  display: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (nextValue: number) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-[11px]">
      <span className="w-16 shrink-0 text-white/65">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 accent-[#00c1cd]"
      />
      <span className="w-12 shrink-0 text-right font-mono text-[10px] text-white/80">
        {display}
      </span>
    </label>
  );
}
