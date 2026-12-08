import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Film, Loader2, Play, Plus, RefreshCw } from 'lucide-react';
import type { DetectedFaceBox } from '@/commands/faceDetect';
import { usePlaybackFaces } from '@/features/canvas/siqi/video/usePlaybackFaces';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { resolveFaceSafeSubtitlePlacement } from '@/features/canvas/siqi/video/subtitle-types';
import {
  DEFAULT_CLIP_TRANSFORM,
  clipColorFilter,
  clipFadeLevel,
  drawClipFrame,
  getClipFrameLayout,
  getClipTrackRows,
  getVisibleClipTracks,
  orderClipPictureRows,
  type ClipCreationIntent,
  type ClipMediaItem,
  type ClipProject,
  type ClipTransform,
  type TimelineClip,
} from '../domain/clipProject';
import { resolveDimensionsForAspectRatio } from '../domain/openreelEngineBridge';

interface Props {
  project: ClipProject;
  playheadSec: number;
  isPlaying: boolean;
  muted?: boolean;
  volume?: number;
  aspectRatio: '16:9' | '9:16' | '1:1' | '4:3';
  selectedClipIds: readonly string[];
  selectedCreationId: string | null;
  avoidFaces?: readonly DetectedFaceBox[];
  onSelectCreation?: (creationId: string) => void;
  onRegenerateCreation?: (creationId: string) => void;
  onUpdateTransform?: (target: { kind: 'clip' | 'creation'; id: string }, next: Partial<ClipTransform>) => void;
}

