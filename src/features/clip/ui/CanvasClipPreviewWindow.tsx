import { useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Expand, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import type { ClipProject, ClipTransform } from '../domain/clipProject';
import { ClipCompositePreviewStage } from './ClipCompositePreviewStage';
import { formatTimecodeMSF } from './clipTimecode';

interface Props {
  project: ClipProject;
  groupName: string;
  playheadSec: number;
  durationSec: number;
  isPlaying: boolean;
  aspectRatio: '16:9' | '9:16' | '1:1' | '4:3';
  fps: number;
  dockHeightPx: number;
  selectedClipIds: readonly string[];
  selectedCreationId: string | null;
  onTogglePlay: () => void;
  onChangeAspectRatio: (ratio: '16:9' | '9:16' | '1:1' | '4:3') => void;
  onReframe: () => void;
  onExpandToEditor: () => void;
  onClosePreview: () => void;
  onSelectCreation: (creationId: string) => void;
  onRegenerateCreation: (creationId: string) => void;
  onUpdateTransform: (target: { kind: 'clip' | 'creation'; id: string }, next: Partial<ClipTransform>) => void;
}

const MIN_PREVIEW_WIDTH = 320;
const MAX_PREVIEW_WIDTH = 720;
const SNAP_THRESHOLD_PX = 24;
const DOCK_RIGHT_OFFSET_PX = 12;
const DOCK_GAP_PX = 12;

export function CanvasClipPreviewWindow({
  project,
  groupName,
  playheadSec,
  durationSec,
  isPlaying,
  aspectRatio,
  fps,
  dockHeightPx,
  selectedClipIds,
  selectedCreationId,
  onTogglePlay,
  onChangeAspectRatio,
  onReframe,
  onExpandToEditor,
  onClosePreview,
  onSelectCreation,
  onRegenerateCreation,
  onUpdateTransform,
}: Props) {
  const [widthPx, setWidthPx] = useState<number>(420);
  const [maximized, setMaximized] = useState<boolean>(false);
  const [docked, setDocked] = useState<boolean>(true);
  // Offset from the default magnetic anchor `{ right: 12, bottom: dockHeightPx + 12 }`
  const [freeOffset, setFreeOffset] = useState<{ right: number; bottom: number }>({
    right: DOCK_RIGHT_OFFSET_PX,
    bottom: dockHeightPx + 12 + DOCK_GAP_PX,
  });
  const [muted, setMuted] = useState(false);
  const volume: number = 1;

  const anchorRight = DOCK_RIGHT_OFFSET_PX;
  const anchorBottom = dockHeightPx + 12 + DOCK_GAP_PX;

  const effectiveWidthPx = maximized ? 680 : widthPx;
  const heightPx = useMemo(() => {
    const ratioFactor =
      aspectRatio === '9:16'
        ? 16 / 9
        : aspectRatio === '1:1'
          ? 1
          : aspectRatio === '4:3'
            ? 3 / 4
            : 9 / 16;
    const rawStageH = Math.round(effectiveWidthPx * ratioFactor);
    const clampedStageH = Math.min(480, Math.max(180, rawStageH));
    return 76 + clampedStageH;
  }, [effectiveWidthPx, aspectRatio]);

  const effectiveRight = docked ? anchorRight : freeOffset.right;
  const effectiveBottom = docked ? anchorBottom : freeOffset.bottom;

  const handleDragPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button, select, input')) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const initRight = effectiveRight;
    const initBottom = effectiveBottom;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      const candidateRight = Math.max(8, initRight - dx);
      const candidateBottom = Math.max(24, initBottom - dy);

      const distToAnchor = Math.hypot(
        candidateRight - anchorRight,
        candidateBottom - anchorBottom,
      );
      if (distToAnchor <= SNAP_THRESHOLD_PX) {
        setDocked(true);
        setFreeOffset({ right: anchorRight, bottom: anchorBottom });
      } else {
        setDocked(false);
        setFreeOffset({ right: candidateRight, bottom: candidateBottom });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleResizePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    side: 'left' | 'right',
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const initWidth = widthPx;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const delta = side === 'left' ? -dx : dx;
      const nextWidth = Math.min(MAX_PREVIEW_WIDTH, Math.max(MIN_PREVIEW_WIDTH, Math.round(initWidth + delta)));
      setWidthPx(nextWidth);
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
      data-canvas-v3-clip-preview="true"
      data-canvas-overlay-ui="true"
      data-action-ui-id="canvas.clip-studio-preview"
      data-docked={docked ? 'true' : 'false'}
      aria-label="剪辑浮动预览窗"
      style={{
        right: `${effectiveRight}px`,
        bottom: `${effectiveBottom}px`,
        width: `${effectiveWidthPx}px`,
        height: `${heightPx}px`,
      }}
      className="dark group/preview absolute z-[10120] flex flex-col overflow-hidden rounded-xl border border-[#2a2d36] bg-[#16171b]/96 font-sans text-white shadow-[0_24px_64px_rgba(0,0,0,0.65)] backdrop-blur-xl"
    >
      {/* Left/Right Resize Grips (`320..720px`) */}
      <div
        data-preview-resize="left"
        onPointerDown={(e) => handleResizePointerDown(e, 'left')}
        className="absolute inset-y-2 left-0 z-30 w-2 cursor-ew-resize"
      />
      <div
        data-preview-resize="right"
        onPointerDown={(e) => handleResizePointerDown(e, 'right')}
        className="absolute inset-y-2 right-0 z-30 w-2 cursor-ew-resize"
      />

      <div
        data-clip-preview-drag-handle="true"
        onPointerDown={handleDragPointerDown}
        className="flex h-10 shrink-0 cursor-grab items-center gap-2 border-b border-white/[0.08] pl-3.5 pr-1.5 active:cursor-grabbing"
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-white/90"
          aria-hidden="true"
        >
          <path d="M8 3H5a2 2 0 0 0-2 2v3" />
          <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
          <path d="M3 16v3a2 2 0 0 0 2 2h3" />
          <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
        </svg>
        <span className="shrink-0 text-xs font-semibold text-white">预览</span>
        <span className="min-w-0 truncate text-xs text-white/55">{groupName}</span>

        <button
          type="button"
          title="关闭预览窗"
          aria-label="关闭预览窗"
          onClick={onClosePreview}
          className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/55 transition hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1 bg-[#0b0c0f]">
        <ClipCompositePreviewStage
          project={project}
          playheadSec={playheadSec}
          isPlaying={isPlaying}
          muted={muted}
          volume={volume}
          aspectRatio={aspectRatio}
          selectedClipIds={selectedClipIds}
          selectedCreationId={selectedCreationId}
          onSelectCreation={onSelectCreation}
          onRegenerateCreation={onRegenerateCreation}
          onUpdateTransform={onUpdateTransform}
        />
      </div>

      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-white/[0.08] bg-[#141519] px-3 text-xs">
        <div className="flex items-center gap-1.5">
          <select
            aria-label="预览画幅比例"
            data-action-ui-id="clip-studio.canvas.preview-ratio"
            value={aspectRatio}
            onChange={(e) => onChangeAspectRatio(e.target.value as '16:9' | '9:16' | '1:1' | '4:3')}
            className="h-7 cursor-pointer rounded-md bg-transparent px-1.5 text-xs tabular-nums text-white/65 outline-none transition hover:bg-white/8 hover:text-white"
          >
            <option value="16:9" className="bg-[#181a20]">16:9</option>
            <option value="9:16" className="bg-[#181a20]">9:16</option>
            <option value="1:1" className="bg-[#181a20]">1:1</option>
            <option value="4:3" className="bg-[#181a20]">4:3</option>
          </select>
          <button type="button" onClick={onReframe} className="h-7 rounded px-1.5 text-xs text-white/65 hover:bg-white/10">人物居中</button>
        </div>

        <div className="flex items-center gap-2.5" data-testid="preview-timecode">
          <span className="font-mono text-xs tabular-nums text-white/75">
            {formatTimecodeMSF(playheadSec, fps).slice(0, 5)}
          </span>
          <button
            type="button"
            data-action-ui-id="clip-studio.canvas.preview-play"
            aria-label={isPlaying ? '暂停预览' : '播放预览'}
            onClick={onTogglePlay}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/12 text-white transition hover:bg-white/22"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current ml-0.5" />}
          </button>
          <span className="font-mono text-xs tabular-nums text-white/50">
            {formatTimecodeMSF(durationSec, fps).slice(0, 5)}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={muted ? '取消静音' : '静音'}
            onClick={() => setMuted((m) => !m)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white"
          >
            {muted || volume === 0 ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            title={maximized ? '还原预览窗口尺寸' : '放大预览窗口 (双击进入手动剪辑)'}
            aria-label="切换到完整剪辑台"
            onClick={() => {
              setMaximized((m) => !m);
              onExpandToEditor();
            }}
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white"
          >
            <Expand className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
