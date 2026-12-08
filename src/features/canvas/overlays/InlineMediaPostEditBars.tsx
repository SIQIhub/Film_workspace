import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, CheckSquare, Columns2, Maximize2, Trash2, Volume2, Wand2, X } from 'lucide-react';

import { UiButton, UiModal, UiSelect } from '@/components/ui';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { runNodeMediaEdit } from '@/features/canvas/application/media';
import { canvasEventBus } from '@/features/canvas/application/canvasServices';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES, isGroupNode, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { resolveImageDisplayUrl } from '@/features/canvas/application/imageData';
import { useChannelAudioModelCatalog } from '@/features/channels/application/audioModelCatalog';
import { openMediaKitTool } from '@/features/mediakit/MediaKitTools';
import { useCanvasStore } from '@/stores/canvasStore';

import { executeCustomGridCropSlice } from './InPlaceMediaOverlays';

const GRID_PRESETS = [
  { label: '2×2', rows: 2, cols: 2 },
  { label: '3×3', rows: 3, cols: 3 },
  { label: '4×4', rows: 4, cols: 4 },
  { label: '5×5', rows: 5, cols: 5 },
] as const;

const SPEED_RANGE = { min: 0.1, max: 4, step: 0.1 } as const;
const WAVEFORM_96 = Array.from({ length: 96 }, (_, i) => Math.round(22 + Math.abs(Math.sin(i * 1.41) * 0.6 + Math.cos(i * 0.37) * 0.4) * 70));

export const OVERWRITE_CONFIRM_STORAGE_KEY = 'canvas:overwrite-regenerate-confirm-skip:v1';

export function OverwriteConfirmationDialog({ open, title, description, onCancel, onConfirm }: {
  open: boolean;
  title?: string;
  description?: string;
  onCancel(): void;
  onConfirm(skipNextTime: boolean): void;
}) {
  const [skip, setSkip] = useState(false);
  if (!open) return null;
  return (
    <UiModal
      isOpen
      title={title || '新生成的内容将覆盖已有内容'}
      description={description || '若希望保留当前版本，可引用此节点新建下游节点'}
      onClose={onCancel}
      widthClassName="w-[320px]"
      footer={(
        <div className="flex w-full flex-col gap-2.5">
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-8 rounded-lg bg-[#3b3b3b] px-4 text-xs font-medium text-white hover:bg-[#4a4a4a]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => onConfirm(skip)}
              className="h-8 rounded-lg bg-white px-4 text-xs font-semibold text-black hover:opacity-90"
            >
              确认
            </button>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-text-muted">
            <input type="checkbox" checked={skip} onChange={(event) => setSkip(event.target.checked)} />
            不再提示
          </label>
        </div>
      )}
    >
      {null}
    </UiModal>
  );
}

export function shouldConfirmOverwrite(nodeId: string): boolean {
  try {
    if (window.localStorage.getItem(OVERWRITE_CONFIRM_STORAGE_KEY) === '1') return false;
  } catch { /* ignore */ }
  const node = useCanvasStore.getState().nodes.find((item) => item.id === nodeId);
  if (!node) return false;
  const text = typeof node.data.content === 'string' ? node.data.content
    : typeof node.data.prompt === 'string' ? node.data.prompt
      : '';
  return text.trim().length > 0;
}

export function rememberOverwriteSkip(skip: boolean) {
  if (!skip) return;
  try { window.localStorage.setItem(OVERWRITE_CONFIRM_STORAGE_KEY, '1'); } catch { /* ignore */ }
}

/**
 * Grid Crop Bottom Control Bar (补遗二 .controls-yA7yaq, 40px):
 * `[× 取消] | [☑ 已选 M/N] [2×2..5×5 / 自定义 5×5] [原图 / 高清 2K / 高清 4K ▾] | [✓ 确认]`
 */
export function GridCropInlineBar({ nodeId }: { nodeId: string }) {
  const node = useCanvasStore((state) => state.nodes.find((item) => item.id === nodeId));
  const rows = typeof node?.data.gridCropRows === 'number' ? node.data.gridCropRows : 3;
  const cols = typeof node?.data.gridCropCols === 'number' ? node.data.gridCropCols : 3;
  const total = rows * cols;
  const [customOpen, setCustomOpen] = useState(false);
  const [quality, setQuality] = useState<'1x' | '2K' | '4K'>('1x');
  const [mask, setMask] = useState<boolean[]>(() => (
    Array.isArray(node?.data.gridCropCustomMask) && node.data.gridCropCustomMask.length === 25
      ? node.data.gridCropCustomMask.map(Boolean)
      : Array.from({ length: 25 }, () => true)
  ));

  const selectedCount = useMemo(() => {
    const raw = node?.data.gridCropCustomMask;
    if (Array.isArray(raw) && raw.length === total) return raw.filter(Boolean).length;
    return total;
  }, [node?.data.gridCropCustomMask, total]);

  const apply = async () => {
    try {
      const factor = quality === '4K' ? 4 : quality === '2K' ? 2 : 1;
      await executeCustomGridCropSlice(nodeId, factor);
    } catch {
      await runNodeMediaEdit(nodeId, { kind: 'image.grid', rows, columns: cols });
      useCanvasStore.getState().updateNodeData(nodeId, { isGridCropMode: false });
    }
  };

  return (
    <div className="node-composer flex min-h-[42px] flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs" data-testid="grid-crop-bar">
      <button
        type="button"
        aria-label="取消宫格裁切"
        className="grid size-7 place-items-center rounded-lg hover:bg-white/10"
        onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { isGridCropMode: false })}
      >
        <X className="size-4" />
      </button>
      <span className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-2 py-1 text-[11px] tabular-nums">
        <CheckSquare className="size-3.5 text-[#00c1cd]" />
        {`已选 ${selectedCount}/${total}`}
      </span>
      {GRID_PRESETS.map((preset) => (
        <button
          key={preset.label}
          type="button"
          aria-pressed={rows === preset.rows && cols === preset.cols}
          className="canvas-action"
          onClick={() => {
            useCanvasStore.getState().updateNodeData(nodeId, {
              gridCropRows: preset.rows,
              gridCropCols: preset.cols,
              gridCropColSplits: undefined,
              gridCropRowSplits: undefined,
              gridCropCustomMask: Array.from({ length: preset.rows * preset.cols }, () => true),
            });
          }}
        >
          {preset.label}
        </button>
      ))}
      <button type="button" className="canvas-action" onClick={() => setCustomOpen(true)}>自定义 5×5</button>
      <select
        aria-label="裁切导出清晰度"
        value={quality}
        onChange={(e) => setQuality(e.target.value as '1x' | '2K' | '4K')}
        className="h-7 rounded-lg border border-white/12 bg-[#1c1c1e] px-2 text-xs text-white"
      >
        <option value="1x">原图直出</option>
        <option value="2K">高清 2K</option>
        <option value="4K">高清 4K</option>
      </select>
      <button
        type="button"
        onClick={() => void apply()}
        className="inline-flex h-7 items-center gap-1 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:opacity-90"
      >
        <Check className="size-3.5" />
        <span>确认</span>
      </button>

      {customOpen ? (
        <UiModal isOpen title="5×5 矩阵选择" onClose={() => setCustomOpen(false)} footer={
          <UiButton variant="primary" onClick={() => {
            useCanvasStore.getState().updateNodeData(nodeId, { gridCropCustomMask: mask, gridCropRows: 5, gridCropCols: 5 });
            setCustomOpen(false);
          }}>确定</UiButton>
        }>
          <div className="grid grid-cols-5 gap-1 p-2" role="grid" aria-label="宫格选择矩阵">
            {mask.map((active, index) => (
              <button
                key={index}
                type="button"
                className={`aspect-square rounded border text-[10px] ${active ? 'border-[#00c1cd] bg-[#00c1cd]/20' : 'border-border/60 bg-transparent'}`}
                aria-pressed={active}
                onClick={() => setMask((current) => current.map((value, i) => (i === index ? !value : value)))}
              >
                {index + 1}
              </button>
            ))}
          </div>
        </UiModal>
      ) : null}
    </div>
  );
}

