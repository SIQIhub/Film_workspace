import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AudioLines,
  Copy,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  MessageSquareQuote,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import {
  CREATION_TRACK_ID,
  DEFAULT_TRACK_ID,
  type ClipCreationIntent,
  type ClipProject,
  type ClipTrack,
  type TimelineClip,
} from '../domain/clipProject';
import { canSplitAtPlayhead, computeTimelineDurationSec } from '../domain/openreelEngineBridge';
import {
  formatRulerTick,
  formatTimecodeHMSF,
  getDeterministicWaveformPeaks,
} from './clipTimecode';

interface Props {
  project: ClipProject;
  clipRole: 'group' | 'assembly';
  playheadSec: number;
  pxPerSec: number;
  fps: number;
  selectedClipIds: readonly string[];
  selectedCreationId: string | null;
  onSeekPlayhead: (sec: number) => void;
  onSelectClip: (clipId: string | null, additive?: boolean) => void;
  onSelectCreation: (creationId: string | null) => void;
  onTrimClipEdge: (clipId: string, edge: 'left' | 'right', deltaSec: number) => void;
  onMoveOrReorderClip: (trackId: string, clipId: string, nextStartSec: number, targetOrderIdx?: number) => void;
  onToggleTrackState: (trackId: string, field: 'locked' | 'hidden' | 'muted' | 'solo') => void;
  onQuoteClipToChat: (clip: TimelineClip) => void;
  onRegenerateClip: (clip: TimelineClip) => void;
  onOpenClipAdjust: (clip: TimelineClip) => void;
  onDuplicateClip: (clipId: string) => void;
  onSplitClipAtPlayhead: (clipId: string) => void;
  onCloseGapBeforeClip: (clipId: string) => void;
  onSeparateClipAudio: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
  onInsertCreationAtTime: (kind: ClipCreationIntent['kind'], startSec: number, trackId: string) => void;
  onQuoteCreationToChat: (intent: ClipCreationIntent) => void;
  onTriggerCreationGenerate: (creationId: string) => void;
  onDeleteCreation: (creationId: string) => void;
}

type ContextMenuState =
  | {
      kind: 'clip';
      x: number;
      y: number;
      clip: TimelineClip;
      track: ClipTrack;
    }
  | {
      kind: 'track-empty';
      x: number;
      y: number;
      timeSec: number;
      track: ClipTrack;
    }
  | {
      kind: 'creation';
      x: number;
      y: number;
      intent: ClipCreationIntent;
    }
  | null;

const TRACK_HEADER_WIDTH = 152;