const BOUNDING_HANDLES = [
  { id: 'nw', className: '-left-1.5 -top-1.5 cursor-nwse-resize' },
  { id: 'n', className: 'left-1/2 -top-1.5 -translate-x-1/2 cursor-ns-resize' },
  { id: 'ne', className: '-right-1.5 -top-1.5 cursor-nesw-resize' },
  { id: 'e', className: '-right-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize' },
  { id: 'se', className: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
  { id: 's', className: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'sw', className: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
  { id: 'w', className: '-left-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize' },
] as const;

type MediaElement = HTMLImageElement | HTMLVideoElement;
type FrameSize = { width: number; height: number };

function elementSize(el: MediaElement): FrameSize {
  return el instanceof HTMLVideoElement
    ? { width: el.videoWidth, height: el.videoHeight }
    : { width: el.naturalWidth, height: el.naturalHeight };
}

function ClipStageLayer({ clip, media, output, time, playing, muted, volume, elements }: {
  clip: TimelineClip; media?: ClipMediaItem; output: FrameSize; time: number; playing: boolean;
  muted: boolean; volume: number; elements: Map<string, MediaElement>;
}) {
  const video = Boolean(media?.url && !media.url.startsWith('data:image/') && media.kind !== 'image' && media.kind !== 'audio');
  const poster = useAssetDisplaySource(video ? media?.thumbnailUrl : null).url;
  const url = useAssetDisplaySource(media?.url ?? media?.thumbnailUrl).url;
  const [decoded, setDecoded] = useState<{ url: string; size: FrameSize }>();
  const ref = useCallback((element: MediaElement | null) => {
    if (element) elements.set(clip.id, element);
    else elements.delete(clip.id);
  }, [clip.id, elements]);
  const onLoad = (event: { currentTarget: MediaElement }) => {
    if (url) setDecoded({ url, size: elementSize(event.currentTarget) });
  };
  const speed = clip.speed ?? 1;
  const elapsed = time - clip.start;
  const fade = clipFadeLevel(clip, elapsed);
  useEffect(() => {
    const element = elements.get(clip.id);
    if (!(element instanceof HTMLVideoElement)) return;
    const sourceTime = Math.max(0, (clip.inPoint ?? 0) + elapsed * speed);
    if (Math.abs(element.currentTime - sourceTime) > (playing ? 0.32 : 0.04)) element.currentTime = sourceTime;
    element.playbackRate = Math.min(4, Math.max(0.25, speed));
    element.muted = muted;
    element.volume = Math.min(1, Math.max(0, (clip.volume ?? 1) * volume * fade));
    if (playing && element.paused) void element.play().catch(() => undefined);
    else if (!playing && !element.paused) element.pause();
  }, [clip, elements, elapsed, speed, playing, muted, volume, fade, url, decoded]);

  const source = decoded?.url === url ? decoded.size : media;
  const transform = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
  const layout = source?.width && source.height
    ? getClipFrameLayout(source.width, source.height, output.width, output.height, transform)
    : undefined;
  return <div className="absolute flex items-center justify-center" style={{
    opacity: (clip.opacity ?? 1) * fade, filter: clipColorFilter(clip.colorGrading),
    ...(layout ? {
      left: `${layout.x / output.width * 100}%`, top: `${layout.y / output.height * 100}%`,
      width: `${layout.width / output.width * 100}%`, height: `${layout.height / output.height * 100}%`,
      transform: `rotate(${transform.rotation}deg)`,
    } : { inset: 0 }),
  }}>
    {url ? video
      ? <video key={url} ref={ref} src={url} poster={poster ?? undefined} playsInline preload="metadata"
          onLoadedMetadata={onLoad} className="h-full w-full object-contain" />
      : <img key={url} ref={ref} src={url} alt={media?.title ?? '片段画面'} onLoad={onLoad} className="h-full w-full object-contain" />
      : <span className="text-xs text-white/60">{media?.title ?? clip.label ?? '素材无法读取'}</span>}
  </div>;
}

export function ClipCompositePreviewStage({
  project,
  playheadSec,
  isPlaying,
  muted = false,
  volume = 1,
  aspectRatio,
  selectedClipIds,
  selectedCreationId,
  avoidFaces,
  onSelectCreation,
  onRegenerateCreation,
  onUpdateTransform,
}: Props) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const elements = useRef(new Map<string, MediaElement>()).current;
  const sampleCanvas = useRef<HTMLCanvasElement | null>(null);
  const output = resolveDimensionsForAspectRatio(aspectRatio);
  const { width: outputWidth, height: outputHeight } = output;

  const rows = useMemo(() => getClipTrackRows(getVisibleClipTracks(project)), [project]);
  const active = rows.filter(({ clip }) => playheadSec >= clip.start && playheadSec < clip.start + clip.duration);
  const pictures = orderClipPictureRows(active.filter(({ track }) => track.kind === 'video'));
  const uppermost = pictures.at(-1)?.clip;
  const trackSubs = active.filter(({ track, clip }) => track.kind === 'subtitle' && clip.subtitleText?.trim()).map(({ clip }) => clip);
  const activeSubtitles = trackSubs.length ? trackSubs : uppermost?.subtitleText?.trim() ? [uppermost] : [];

  const activeCreationSlot = useMemo((): ClipCreationIntent | null => {
    const intents = (project.timeline.creationIntents ?? []).filter((c) => c.status !== 'filled');
    if (selectedCreationId) {
      const selected = intents.find((c) => c.id === selectedCreationId);
      if (selected) return selected;
    }
    return (
      intents.find((c) => playheadSec >= c.start && playheadSec < c.start + c.duration) ?? null
    );
  }, [project.timeline.creationIntents, selectedCreationId, playheadSec]);

  const handleBoxDragStart = (
    event: ReactPointerEvent<HTMLElement>,
    target: { kind: 'clip' | 'creation'; id: string },
    currentTf: ClipTransform,
    mode: 'move' | 'scale',
  ) => {
    if (!onUpdateTransform) return;
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const initX = currentTf.x;
    const initY = currentTf.y;
    const initScale = currentTf.scale;
    const bounds = stageRef.current?.getBoundingClientRect();

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (mode === 'move') {
        onUpdateTransform(target, {
          x: Math.round(initX + dx * (bounds?.width ? outputWidth / bounds.width : 1)),
          y: Math.round(initY + dy * (bounds?.height ? outputHeight / bounds.height : 1)),
        });
      } else {
        const nextScale = Math.min(3, Math.max(0.25, Math.round((initScale + dx / 180) * 100) / 100));
        onUpdateTransform(target, { scale: nextScale });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const selectedActiveClip = pictures.findLast(({ clip }) => selectedClipIds.includes(clip.id))?.clip;

  const frame = useRef<{ time: number; read: () => string | undefined }>({ time: 0, read: () => undefined });
  frame.current = { time: playheadSec, read: () => {
    const canvas = sampleCanvas.current ??= document.createElement('canvas');
    canvas.width = 320;
    canvas.height = Math.round(320 * outputHeight / outputWidth);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx || !pictures.length) return undefined;
    ctx.scale(canvas.width / outputWidth, canvas.height / outputHeight);
    for (const { clip } of pictures) {
      const element = elements.get(clip.id);
      if (!element || (element instanceof HTMLVideoElement && (element.readyState < 2 || element.seeking))) return undefined;
      const size = elementSize(element);
      if (!size.width || !size.height) return undefined;
      drawClipFrame(ctx, output, size, clip, playheadSec, (x, y, width, height) => ctx.drawImage(element, x, y, width, height));
    }
    try { return canvas.toDataURL('image/jpeg', 0.75); }
    catch { return undefined; }
  } };
  const faceSample = usePlaybackFaces(
    null,
    JSON.stringify([project.id, project.revision, aspectRatio, pictures.map(({ clip }) => clip.id)]),
    !avoidFaces && activeSubtitles.some(clip => clip.subtitleStyle?.faceSafePlacement !== false),
    frame,
  );

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-black select-none" style={{ containerType: 'size' }}>
      <div
        ref={stageRef}
        className="relative flex items-center justify-center overflow-hidden bg-black"
        style={{ aspectRatio: `${outputWidth} / ${outputHeight}`, width: `min(100cqw, calc(100cqh * ${outputWidth / outputHeight}))` }}
        data-clip-preview-stage="true"
      >
        {pictures.map(({ track, clip }) => (
          <ClipStageLayer key={clip.id} clip={clip} media={project.mediaLibrary.items.find(item => item.id === clip.mediaId)}
            output={output} time={playheadSec} playing={isPlaying} muted={muted || !!track.muted} volume={volume} elements={elements} />
        ))}
        {!pictures.length && !activeCreationSlot ? (
          <div className="relative z-10 flex flex-col items-center gap-1.5 text-center text-white/40">
            <Film className="h-7 w-7 opacity-50" />
            <span className="text-xs">当前时间点暂无画面片段</span>
          </div>
        ) : null}

        {/* Subtitle Burn-In Overlay with UltraFace Safe-Area Avoidance */}
        {activeSubtitles.map((sub) => {
          const pos = sub.subtitleStyle?.position ?? 'bottom';
          const placement = resolveFaceSafeSubtitlePlacement(
            pos,
            avoidFaces ?? faceSample,
            sub.subtitleStyle?.faceSafePlacement !== false,
          );
          const transformValue = placement.resolvedBand === 'center'
            ? 'translate(-50%, -50%)'
            : 'translateX(-50%)';
          return (
            <div
              key={sub.id}
              data-testid="clip-stage-subtitle"
              data-subtitle-placement={placement.resolvedBand}
              className="pointer-events-none absolute left-1/2 z-20 max-w-[86%] rounded-md px-3 py-1 text-center font-medium shadow"
              style={{
                ...placement.css,
                transform: transformValue,
                color: sub.subtitleStyle?.color ?? '#ffffff',
                backgroundColor: `rgba(0, 0, 0, ${sub.subtitleStyle?.bgOpacity ?? 0.58})`,
                fontSize: `${Math.max(12, Math.round((sub.subtitleStyle?.fontSize ?? 26) * 0.55))}px`,
              }}
            >
              {sub.subtitleText}
            </div>
          );
        })}

        {selectedActiveClip && !activeCreationSlot ? (
          <div
            className="absolute inset-4 z-20 border border-[#00c1cd]/90 shadow-[0_0_0_1px_rgba(0,193,205,0.25)]"
            onPointerDown={(e) =>
              handleBoxDragStart(
                e,
                { kind: 'clip', id: selectedActiveClip.id },
                selectedActiveClip.transform ?? DEFAULT_CLIP_TRANSFORM,
                'move',
              )
            }
          >
            {BOUNDING_HANDLES.map((handle) => (
              <span
                key={handle.id}
                onPointerDown={(e) =>
                  handleBoxDragStart(
                    e,
                    { kind: 'clip', id: selectedActiveClip.id },
                    selectedActiveClip.transform ?? DEFAULT_CLIP_TRANSFORM,
                    'scale',
                  )
                }
                className={`absolute h-2.5 w-2.5 rounded-[2px] border border-[#00c1cd] bg-white shadow ${handle.className}`}
              />
            ))}
          </div>
        ) : null}

        {activeCreationSlot ? (
          <div
            data-testid="creation-slot-stage-overlay"
            onClick={() => onSelectCreation?.(activeCreationSlot.id)}
            onPointerDown={(e) =>
              handleBoxDragStart(
                e,
                { kind: 'creation', id: activeCreationSlot.id },
                activeCreationSlot.transform ?? DEFAULT_CLIP_TRANSFORM,
                'move',
              )
            }
            className="absolute inset-5 z-30 flex flex-col items-center justify-center border-[1.5px] border-white bg-[#1a1d28]/75 backdrop-blur-[2px]"
            style={{
              left: `calc(1.25rem + ${(activeCreationSlot.transform?.x ?? 0) / outputWidth * 100}%)`,
              right: `calc(1.25rem - ${(activeCreationSlot.transform?.x ?? 0) / outputWidth * 100}%)`,
              top: `calc(1.25rem + ${(activeCreationSlot.transform?.y ?? 0) / outputHeight * 100}%)`,
              bottom: `calc(1.25rem - ${(activeCreationSlot.transform?.y ?? 0) / outputHeight * 100}%)`,
              transform: `scale(${activeCreationSlot.transform?.scale ?? 1})`,
            }}
          >
            {BOUNDING_HANDLES.map((handle) => (
              <span
                key={handle.id}
                data-transform-handle={handle.id}
                onPointerDown={(e) =>
                  handleBoxDragStart(
                    e,
                    { kind: 'creation', id: activeCreationSlot.id },
                    activeCreationSlot.transform ?? DEFAULT_CLIP_TRANSFORM,
                    'scale',
                  )
                }
                className={`absolute h-2.5 w-2.5 rounded-[2px] border border-black/40 bg-white shadow ${handle.className}`}
              />
            ))}

            <div className="flex items-center gap-2 rounded-full border border-white/20 bg-black/65 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg">
              {activeCreationSlot.status === 'generating' ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00c1cd]" />
                  <span>正在生成 {activeCreationSlot.progressPercent ?? 20}%</span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center text-[#00c1cd]">
                    <Play className="h-3 w-3 fill-current" />
                    <Plus className="-ml-0.5 h-3 w-3 stroke-[2.5]" />
                  </span>
                  <span>待生成片段</span>
                </>
              )}
            </div>
            {activeCreationSlot.prompt ? (
              <p className="mt-1.5 max-w-[78%] truncate text-[11px] text-white/65">
                {activeCreationSlot.prompt}
              </p>
            ) : null}

            <button
              type="button"
              aria-label="重新生成待生成片段"
              title="立即生成 / 重新生成此槽位"
              disabled={activeCreationSlot.status === 'generating'}
              onClick={(e) => {
                e.stopPropagation();
                onRegenerateCreation?.(activeCreationSlot.id);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute bottom-2.5 left-1/2 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full border border-white/25 bg-white/15 text-white transition hover:border-[#00c1cd] hover:bg-[#00c1cd]/25 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${activeCreationSlot.status === 'generating' ? 'animate-spin' : ''}`} />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