/**
 * Subtitle Removal Control Bar (补遗三 .controlBar-NdhKge, 40px):
 * `[× 取消] | [智能擦除 | 框选擦除] | [✓ 确认去字幕]`
 */
export function SubtitleRemovalModeBar({ nodeId }: { nodeId: string }) {
  const mode = useCanvasStore((state) => {
    const value = state.nodes.find((item) => item.id === nodeId)?.data.subtitleRemovalMode;
    return value === 'selection' ? 'selection' : 'smart';
  });

  return (
    <div className="node-composer flex h-[42px] items-center gap-2 px-2.5 text-xs" data-testid="subtitle-removal-bar">
      <button
        type="button"
        aria-label="取消去字幕"
        className="grid size-7 place-items-center rounded-lg hover:bg-white/10"
        onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { subtitleRemovalMode: null })}
      >
        <X className="size-4" />
      </button>
      <div className="flex rounded-lg bg-black/40 p-0.5">
        {(['smart', 'selection'] as const).map((entry) => (
          <button
            key={entry}
            type="button"
            aria-pressed={mode === entry}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              mode === entry ? 'bg-white/18 text-white' : 'text-[#949494] hover:text-white'
            }`}
            onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { subtitleRemovalMode: entry })}
          >
            {entry === 'smart' ? '智能擦除' : '框选擦除'}
          </button>
        ))}
      </div>
      {mode === 'selection' ? (
        <span className="text-[11px] text-[#7ce8ef]">在上方视频画面拖拽绘制擦除框</span>
      ) : null}
      <button
        type="button"
        onClick={() => {
          void openMediaKitTool('erase-video-subtitle', nodeId);
          useCanvasStore.getState().updateNodeData(nodeId, { subtitleRemovalMode: null });
        }}
        className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:opacity-90"
      >
        <Check className="size-3.5" />
        <span>确认去字幕</span>
      </button>
    </div>
  );
}

/**
 * Video Clip Bottom Panel (补遗三 `440×40px` filmstrip timeline with real extracted thumbnails & ew-resize handles).
 */
export function VideoFrameTrimBar({ nodeId }: { nodeId: string }) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId));
  const duration = typeof node?.data.durationSeconds === 'number' && node.data.durationSeconds > 0 ? node.data.durationSeconds : 6;
  const videoSrc = (typeof node?.data.localVideoUrl === 'string' && node.data.localVideoUrl)
    || (typeof node?.data.videoUrl === 'string' && node.data.videoUrl)
    || '';

  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(() => duration);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEndSeconds((cur) => Math.min(duration, Math.max(0.2, cur || duration)));
  }, [duration]);

  // Extract 8 real filmstrip frames when video source is available
  useEffect(() => {
    if (!videoSrc) return;
    let cancelled = false;
    void (async () => {
      try {
        const v = document.createElement('video');
        v.crossOrigin = 'anonymous';
        v.muted = true;
        v.preload = 'auto';
        v.src = videoSrc;
        await new Promise<void>((res, rej) => {
          v.onloadeddata = () => res();
          v.onerror = () => rej(new Error('load error'));
        });
        const total = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration;
        const frames: string[] = [];
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 36;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        for (let i = 0; i < 8; i++) {
          if (cancelled) return;
          v.currentTime = Math.min(total - 0.05, (i / 8) * total);
          await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 120); });
          ctx.drawImage(v, 0, 0, c.width, c.height);
          frames.push(c.toDataURL('image/jpeg', 0.65));
        }
        if (!cancelled) setThumbs(frames);
      } catch { /* fallback to gradient strip */ }
    })();
    return () => { cancelled = true; };
  }, [duration, videoSrc]);

  const beginHandleDrag = (side: 'start' | 'end', ev: ReactPointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const onMove = (me: PointerEvent) => {
      const ratio = Math.max(0, Math.min(1, (me.clientX - rect.left) / rect.width));
      const sec = Math.round(ratio * duration * 10) / 10;
      if (side === 'start') setStartSeconds(Math.min(endSeconds - 0.2, Math.max(0, sec)));
      else setEndSeconds(Math.max(startSeconds + 0.2, Math.min(duration, sec)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const leftPct = (startSeconds / Math.max(0.1, duration)) * 100;
  const widthPct = (Math.max(0.2, endSeconds - startSeconds) / Math.max(0.1, duration)) * 100;

  return (
    <div className="node-composer flex h-[46px] w-[448px] items-center gap-2 px-2 text-xs" data-testid="video-frame-trim-bar">
      <button
        type="button"
        aria-label="关闭视频截取"
        className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/10"
        onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { isVideoFrameTrimMode: false })}
      >
        <X className="size-4" />
      </button>

      {/* 360×36 Filmstrip Timeline */}
      <div ref={trackRef} className="relative h-[36px] flex-1 overflow-hidden rounded-lg bg-[#16171a] select-none">
        <div className="flex h-full w-full">
          {thumbs.length > 0 ? (
            thumbs.map((src, i) => <img key={i} src={src} alt="" className="h-full flex-1 object-cover opacity-75" draggable={false} />)
          ) : (
            Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="h-full flex-1 border-r border-white/[0.06] bg-gradient-to-b from-white/10 to-white/[0.02]" />
            ))
          )}
        </div>

        <div
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          className="absolute inset-y-0 rounded-md border-2 border-white bg-white/10 shadow-[0_0_0_999px_rgba(0,0,0,0.55)]"
        >
          <span
            onPointerDown={(e) => beginHandleDrag('start', e)}
            className="absolute -left-1.5 inset-y-0 w-3 cursor-ew-resize rounded-l bg-white"
          />
          <span
            onPointerDown={(e) => beginHandleDrag('end', e)}
            className="absolute -right-1.5 inset-y-0 w-3 cursor-ew-resize rounded-r bg-white"
          />
          <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white">
            {`${(endSeconds - startSeconds).toFixed(1)}s`}
          </span>
        </div>
      </div>

      <button
        type="button"
        aria-label="确认视频裁剪"
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-black hover:opacity-90"
        onClick={async () => {
          await runNodeMediaEdit(nodeId, { kind: 'video.trim', startSeconds, endSeconds });
          useCanvasStore.getState().updateNodeData(nodeId, { isVideoFrameTrimMode: false });
        }}
      >
        <Check className="size-4 stroke-[2.5]" />
      </button>
    </div>
  );
}

/**
 * Video Audio Optimization Bottom Panel (补遗三 `VideoAudioOptimizationPanel` — 视频配音).
 */
export function VideoAudioOptimizationPanel({ nodeId }: { nodeId: string }) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId));
  const audioCatalog = useChannelAudioModelCatalog();
  const [modelId, setModelId] = useState<string>(() => audioCatalog.find((e) => e.usable)?.id ?? '');
  const [dubPrompt, setDubPrompt] = useState<string>(() => {
    const srcPrompt = typeof node?.data.prompt === 'string' && node.data.prompt.trim()
      ? node.data.prompt.trim()
      : typeof node?.data.sourcePrompt === 'string' && node.data.sourcePrompt.trim()
        ? node.data.sourcePrompt.trim()
        : '画面动作与环境空间';
    return `为以下视频画面生成契合口型与动作节拍的立体配音及环境音效：${srcPrompt.slice(0, 80)}`;
  });

  return (
    <div className="node-composer flex w-[min(92vw,540px)] flex-col gap-2 p-3 text-xs" data-testid="video-audio-optimization-panel">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-[#7ce8ef]">
          <Volume2 className="size-3.5" />
          <span>视频配音 · 音频优化</span>
        </div>
        <button
          type="button"
          aria-label="关闭视频配音面板"
          className="canvas-action canvas-action--icon"
          onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { audioOptimizeComposerMode: false })}
        >
          <X className="size-3.5" />
        </button>
      </div>
      <textarea
        value={dubPrompt}
        onChange={(e) => setDubPrompt(e.target.value)}
        rows={2}
        className="thin-scrollbar w-full resize-none rounded-lg border border-white/10 bg-transparent px-2 py-1.5 text-xs outline-none focus:border-white/25"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="rounded bg-white/10 px-2 py-1 text-[11px]">视频配音</span>
          <select
            aria-label="配音模型"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            className="h-7 rounded-lg border border-white/12 bg-[#1c1c1e] px-2 text-xs text-white"
          >
            <option value="">{audioCatalog.some((entry) => entry.usable) ? '请选择音频模型' : '未配置音频模型'}</option>
            {audioCatalog.filter((entry) => entry.usable).map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.modelLabel}</option>
            ))}
          </select>
          <span className="rounded border border-white/10 px-2 py-1 text-[11px] text-[#949494]">时长：智能</span>
        </div>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:opacity-90"
          onClick={async () => {
            const pos = { x: (node?.position.x ?? 0) + 420, y: node?.position.y ?? 0 };
            await canvasCommandRegistry.execute({
              type: 'canvas.batch',
              version: CANVAS_COMMAND_VERSION,
              input: {
                steps: [
                  {
                    type: 'node.create',
                    version: CANVAS_COMMAND_VERSION,
                    input: {
                      nodeType: CANVAS_NODE_TYPES.aiAudio,
                      position: pos,
                      configuration: {
                        displayName: '视频配音音轨',
                        prompt: dubPrompt,
                        ...(modelId ? { modelId } : {}),
                        subType: 'video_dubbing',
                      },
                    },
                  },
                  {
                    type: 'edge.connect',
                    version: CANVAS_COMMAND_VERSION,
                    input: { sourceNodeId: nodeId, targetNodeId: '$step[0].nodeId' },
                  },
                ],
              },
            }, 'ui');
            useCanvasStore.getState().updateNodeData(nodeId, { audioOptimizeComposerMode: false });
          }}
        >
          <span>生成视频配音</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Audio Waveform Trim Bottom Bar (补遗四 `440×40px` 96-point waveform slider + `[✓]`).
 */
export function AudioWaveformTrimBar({ nodeId }: { nodeId: string }) {
  const duration = useCanvasStore((state) => {
    const d = state.nodes.find((item) => item.id === nodeId)?.data.durationSeconds;
    return typeof d === 'number' && d > 0 ? d : 6;
  });
  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(() => Math.max(0.5, duration));
  const waveRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setEndSeconds((cur) => Math.min(duration, Math.max(startSeconds + 0.1, cur || duration)));
  }, [duration, startSeconds]);

  const beginDrag = (side: 'start' | 'end', ev: ReactPointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const rect = waveRef.current?.getBoundingClientRect();
    if (!rect) return;
    const onMove = (me: PointerEvent) => {
      const ratio = Math.max(0, Math.min(1, (me.clientX - rect.left) / rect.width));
      const sec = Math.round(ratio * duration * 10) / 10;
      if (side === 'start') setStartSeconds(Math.min(endSeconds - 0.1, Math.max(0, sec)));
      else setEndSeconds(Math.max(startSeconds + 0.1, Math.min(duration, sec)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const leftPct = (startSeconds / Math.max(0.1, duration)) * 100;
  const widthPct = (Math.max(0.1, endSeconds - startSeconds) / Math.max(0.1, duration)) * 100;

  return (
    <div className="node-composer flex h-[46px] w-[448px] items-center gap-2 px-2 text-xs" data-testid="audio-waveform-trim-bar">
      <button
        type="button"
        aria-label="关闭音频截取"
        className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-white/10"
        onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { isAudioTrimMode: false })}
      >
        <X className="size-4" />
      </button>

      <div ref={waveRef} className="relative flex h-[34px] flex-1 items-center gap-[1.5px] overflow-hidden rounded-lg bg-[#16171a] px-1 select-none">
        {WAVEFORM_96.map((h, i) => (
          <span key={i} className="min-w-[1px] flex-1 rounded-full bg-white/35" style={{ height: `${h}%` }} />
        ))}
        <div
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          className="absolute inset-y-0 rounded border-2 border-[#00c1cd] bg-[#00c1cd]/18 shadow-[0_0_0_999px_rgba(0,0,0,0.5)]"
        >
          <span onPointerDown={(e) => beginDrag('start', e)} className="absolute -left-1.5 inset-y-0 w-3 cursor-ew-resize rounded-l bg-[#00c1cd]" />
          <span onPointerDown={(e) => beginDrag('end', e)} className="absolute -right-1.5 inset-y-0 w-3 cursor-ew-resize rounded-r bg-[#00c1cd]" />
          <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white">
            {`${(endSeconds - startSeconds).toFixed(1)}s`}
          </span>
        </div>
      </div>

      <button
        type="button"
        aria-label="确认音频裁剪"
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-white text-black hover:opacity-90"
        onClick={async () => {
          await runNodeMediaEdit(nodeId, { kind: 'audio.slice', startSeconds, endSeconds });
          useCanvasStore.getState().updateNodeData(nodeId, { isAudioTrimMode: false });
        }}
      >
        <Check className="size-4 stroke-[2.5]" />
      </button>
    </div>
  );
}

export function AudioSpeedBar({ nodeId }: { nodeId: string }) {
  const rate = useCanvasStore((state) => {
    const value = state.nodes.find((item) => item.id === nodeId)?.data.audioPlaybackRate;
    return typeof value === 'number' && value > 0 ? value : 1;
  });
  return (
    <div className="node-composer flex h-[42px] items-center gap-2 px-2.5 text-xs" data-testid="audio-speed-bar">
      <button
        type="button"
        aria-label="取消音频变速"
        className="grid size-7 place-items-center rounded-lg hover:bg-white/10"
        onClick={() => useCanvasStore.getState().updateNodeData(nodeId, { audioSpeedEditMode: false })}
      >
        <X className="size-4" />
      </button>
      <span className="font-mono text-xs tabular-nums text-text-muted">倍速 {rate.toFixed(1)}x</span>
      <input
        type="range"
        min={SPEED_RANGE.min}
        max={SPEED_RANGE.max}
        step={SPEED_RANGE.step}
        value={rate}
        onChange={(event) => {
          const next = Number(event.target.value);
          useCanvasStore.getState().updateNodeData(nodeId, { audioPlaybackRate: next, audioSpeedEditMode: true });
        }}
        className="min-w-[140px] flex-1"
        aria-label="音频倍速"
      />
      <UiSelect
        aria-label="预设倍速"
        value={String(rate)}
        onChange={(event) => useCanvasStore.getState().updateNodeData(nodeId, { audioPlaybackRate: Number(event.target.value) })}
      >
        {[0.5, 1, 1.5, 2, 4].map((entry) => <option key={entry} value={entry}>{entry}x</option>)}
      </UiSelect>
      <UiButton size="sm" variant="primary" icon={<Wand2 size={14} />} onClick={async () => {
        await runNodeMediaEdit(nodeId, { kind: 'audio.rate', rate });
        useCanvasStore.getState().updateNodeData(nodeId, { audioSpeedEditMode: false });
      }}>确认</UiButton>
    </div>
  );
}

function formatTimelineTick(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface FilmTimelineSegment {
  id: string;
  nodeId: string;
  title: string;
  durationSeconds: number;
  inSeconds?: number;
  outSeconds?: number;
}

function resolveAbsPosition(node: CanvasNode, byId: ReadonlyMap<string, CanvasNode>): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  const visited = new Set<string>([node.id]);
  let pid = node.parentId;
  while (pid && !visited.has(pid)) {
    visited.add(pid);
    const parent = byId.get(pid);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    pid = parent.parentId;
  }
  return { x, y };
}

function sortNodesSpatially(list: CanvasNode[], byId: ReadonlyMap<string, CanvasNode>, preferShotOrder = false): CanvasNode[] {
  return [...list].sort((a, b) => {
    if (preferShotOrder) {
      const sa = typeof a.data.storyboardShotNumber === 'number' ? a.data.storyboardShotNumber : Number.POSITIVE_INFINITY;
      const sb = typeof b.data.storyboardShotNumber === 'number' ? b.data.storyboardShotNumber : Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
    }
    const pa = resolveAbsPosition(a, byId);
    const pb = resolveAbsPosition(b, byId);
    return Math.abs(pa.y - pb.y) > 48 ? pa.y - pb.y : pa.x - pb.x;
  });
}

export function resolveFilmPreviewConnectedNodes(
  filmNodeId: string,
  nodes: CanvasNode[],
  edges: Array<{ source: string; target: string }>,
): CanvasNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result: CanvasNode[] = [];
  const seen = new Set<string>();
  const pushNode = (candidate: CanvasNode | undefined) => {
    if (!candidate || seen.has(candidate.id) || candidate.id === filmNodeId) return;
    if (isGroupNode(candidate)) {
      const preferShot = candidate.data.sortMode === 'shot';
      const children = sortNodesSpatially(
        nodes.filter((child) => child.parentId === candidate.id),
        byId,
        preferShot,
      );
      children.forEach(pushNode);
      return;
    }
    seen.add(candidate.id);
    result.push(candidate);
  };
  const directChildren = sortNodesSpatially(nodes.filter((node) => node.parentId === filmNodeId), byId);
  directChildren.forEach(pushNode);

  const incomingSources: CanvasNode[] = [];
  const seenEdgeSources = new Set<string>();
  for (const edge of edges) {
    if (edge.target === filmNodeId && !seenEdgeSources.has(edge.source)) {
      seenEdgeSources.add(edge.source);
      const src = byId.get(edge.source);
      if (src) incomingSources.push(src);
    }
  }
  sortNodesSpatially(incomingSources, byId).forEach(pushNode);
  return result;
}

export function syncFilmPreviewSegments(
  connectedNodes: CanvasNode[],
  customSegments: FilmTimelineSegment[] | null | undefined,
): FilmTimelineSegment[] {
  const connectedIds = new Set(connectedNodes.map((item) => item.id));
  const buildSegment = (item: CanvasNode): FilmTimelineSegment => {
    const dur = typeof item.data.durationSeconds === 'number' && item.data.durationSeconds > 0
      ? Math.round(item.data.durationSeconds * 100) / 100
      : typeof item.data.storyboardDurationSeconds === 'number' && item.data.storyboardDurationSeconds > 0
        ? item.data.storyboardDurationSeconds
        : 4;
    return {
      id: `seg-${item.id}`,
      nodeId: item.id,
      title: resolveNodeDisplayName(item.type, item.data),
      durationSeconds: dur,
      inSeconds: 0,
      outSeconds: dur,
    };
  };

  if (!customSegments || customSegments.length === 0) {
    return connectedNodes.map(buildSegment);
  }

  const kept = customSegments.filter((seg) => connectedIds.has(seg.nodeId));
  const coveredIds = new Set(kept.map((seg) => seg.nodeId));
  const appended = connectedNodes.filter((item) => !coveredIds.has(item.id)).map(buildSegment);
  return [...kept, ...appended];
}

const FILMSTRIP_CACHE = new Map<string, string[]>();
const FILMSTRIP_PENDING = new Map<string, Promise<string[]>>();

function extractClipFilmstrip(videoSrc: string, count = 5): Promise<string[]> {
  const cached = FILMSTRIP_CACHE.get(videoSrc);
  if (cached) return Promise.resolve(cached);
  const pending = FILMSTRIP_PENDING.get(videoSrc);
  if (pending) return pending;

  const task = new Promise<string[]>((resolve) => {
    if (typeof document === 'undefined' || !videoSrc) {
      resolve([]);
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (/^https?:\/\//i.test(videoSrc)) video.crossOrigin = 'anonymous';
    const frames: string[] = [];
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
    const finish = (list: string[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (list.length > 0) FILMSTRIP_CACHE.set(videoSrc, list);
      FILMSTRIP_PENDING.delete(videoSrc);
      resolve(list);
    };
    const timer = window.setTimeout(() => finish(frames), 8000);
    video.onerror = () => finish(frames);
    video.onloadeddata = async () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const vw = video.videoWidth || 160;
      const vh = video.videoHeight || 90;
      const tw = 120;
      const th = Math.max(40, Math.round((tw * vh) / vw));
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish([]);
        return;
      }
      const samples = dur > 0.2
        ? Array.from({ length: count }, (_, idx) => Math.min(dur - 0.05, Math.max(0.02, ((idx + 0.5) / count) * dur)))
        : [0];
      for (const sec of samples) {
        try {
          if (Math.abs(video.currentTime - sec) > 0.04) {
            await new Promise<void>((resSeek) => {
              const onSeek = () => { video.removeEventListener('seeked', onSeek); resSeek(); };
              video.addEventListener('seeked', onSeek, { once: true });
              try { video.currentTime = sec; } catch { video.removeEventListener('seeked', onSeek); resSeek(); }
              window.setTimeout(() => { video.removeEventListener('seeked', onSeek); resSeek(); }, 1200);
            });
          }
          ctx.drawImage(video, 0, 0, tw, th);
          frames.push(canvas.toDataURL('image/jpeg', 0.65));
        } catch {
          break;
        }
      }
      finish(frames);
    };
    video.src = videoSrc;
    video.load();
  });

  FILMSTRIP_PENDING.set(videoSrc, task);
  return task;
}

function FilmClipThumbStrip({ node }: { node?: CanvasNode }) {
  const staticThumb = useMemo(() => {
    if (!node) return '';
    const candidate = typeof node.data.posterUrl === 'string' && node.data.posterUrl.trim()
      ? node.data.posterUrl.trim()
      : typeof node.data.thumbnailUrl === 'string' && node.data.thumbnailUrl.trim()
        ? node.data.thumbnailUrl.trim()
        : typeof node.data.imageUrl === 'string' && node.data.imageUrl.trim()
          ? node.data.imageUrl.trim()
          : '';
    return candidate ? resolveImageDisplayUrl(candidate) : '';
  }, [node]);

  const videoUrl = useMemo(() => {
    if (!node) return '';
    const raw = typeof node.data.videoUrl === 'string' && node.data.videoUrl.trim()
      ? node.data.videoUrl.trim()
      : typeof node.data.sourceUrl === 'string' && node.data.sourceUrl.trim()
        ? node.data.sourceUrl.trim()
        : '';
    return raw ? resolveImageDisplayUrl(raw) : '';
  }, [node]);

  const [frames, setFrames] = useState<string[]>(() => (videoUrl ? FILMSTRIP_CACHE.get(videoUrl) ?? [] : []));

  useEffect(() => {
    if (!videoUrl) {
      setFrames([]);
      return;
    }
    const cached = FILMSTRIP_CACHE.get(videoUrl);
    if (cached) {
      setFrames(cached);
      return;
    }
    let cancelled = false;
    void extractClipFilmstrip(videoUrl, 5).then((extracted) => {
      if (!cancelled && extracted.length > 0) setFrames(extracted);
    });
    return () => { cancelled = true; };
  }, [videoUrl]);

  const displayFrames = frames.length > 0 ? frames : staticThumb ? [staticThumb, staticThumb, staticThumb] : [];
  if (displayFrames.length === 0) return null;

  return (
    <span
      aria-hidden
      data-testid="film-clip-filmstrip"
      className="pointer-events-none absolute inset-0 flex overflow-hidden opacity-85"
    >
      {displayFrames.map((src, i) => (
        <img
          key={`${i}-${src.slice(0, 24)}`}
          src={src}
          alt=""
          draggable={false}
          className="h-full min-w-0 flex-1 object-cover"
        />
      ))}
      <span className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/35" />
    </span>
  );
}

export function FilmPreviewInlineTimelineBar({ nodeId }: { nodeId: string }) {
  const nodes = useCanvasStore((state) => state.nodes);
  const edges = useCanvasStore((state) => state.edges);
  const node = nodes.find((item) => item.id === nodeId);
  const scrubTrackRef = useRef<HTMLDivElement>(null);
  const connectedNodes = useMemo(
    () => resolveFilmPreviewConnectedNodes(nodeId, nodes, edges),
    [edges, nodeId, nodes],
  );

  const customSegments = Array.isArray(node?.data.filmTimelineSegments)
    ? (node.data.filmTimelineSegments as FilmTimelineSegment[])
    : null;

  const segments: FilmTimelineSegment[] = useMemo(
    () => syncFilmPreviewSegments(connectedNodes, customSegments),
    [connectedNodes, customSegments],
  );

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const storedPlayhead = typeof node?.data.filmPlayheadSeconds === 'number' ? node.data.filmPlayheadSeconds : 0;
  const [localPlayhead, setLocalPlayhead] = useState(storedPlayhead);
  const playheadSeconds = typeof node?.data.filmPlayheadSeconds === 'number' ? node.data.filmPlayheadSeconds : localPlayhead;
  const commitPlayhead = (val: number, userScrubbed = false) => {
    const rounded = Math.round(val * 100) / 100;
    setLocalPlayhead(rounded);
    useCanvasStore.getState().updateNodeData(nodeId, {
      filmPlayheadSeconds: rounded,
      ...(userScrubbed ? { filmScrubNonce: Date.now() } : {}),
    });
  };
  const [zoom, setZoom] = useState(1);

  const rawSegmentsTotal = useMemo(
    () => segments.reduce((sum, seg) => sum + seg.durationSeconds, 0),
    [segments],
  );
  const totalDuration = useMemo(
    () => Math.max(12, rawSegmentsTotal),
    [rawSegmentsTotal],
  );

  const rulerTicks = useMemo(() => {
    const step = totalDuration <= 24 ? 2 : Math.max(2, Math.ceil(totalDuration / 11));
    const count = Math.floor(totalDuration / step) + 1;
    return Array.from({ length: Math.min(12, count) }, (_, index) => index * step);
  }, [totalDuration]);

  const activeSegmentId = selectedSegmentId ?? segments[0]?.id ?? null;

  const handleSplitSegment = () => {
    if (!activeSegmentId || segments.length === 0) return;
    const next: FilmTimelineSegment[] = [];
    let cursor = 0;
    for (const seg of segments) {
      const segStart = cursor;
      const segEnd = cursor + seg.durationSeconds;
      cursor = segEnd;
      if (seg.id !== activeSegmentId || seg.durationSeconds <= 1) {
        next.push(seg);
        continue;
      }
      const inBase = seg.inSeconds ?? 0;
      const splitOffset = playheadSeconds > segStart + 0.4 && playheadSeconds < segEnd - 0.4
        ? Math.round((playheadSeconds - segStart) * 10) / 10
        : Math.max(0.5, Math.round((seg.durationSeconds / 2) * 10) / 10);
      const restDur = Math.max(0.5, Math.round((seg.durationSeconds - splitOffset) * 100) / 100);
      next.push(
        {
          ...seg,
          id: `${seg.id}-a`,
          durationSeconds: splitOffset,
          inSeconds: inBase,
          outSeconds: inBase + splitOffset,
        },
        {
          ...seg,
          id: `${seg.id}-b`,
          title: `${seg.title} (2)`,
          durationSeconds: restDur,
          inSeconds: inBase + splitOffset,
          outSeconds: inBase + splitOffset + restDur,
        },
      );
    }
    useCanvasStore.getState().updateNodeData(nodeId, { filmTimelineSegments: next });
  };

  const handleDeleteSegment = () => {
    if (!activeSegmentId || segments.length === 0) return;
    const next = segments.filter((seg) => seg.id !== activeSegmentId);
    useCanvasStore.getState().updateNodeData(nodeId, { filmTimelineSegments: next, filmPlayheadSeconds: 0 });
    setSelectedSegmentId(next[0]?.id ?? null);
  };

  const scrubAtClientX = (clientX: number) => {
    const rect = scrubTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const maxPlayable = segments.length > 0 ? rawSegmentsTotal : totalDuration;
    commitPlayhead(Math.min(maxPlayable, ratio * totalDuration), true);
  };

  const handleScrubPointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if ((ev.target as HTMLElement).closest('[data-clip-btn]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    scrubAtClientX(ev.clientX);
    const onMove = (moveEv: PointerEvent) => scrubAtClientX(moveEv.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const playheadPercent = totalDuration > 0 ? Math.min(100, Math.max(0, (playheadSeconds / totalDuration) * 100)) : 0;

  return (
    <div
      className="node-composer flex w-[min(92vw,680px)] flex-col gap-2 rounded-2xl border border-white/12 bg-[#1c1d21] p-3 shadow-2xl"
      data-testid="film-preview-timeline-bar"
    >
      {/* Top NLE Control Strip */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="分割片段"
            title="分割片段"
            disabled={segments.length === 0}
            className="canvas-action canvas-action--icon disabled:opacity-40"
            onClick={handleSplitSegment}
          >
            <Columns2 className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="删除片段"
            title="删除片段"
            disabled={segments.length === 0}
            className="canvas-action canvas-action--icon disabled:opacity-40"
            onClick={handleDeleteSegment}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <input
            type="range"
            aria-label="时间线缩放"
            min={0.5}
            max={2}
            step={0.1}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
            className="h-1 w-20 cursor-pointer accent-white/80"
          />
          <button
            type="button"
            aria-label="展开多轨剪辑台"
            title="展开多轨剪辑台"
            className="canvas-action canvas-action--icon"
            onClick={() => canvasEventBus.publish('canvas/open-clip-editor', { nodeId })}
          >
            <Maximize2 className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Unified Pointer-Draggable NLE Ruler + Track Area (NO native range circle!) */}
      <div className="flex items-stretch gap-2 select-none">
        {segments.length > 0 ? (
          <div className="flex shrink-0 flex-col justify-end pb-2.5 text-[#7c7c84]">
            <Volume2 className="size-3.5" />
          </div>
        ) : null}

        <div
          ref={scrubTrackRef}
          role="slider"
          aria-label="成片时间线游标"
          aria-valuemin={0}
          aria-valuemax={totalDuration}
          aria-valuenow={playheadSeconds}
          tabIndex={0}
          onPointerDown={handleScrubPointerDown}
          className="nodrag nopan relative flex min-w-0 flex-1 cursor-ew-resize flex-col gap-1.5 pt-0.5"
        >
          {/* Time Ruler */}
          <div className="flex items-center justify-between px-0.5 font-mono text-[10px] tabular-nums text-[#7c7c84]">
            {rulerTicks.map((tick) => (
              <span key={tick}>{formatTimelineTick(tick)}</span>
            ))}
          </div>

          <div
            className="pointer-events-none absolute bottom-0 top-0 z-20 -translate-x-1/2"
            style={{ left: `${playheadPercent}%` }}
            aria-hidden
          >
            <div className="mx-auto h-2.5 w-2 rounded-t-[2px] rounded-b-[4px] bg-white shadow" />
            <div className="mx-auto h-[calc(100%-10px)] w-[1.5px] bg-white shadow-[0_0_4px_rgba(0,0,0,0.8)]" />
          </div>

          {/* Track Lane */}
          <div className="relative min-h-[44px] overflow-x-auto rounded-lg border border-white/[0.08] bg-[#141519] p-1">
            {segments.length === 0 ? (
              <div className="flex h-9 items-center justify-center text-xs text-[#7c7c84]">
                用连线或添加到成片加入素材
              </div>
            ) : (
              <div
                className="flex h-9 items-stretch gap-1"
                data-testid="film-preview-timeline-clips"
                style={{ width: `${Math.round(((rawSegmentsTotal / totalDuration) * 100) * zoom)}%`, minWidth: '100%' }}
              >
                {segments.map((seg, idx) => {
                  const active = seg.id === activeSegmentId;
                  const segStartSec = segments.slice(0, idx).reduce((s, c) => s + c.durationSeconds, 0);
                  const segNode = nodes.find((n) => n.id === seg.nodeId);
                  return (
                    <button
                      key={seg.id}
                      type="button"
                      data-clip-btn=""
                      title={seg.title}
                      style={{ flexGrow: seg.durationSeconds, flexBasis: 0 }}
                      className={`relative flex min-w-[76px] items-end justify-between gap-1.5 overflow-hidden rounded-[6px] px-2 py-1 text-left text-[11px] transition-colors ${
                        active
                          ? 'border border-white/85 bg-[#22364d] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.2)]'
                          : 'border border-white/15 bg-[#1b2838] text-white/90 hover:border-white/35'
                      }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSegmentId(seg.id);
                        commitPlayhead(segStartSec, true);
                      }}
                    >
                      <FilmClipThumbStrip node={segNode} />
                      <span className="relative z-10 min-w-0 flex-1 truncate text-[10px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                        {seg.title}
                      </span>
                      <span className="relative z-10 shrink-0 font-mono text-[10px] tabular-nums text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                        {formatTimelineTick(seg.durationSeconds)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function InlineMediaPostEditBars({ node }: { node: CanvasNode }) {
  const nodes = useCanvasStore((state) => state.nodes);
  const edges = useCanvasStore((state) => state.edges);
  const flags = useMemo(() => ({
    grid: node.data.isGridCropMode === true,
    subtitles: node.data.subtitleRemovalMode === 'smart' || node.data.subtitleRemovalMode === 'selection',
    videoTrim: node.data.isVideoFrameTrimMode === true,
    videoDubbing: node.data.audioOptimizeComposerMode === true,
    audioTrim: node.data.isAudioTrimMode === true,
    audioSpeed: node.data.audioSpeedEditMode === true,
    filmPreview: node.data.filmPreview === true || (isGroupNode(node) && String(node.data.containerKind) === 'film-preview'),
    filmCompare: node.data.filmCompareModalOpen === true,
  }), [node]);

  if (
    !flags.grid
    && !flags.subtitles
    && !flags.videoTrim
    && !flags.videoDubbing
    && !flags.audioTrim
    && !flags.audioSpeed
    && !flags.filmPreview
    && !flags.filmCompare
  ) {
    return null;
  }

  const connectedForCompare = flags.filmCompare ? resolveFilmPreviewConnectedNodes(node.id, nodes, edges) : [];

  return (
    <div className="pointer-events-auto flex w-full flex-col items-center gap-1.5">
      {flags.filmPreview ? <FilmPreviewInlineTimelineBar nodeId={node.id} /> : null}
      {flags.grid ? <GridCropInlineBar nodeId={node.id} /> : null}
      {flags.subtitles ? <SubtitleRemovalModeBar nodeId={node.id} /> : null}
      {flags.videoTrim ? <VideoFrameTrimBar nodeId={node.id} /> : null}
      {flags.videoDubbing ? <VideoAudioOptimizationPanel nodeId={node.id} /> : null}
      {flags.audioTrim ? <AudioWaveformTrimBar nodeId={node.id} /> : null}
      {flags.audioSpeed ? <AudioSpeedBar nodeId={node.id} /> : null}
      {flags.filmCompare ? (
        <UiModal
          isOpen
          title="成片预览 · 前后应用对比"
          onClose={() => useCanvasStore.getState().updateNodeData(node.id, { filmCompareModalOpen: false })}
          widthClassName="w-[min(92vw,760px)]"
        >
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border border-border/60 p-3">
              <div className="mb-2 font-semibold">原始连接镜头 ({connectedForCompare.length})</div>
              <ul className="space-y-1 text-text-muted">
                {connectedForCompare.map((item, idx) => (
                  <li key={item.id}>{`${idx + 1}. ${resolveNodeDisplayName(item.type, item.data)}`}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-lg border border-border/60 p-3">
              <div className="mb-2 font-semibold">当前剪辑时间线顺序</div>
              <ul className="space-y-1 text-text-muted">
                {(Array.isArray(node.data.filmTimelineSegments) ? (node.data.filmTimelineSegments as FilmTimelineSegment[]) : []).map((seg, idx) => (
                  <li key={seg.id}>{`${idx + 1}. ${seg.title} (${seg.durationSeconds}s)`}</li>
                ))}
              </ul>
            </div>
          </div>
        </UiModal>
      ) : null}
    </div>
  );
}