export function ClipMultiTrackTimeline({
  project,
  clipRole,
  playheadSec,
  pxPerSec,
  fps,
  selectedClipIds,
  selectedCreationId,
  onSeekPlayhead,
  onSelectClip,
  onSelectCreation,
  onTrimClipEdge,
  onMoveOrReorderClip,
  onToggleTrackState,
  onQuoteClipToChat,
  onRegenerateClip,
  onOpenClipAdjust,
  onDuplicateClip,
  onSplitClipAtPlayhead,
  onCloseGapBeforeClip,
  onSeparateClipAudio,
  onDeleteClip,
  onInsertCreationAtTime,
  onQuoteCreationToChat,
  onTriggerCreationGenerate,
  onDeleteCreation,
}: Props) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  useEffect(() => {
    if (!contextMenu) return undefined;
    const dismiss = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', dismiss);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  const totalDurationSec = useMemo(
    () => Math.max(30, Math.ceil(computeTimelineDurationSec(project) + 10)),
    [project],
  );

  const canvasWidthPx = Math.max(680, Math.round(totalDurationSec * pxPerSec) + 96);

  const rulerTicks = useMemo(() => {
    const stepSec = pxPerSec >= 140 ? 1 : pxPerSec >= 55 ? 2 : pxPerSec >= 25 ? 5 : 10;
    const ticks: Array<{ sec: number; major: boolean }> = [];
    for (let sec = 0; sec <= totalDurationSec; sec += stepSec) {
      ticks.push({ sec, major: sec % (stepSec * 2) === 0 || sec === 0 });
    }
    return ticks;
  }, [totalDurationSec, pxPerSec]);

  const clientXToTimelineSec = (clientX: number): number => {
    const container = scrollContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    const offsetInTracks = clientX - rect.left + container.scrollLeft - TRACK_HEADER_WIDTH;
    return Math.max(0, Math.round((offsetInTracks / pxPerSec) * fps) / fps);
  };

  const handleRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    onSeekPlayhead(clientXToTimelineSec(event.clientX));
    const onMove = (moveEvent: PointerEvent) => {
      onSeekPlayhead(clientXToTimelineSec(moveEvent.clientX));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleClipTrimPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    clipId: string,
    edge: 'left' | 'right',
  ) => {
    event.preventDefault();
    event.stopPropagation();
    let prevX = event.clientX;
    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - prevX;
      if (Math.abs(dx) < 2) return;
      prevX = moveEvent.clientX;
      onTrimClipEdge(clipId, edge, dx / pxPerSec);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleClipBodyPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    track: ClipTrack,
    clip: TimelineClip,
  ) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('[data-clip-trim]')) return;
    event.stopPropagation();
    onSelectCreation(null);
    onSelectClip(clip.id, event.metaKey || event.ctrlKey || event.shiftKey);

    if (track.locked) return;
    const startX = event.clientX;
    const initStart = clip.start;
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      const candidateStart = Math.max(0, initStart + dx / pxPerSec);
      const sorted = [...track.clips].sort((a, b) => a.start - b.start);
      let targetIdx: number | undefined;
      if (track.id === DEFAULT_TRACK_ID && sorted.length > 1) {
        const centerSec = candidateStart + clip.duration / 2;
        const foundIdx = sorted.findIndex((c) => centerSec < c.start + c.duration / 2);
        targetIdx = foundIdx < 0 ? sorted.length - 1 : foundIdx;
      }
      onMoveOrReorderClip(track.id, clip.id, candidateStart, targetIdx);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleTrackEmptyContextMenu = (
    event: ReactMouseEvent<HTMLDivElement>,
    track: ClipTrack,
  ) => {
    if ((event.target as HTMLElement).closest('[data-timeline-clip], [data-creation-slot]')) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const timeSec = clientXToTimelineSec(event.clientX);
    setContextMenu({
      kind: 'track-empty',
      x: event.clientX,
      y: event.clientY,
      timeSec,
      track,
    });
  };

  const activeCreationIntents = useMemo(
    () => (project.timeline.creationIntents ?? []).filter((c) => c.status !== 'filled'),
    [project.timeline.creationIntents],
  );

  const playheadLeftPx = TRACK_HEADER_WIDTH + playheadSec * pxPerSec;

  const resolveTrackLabel = (track: ClipTrack): string => {
    if (track.name) return track.name;
    if (track.id === DEFAULT_TRACK_ID) return '视频轨 1';
    if (track.id === CREATION_TRACK_ID) return 'AI 待生成轨';
    return track.id;
  };

  return (
    <div
      ref={scrollContainerRef}
      data-clip-timeline-viewport="true"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('[data-timeline-clip], [data-creation-slot], button')) {
          onSelectClip(null);
          onSelectCreation(null);
        }
      }}
      className="ui-scrollbar relative min-h-0 flex-1 overflow-auto bg-bg font-sans select-none"
    >
      <div
        className="relative min-h-full"
        style={{ width: `${TRACK_HEADER_WIDTH + canvasWidthPx}px` }}
      >
        {/* Sticky Time Ruler Row */}
        <div className="sticky top-0 z-20 flex h-7 border-b border-[var(--line)] bg-chrome">
          <div
            style={{ width: `${TRACK_HEADER_WIDTH}px` }}
            className="sticky left-0 z-30 flex shrink-0 items-center justify-between border-r border-[var(--line)] bg-chrome px-2.5 text-[10px] font-mono text-text-muted"
          >
            <span>轨道</span>
            <span className="text-[#00c1cd]">{formatTimecodeHMSF(playheadSec, fps)}</span>
          </div>
          <div
            data-timeline-ruler="true"
            onPointerDown={handleRulerPointerDown}
            className="relative flex-1 cursor-ew-resize"
          >
            {rulerTicks.map((tick) => (
              <div
                key={tick.sec}
                style={{ left: `${tick.sec * pxPerSec}px` }}
                className="pointer-events-none absolute bottom-0 top-0 flex flex-col justify-end"
              >
                {tick.major ? (
                  <span className="-translate-x-1/2 pb-1 font-mono text-[10px] text-white/50">
                    {formatRulerTick(tick.sec)}
                  </span>
                ) : null}
                <span
                  className={`w-px bg-white/20 ${tick.major ? 'h-2.5' : 'h-1.5'}`}
                />
              </div>
            ))}
          </div>
        </div>

        {/* Playhead Shield Cap + Vertical Line Across All Tracks */}
        <div
          data-testid="timeline-playhead"
          style={{ left: `${playheadLeftPx}px` }}
          onPointerDown={handleRulerPointerDown}
          className=" absolute bottom-0 top-0 z-30 w-px -translate-x-1/2 bg-[#00c1cd] shadow-[0_0_8px_rgba(0,193,205,0.8)]"
        >
          <div
            title="拖拽播放头"
            className="absolute -left-[6px] top-0 h-3.5 w-[13px] cursor-ew-resize rounded-t-[2px] bg-white shadow"
            style={{ clipPath: 'polygon(0 0, 100% 0, 100% 62%, 50% 100%, 0 62%)' }}
          />
        </div>

        {/* Multi-Track Rows */}
        <div className="divide-y divide-white/[0.06]">
          {project.timeline.tracks.map((track) => {
            const isCreationTrack = track.id === CREATION_TRACK_ID || track.kind === 'creation';
            const isAudioTrack = track.kind === 'audio';
            const isSubtitleTrack = track.kind === 'subtitle';
            const rowHeightClass = isSubtitleTrack ? 'h-12' : isAudioTrack ? 'h-14' : 'h-[68px]';
            const trackCreations = activeCreationIntents.filter(
              (intent) =>
                intent.trackId === track.id ||
                (isCreationTrack &&
                  !project.timeline.tracks.some((t) => t.id === intent.trackId)),
            );

            return (
              <div
                key={track.id}
                data-track-id={track.id}
                className={`relative flex ${rowHeightClass} ${track.hidden ? 'opacity-50' : ''}`}
              >
                {/* Sticky Track Control Header */}
                <div
                  style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                  className="sticky left-0 z-20 flex shrink-0 items-center justify-between gap-1 border-r border-[var(--line)] bg-surface px-2.5 text-xs text-text-dark"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isCreationTrack ? (
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#7c5cff]" />
                    ) : isAudioTrack ? (
                      <AudioLines className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : isSubtitleTrack ? (
                      <Type className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    ) : (
                      <Film className="h-3.5 w-3.5 shrink-0 text-[#00c1cd]" />
                    )}
                    <span className="truncate text-[11px] font-medium">
                      {resolveTrackLabel(track)}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title={track.locked ? '解锁轨道' : '锁定轨道'}
                      aria-label={`${resolveTrackLabel(track)} 锁定`}
                      aria-pressed={Boolean(track.locked)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackState(track.id, 'locked');
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded text-[10px] transition ${
                        track.locked
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'text-white/45 hover:bg-white/8 hover:text-white/85'
                      }`}
                    >
                      {track.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      title={track.hidden ? '显示轨道' : '隐藏轨道'}
                      aria-label={`${resolveTrackLabel(track)} 隐藏`}
                      aria-pressed={Boolean(track.hidden)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackState(track.id, 'hidden');
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded text-[10px] transition ${
                        track.hidden
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'text-white/45 hover:bg-white/8 hover:text-white/85'
                      }`}
                    >
                      {track.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      title={track.muted ? '取消静音轨道' : '静音轨道'}
                      aria-label={`${resolveTrackLabel(track)} 静音`}
                      aria-pressed={Boolean(track.muted)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackState(track.id, 'muted');
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded text-[10px] transition ${
                        track.muted
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'text-white/45 hover:bg-white/8 hover:text-white/85'
                      }`}
                    >
                      {track.muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      title={track.solo ? '取消独奏 (S)' : '独奏轨道 (S)'}
                      aria-label={`${resolveTrackLabel(track)} 独奏`}
                      aria-pressed={Boolean(track.solo)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleTrackState(track.id, 'solo');
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded font-mono text-[10px] font-bold transition ${
                        track.solo
                          ? 'bg-[#00c1cd]/25 text-[#00c1cd]'
                          : 'text-white/45 hover:bg-white/8 hover:text-white/85'
                      }`}
                    >
                      S
                    </button>
                  </div>
                </div>

                {/* Track Lane Surface */}
                <div
                  data-track-lane={track.id}
                  onContextMenu={(e) => handleTrackEmptyContextMenu(e, track)}
                  onDoubleClick={(e) => {
                    if ((e.target as HTMLElement).closest('[data-timeline-clip], [data-creation-slot]')) return;
                    const sec = clientXToTimelineSec(e.clientX);
                    onSeekPlayhead(sec);
                  }}
                  className="relative flex-1 bg-bg/95 hover:bg-surface/60"
                >
                  {/* Visual Clips (Timeline Studio 3-layer Sandwich: Teal Header + Filmstrip + Audio Waveform) */}
                  {track.id === DEFAULT_TRACK_ID ? (
                    <button
                      type="button"
                      title="设置视频封面"
                      aria-label="设置视频封面"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSeekPlayhead(0);
                      }}
                      className="absolute bottom-1 left-1 top-1 z-20 flex w-6 flex-col items-center justify-center gap-0.5 rounded border border-white/15 bg-[#1b1f29]/95 text-[10px] text-white/75 shadow transition hover:border-[#00c1cd] hover:text-[#00c1cd]"
                    >
                      <ImageIcon className="h-3 w-3" />
                      <span className="leading-3">封面</span>
                    </button>
                  ) : null}
                  {track.clips.map((clip) => {
                    const media = project.mediaLibrary.items.find((m) => m.id === clip.mediaId);
                    const clipTitle =
                      clip.subtitleText ||
                      clip.label ||
                      media?.title ||
                      clip.mediaId;
                    const leftPx = clip.start * pxPerSec;
                    const widthPx = Math.max(44, clip.duration * pxPerSec);
                    const isSelected = selectedClipIds.includes(clip.id);
                    const peaks = media?.waveformPeaks ?? getDeterministicWaveformPeaks(clip.id, 28);
                    const thumbCount = Math.max(1, Math.min(8, Math.floor(widthPx / 62)));
                    const thumbSrc = media?.thumbnailUrl ?? (media?.kind === 'image' ? media.url : undefined);

                    return (
                      <div
                        key={clip.id}
                        data-timeline-clip={clip.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`片段 ${clipTitle}`}
                        aria-selected={isSelected}
                        onPointerDown={(e) => handleClipBodyPointerDown(e, track, clip)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectCreation(null);
                          onSelectClip(clip.id);
                          setContextMenu({
                            kind: 'clip',
                            x: e.clientX,
                            y: e.clientY,
                            clip,
                            track,
                          });
                        }}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                        }}
                        className={`group/clip absolute bottom-1 top-1 flex flex-col overflow-hidden rounded-md border transition-shadow ${
                          isSelected
                            ? 'z-10 border-white ring-2 ring-[#00c1cd]/80 shadow-[0_4px_16px_rgba(0,193,205,0.3)]'
                            : 'border-white/15 hover:border-white/35'
                        } ${
                          isSubtitleTrack
                            ? 'bg-amber-950/60'
                            : isAudioTrack
                              ? 'bg-emerald-950/60'
                              : 'bg-[#18262c]'
                        }`}
                      >
                        {/* Left & Right Trim Handles */}
                        <div
                          data-clip-trim="left"
                          title="拖拽裁剪入点"
                          onPointerDown={(e) => handleClipTrimPointerDown(e, clip.id, 'left')}
                          className="absolute inset-y-0 left-0 z-20 w-2 cursor-ew-resize bg-gradient-to-r from-[#00c1cd]/80 to-transparent opacity-0 transition group-hover/clip:opacity-100"
                        />
                        <div
                          data-clip-trim="right"
                          title="拖拽裁剪出点"
                          onPointerDown={(e) => handleClipTrimPointerDown(e, clip.id, 'right')}
                          className="absolute inset-y-0 right-0 z-20 w-2 cursor-ew-resize bg-gradient-to-l from-[#a3e635]/85 to-transparent opacity-0 transition group-hover/clip:opacity-100"
                        />

                        {/* Top Metadata Header (`filename` + `HH:MM:SS:FF`) */}
                        <div
                          className={`flex h-4 shrink-0 items-center justify-between gap-1 px-1.5 text-[10px] font-medium ${
                            isSubtitleTrack
                              ? 'bg-amber-500/30 text-amber-100'
                              : isAudioTrack
                                ? 'bg-emerald-500/30 text-emerald-100'
                                : 'bg-[#00c1cd]/30 text-[#d8fbff]'
                          }`}
                        >
                          <span className="truncate">{clipTitle}</span>
                          <span className="shrink-0 font-mono text-[9px] opacity-85">
                            {formatTimecodeHMSF(clip.duration, fps)}
                          </span>
                        </div>

                        {/* Middle Filmstrip Thumbnails (for Video/Image tracks) */}
                        {!isSubtitleTrack && !isAudioTrack ? (
                          <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[#0e171d]">
                            {Array.from({ length: thumbCount }).map((_, idx) => (
                              <div
                                key={idx}
                                className="relative flex-1 overflow-hidden border-r border-white/[0.06] last:border-r-0"
                              >
                                {thumbSrc ? (
                                  <AssetMedia
                                    source={thumbSrc}
                                    kind="image"
                                    alt=""
                                    className="h-full w-full object-cover opacity-85"
                                  />
                                ) : media?.url && media.kind === 'video' ? (
                                  <AssetMedia
                                    source={media.url}
                                    kind="video"
                                    alt=""
                                    className="h-full w-full object-cover opacity-85"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#132a36] via-[#192338] to-[#101822]">
                                    <Film className="h-3 w-3 text-white/20" />
                                  </div>
                                )}
                              </div>
                            ))}
                            {clip.speed && clip.speed !== 1 ? (
                              <span className="absolute bottom-0.5 right-1 rounded bg-black/65 px-1 text-[9px] font-mono text-[#00c1cd]">
                                {clip.speed}x
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {/* Bottom Audio Waveform Strip */}
                        {!isSubtitleTrack ? (
                          <div className="flex h-3.5 shrink-0 items-end gap-[1.5px] bg-[#0a1318]/90 px-1 pb-0.5">
                            {peaks.map((peak, idx) => (
                              <span
                                key={idx}
                                style={{
                                  height: `${Math.round((clip.volume === 0 ? 0.08 : peak) * 100)}%`,
                                }}
                                className={`flex-1 rounded-t-[1px] ${
                                  isAudioTrack ? 'bg-emerald-400/75' : 'bg-[#00c1cd]/70'
                                }`}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="flex flex-1 items-center px-1.5 text-[10px] text-amber-100/85 truncate">
                            {clip.subtitleText}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* `待生成片段` (`CreationIntent`) Virtual Slots */}
                  {trackCreations.map((intent) => {
                    const leftPx = intent.start * pxPerSec;
                    const widthPx = Math.max(96, intent.duration * pxPerSec);
                    const isSelected = selectedCreationId === intent.id;

                    return (
                      <div
                        key={intent.id}
                        data-creation-slot={intent.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`${intent.label} ${formatTimecodeHMSF(intent.duration, fps)}`}
                        aria-selected={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectClip(null);
                          onSelectCreation(intent.id);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectClip(null);
                          onSelectCreation(intent.id);
                          setContextMenu({
                            kind: 'creation',
                            x: e.clientX,
                            y: e.clientY,
                            intent,
                          });
                        }}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                        }}
                        className={`absolute bottom-1 top-1 flex flex-col justify-between overflow-hidden rounded-md px-2 py-1 transition ${
                          isSelected
                            ? 'z-10 border-[1.5px] border-solid border-white bg-[#27243d]/90 shadow-[0_4px_18px_rgba(124,92,255,0.35)]'
                            : 'border border-dashed border-white/45 bg-[#1f1d30]/75 hover:border-white/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 text-[10px]">
                          <span className="truncate font-semibold text-white">
                            {intent.label}
                          </span>
                          <span className="shrink-0 font-mono text-[9px] text-white/75">
                            {formatTimecodeHMSF(intent.duration, fps)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-1 text-[10px] text-white/70">
                          {intent.status === 'generating' ? (
                            <span className="inline-flex items-center gap-1 text-[#00c1cd]">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              生成中 {intent.progressPercent ?? 25}%
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onQuoteCreationToChat(intent);
                              }}
                              className="inline-flex items-center gap-1 truncate text-[10px] text-[#8be9f5] hover:underline"
                            >
                              <Play className="h-2.5 w-2.5 fill-current" />
                              <span>点击引用到 Agent 对话</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Context Menus */}
      {contextMenu ? (
        <div
          data-canvas-overlay=""
          role="menu"
          aria-label="时间线右键菜单"
          onClick={(e) => e.stopPropagation()}
          style={{
            left: `${Math.min(contextMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 216)}px`,
            top: `${Math.max(12, Math.min(contextMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 310))}px`,
          }}
          className="fixed z-[10200] w-52 rounded-xl border border-white/12 bg-[#1c1f28]/98 p-1.5 text-xs text-white shadow-[0_20px_50px_rgba(0,0,0,0.65)] backdrop-blur-xl"
        >
          {contextMenu.kind === 'clip' ? (
            <>
              <div className="flex items-center gap-1.5 border-b border-white/8 px-2.5 py-1.5 text-[11px] font-medium text-white/55">
                <Film className="h-3.5 w-3.5 text-[#00c1cd]" />
                <span>
                  {contextMenu.track.kind === 'audio'
                    ? '音频片段'
                    : contextMenu.track.kind === 'subtitle'
                      ? '字幕片段'
                      : '视频片段'}
                </span>
              </div>
              <ContextMenuItem
                icon={MessageSquareQuote}
                label="引用到对话"
                actionUiId="clip-studio.clip.quote-to-chat"
                onClick={() => {
                  onQuoteClipToChat(contextMenu.clip);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={RefreshCw}
                label="重新生成"
                actionUiId="clip-studio.clip.regenerate"
                onClick={() => {
                  onRegenerateClip(contextMenu.clip);
                  setContextMenu(null);
                }}
              />
              <div className="my-1 h-px bg-white/8" />
              <ContextMenuItem
                icon={SlidersHorizontal}
                label="调整"
                actionUiId="clip-studio.clip.adjust"
                onClick={() => {
                  onOpenClipAdjust(contextMenu.clip);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={Copy}
                label="创建副本"
                shortcut="⌘D"
                onClick={() => {
                  onDuplicateClip(contextMenu.clip.id);
                  setContextMenu(null);
                }}
              />
              {(() => {
                const splitGate = canSplitAtPlayhead(project, [contextMenu.clip.id], playheadSec);
                return (
                  <ContextMenuItem
                    icon={Scissors}
                    label="在播放头处分割"
                    shortcut="S"
                    disabled={!splitGate.allowed}
                    title={splitGate.tooltip}
                    onClick={() => {
                      if (!splitGate.allowed) return;
                      onSplitClipAtPlayhead(contextMenu.clip.id);
                      setContextMenu(null);
                    }}
                  />
                );
              })()}
              <ContextMenuItem
                icon={Layers}
                label="向前合并空隙"
                onClick={() => {
                  onCloseGapBeforeClip(contextMenu.clip.id);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={AudioLines}
                label="分离音频"
                onClick={() => {
                  onSeparateClipAudio(contextMenu.clip.id);
                  setContextMenu(null);
                }}
              />
              <div className="my-1 h-px bg-white/8" />
              <ContextMenuItem
                icon={Trash2}
                label="删除"
                danger
                onClick={() => {
                  onDeleteClip(contextMenu.clip.id);
                  setContextMenu(null);
                }}
              />
            </>
          ) : contextMenu.kind === 'track-empty' ? (
            <>
              <div className="border-b border-white/8 px-2.5 py-1.5 text-[11px] text-white/55">
                在 {formatTimecodeHMSF(contextMenu.timeSec, fps)} 处插入占位
              </div>
              <ContextMenuItem
                icon={ImageIcon}
                label="添加图片"
                actionUiId="clip-studio.creation.image"
                onClick={() => {
                  onInsertCreationAtTime('image', contextMenu.timeSec, contextMenu.track.id);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={Film}
                label="添加视频"
                actionUiId="clip-studio.creation.video"
                onClick={() => {
                  onInsertCreationAtTime('video', contextMenu.timeSec, contextMenu.track.id);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={AudioLines}
                label="添加音频"
                actionUiId="clip-studio.creation.audio"
                onClick={() => {
                  onInsertCreationAtTime('audio', contextMenu.timeSec, contextMenu.track.id);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={Type}
                label="添加字幕"
                actionUiId="clip-studio.creation.subtitle"
                onClick={() => {
                  onInsertCreationAtTime('subtitle', contextMenu.timeSec, contextMenu.track.id);
                  setContextMenu(null);
                }}
              />
              {clipRole === 'assembly' ? (
                <ContextMenuItem
                  icon={Plus}
                  label="添加剪辑组"
                  actionUiId="clip-studio.creation.group"
                  onClick={() => {
                    onInsertCreationAtTime('group', contextMenu.timeSec, contextMenu.track.id);
                    setContextMenu(null);
                  }}
                />
              ) : null}
            </>
          ) : (
            <>
              <div className="border-b border-white/8 px-2.5 py-1.5 text-[11px] font-medium text-white/65">
                {contextMenu.intent.label}
              </div>
              <ContextMenuItem
                icon={MessageSquareQuote}
                label="引用到对话"
                onClick={() => {
                  onQuoteCreationToChat(contextMenu.intent);
                  setContextMenu(null);
                }}
              />
              <ContextMenuItem
                icon={Sparkles}
                label="立即 AI 生成并回填"
                onClick={() => {
                  onTriggerCreationGenerate(contextMenu.intent.id);
                  setContextMenu(null);
                }}
              />
              <div className="my-1 h-px bg-white/8" />
              <ContextMenuItem
                icon={Trash2}
                label="移除待生成槽位"
                danger
                onClick={() => {
                  onDeleteCreation(contextMenu.intent.id);
                  setContextMenu(null);
                }}
              />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ContextMenuItem({
  icon: Icon,
  label,
  shortcut,
  actionUiId,
  disabled,
  danger,
  title,
  onClick,
}: {
  icon: typeof Film;
  label: string;
  shortcut?: string;
  actionUiId?: string;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      title={title}
      data-action-ui-id={actionUiId}
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${
        disabled
          ? 'cursor-not-allowed opacity-40'
          : danger
            ? 'text-rose-400 hover:bg-rose-500/15'
            : 'text-white/90 hover:bg-white/10'
      }`}
    >
      <span className="flex items-center gap-2">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span>{label}</span>
      </span>
      {shortcut ? <span className="font-mono text-[10px] text-white/45">{shortcut}</span> : null}
    </button>
  );
}
