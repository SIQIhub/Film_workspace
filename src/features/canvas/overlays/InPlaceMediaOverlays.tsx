import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, ChevronDown, Info, RotateCcw, X } from 'lucide-react';

import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasNodeData } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

/**
 * In-Place Draggable Split-Line Grid Crop Editor (补遗二 .editor-KD5ENS):
 * Overlays draggable horizontal & vertical split lines directly over an Image node card,
 * with `R-C` badges, per-cell selection toggle, and `[↺ 重置均分]` when lines are dragged.
 */
export function InPlaceGridCropOverlay({ nodeId, imageUrl }: { nodeId: string; imageUrl: string | null }) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId));
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);

  const rows = Math.max(1, Math.min(5, typeof node?.data.gridCropRows === 'number' ? node.data.gridCropRows : 3));
  const cols = Math.max(1, Math.min(5, typeof node?.data.gridCropCols === 'number' ? node.data.gridCropCols : 3));
  const totalCells = rows * cols;

  const containerRef = useRef<HTMLDivElement>(null);

  const uniformColSplits = useMemo(() => Array.from({ length: Math.max(0, cols - 1) }, (_, i) => (i + 1) / cols), [cols]);
  const uniformRowSplits = useMemo(() => Array.from({ length: Math.max(0, rows - 1) }, (_, i) => (i + 1) / rows), [rows]);

  const colSplits = useMemo(() => {
    const raw = node?.data.gridCropColSplits;
    if (Array.isArray(raw) && raw.length === cols - 1) return raw as number[];
    return uniformColSplits;
  }, [cols, node?.data.gridCropColSplits, uniformColSplits]);

  const rowSplits = useMemo(() => {
    const raw = node?.data.gridCropRowSplits;
    if (Array.isArray(raw) && raw.length === rows - 1) return raw as number[];
    return uniformRowSplits;
  }, [node?.data.gridCropRowSplits, rows, uniformRowSplits]);

  const cellMask = useMemo(() => {
    const raw = node?.data.gridCropCustomMask;
    if (Array.isArray(raw) && raw.length === totalCells) return raw.map(Boolean);
    return Array.from({ length: totalCells }, () => true);
  }, [node?.data.gridCropCustomMask, totalCells]);

  const isAdjusted = useMemo(() => (
    colSplits.some((v, i) => Math.abs(v - uniformColSplits[i]) > 0.005)
    || rowSplits.some((v, i) => Math.abs(v - uniformRowSplits[i]) > 0.005)
  ), [colSplits, rowSplits, uniformColSplits, uniformRowSplits]);

  const startSplitDrag = (axis: 'col' | 'row', index: number, ev: ReactPointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    const onMove = (moveEv: PointerEvent) => {
      if (axis === 'col') {
        const minBound = index === 0 ? 0.06 : colSplits[index - 1] + 0.06;
        const maxBound = index === colSplits.length - 1 ? 0.94 : colSplits[index + 1] - 0.06;
        const ratio = Math.max(minBound, Math.min(maxBound, (moveEv.clientX - box.left) / box.width));
        const next = colSplits.map((v, i) => (i === index ? ratio : v));
        updateNodeData(nodeId, { gridCropColSplits: next });
      } else {
        const minBound = index === 0 ? 0.06 : rowSplits[index - 1] + 0.06;
        const maxBound = index === rowSplits.length - 1 ? 0.94 : rowSplits[index + 1] - 0.06;
        const ratio = Math.max(minBound, Math.min(maxBound, (moveEv.clientY - box.top) / box.height));
        const next = rowSplits.map((v, i) => (i === index ? ratio : v));
        updateNodeData(nodeId, { gridCropRowSplits: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const colEdges = [0, ...colSplits, 1];
  const rowEdges = [0, ...rowSplits, 1];

  if (!node?.data.isGridCropMode) return null;

  return (
    <div
      ref={containerRef}
      data-testid="in-place-grid-crop-overlay"
      className="nodrag nopan pointer-events-auto absolute inset-0 z-30 select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {isAdjusted ? (
        <button
          type="button"
          className="absolute left-1/2 top-2.5 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/20 bg-[#262626]/90 px-3 py-1 text-[11px] font-medium text-white shadow-lg backdrop-blur-md hover:bg-[#333]"
          onClick={(e) => {
            e.stopPropagation();
            updateNodeData(nodeId, { gridCropColSplits: uniformColSplits, gridCropRowSplits: uniformRowSplits });
          }}
        >
          <RotateCcw className="size-3 text-[#00c1cd]" />
          <span>重置均分</span>
        </button>
      ) : null}

      {/* Cells with R-C badge & selection toggle */}
      {Array.from({ length: rows }, (_, r) => (
        Array.from({ length: cols }, (_, c) => {
          const idx = r * cols + c;
          const checked = cellMask[idx] ?? true;
          const left = colEdges[c] * 100;
          const top = rowEdges[r] * 100;
          const width = (colEdges[c + 1] - colEdges[c]) * 100;
          const height = (rowEdges[r + 1] - rowEdges[r]) * 100;
          return (
            <button
              key={`${r}-${c}`}
              type="button"
              style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}
              className={`absolute flex items-start justify-between p-1.5 text-left transition-colors ${
                checked ? 'bg-[#00c1cd]/10 hover:bg-[#00c1cd]/18' : 'bg-black/55 hover:bg-black/40'
              }`}
              onClick={(e) => {
                e.stopPropagation();
                const next = Array.from({ length: totalCells }, (_, i) => (i === idx ? !checked : (cellMask[i] ?? true)));
                updateNodeData(nodeId, { gridCropCustomMask: next });
              }}
            >
              <span className="rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white">
                {`${r + 1}-${c + 1}`}
              </span>
              <span className={`grid size-4 place-items-center rounded border text-[10px] ${checked ? 'border-[#00c1cd] bg-[#00c1cd] text-black' : 'border-white/50 bg-black/40 text-transparent'}`}>
                <Check className="size-3 stroke-[3]" />
              </span>
            </button>
          );
        })
      ))}

      {/* Draggable Vertical Split Lines */}
      {colSplits.map((pos, idx) => (
        <div
          key={`col-${idx}`}
          style={{ left: `${pos * 100}%` }}
          onPointerDown={(e) => startSplitDrag('col', idx, e)}
          className="absolute inset-y-0 z-30 w-2 -translate-x-1/2 cursor-ew-resize"
        >
          <div className="mx-auto h-full w-[1.5px] bg-[#00c1cd] shadow-[0_0_4px_#00c1cd]" />
        </div>
      ))}

      {/* Draggable Horizontal Split Lines */}
      {rowSplits.map((pos, idx) => (
        <div
          key={`row-${idx}`}
          style={{ top: `${pos * 100}%` }}
          onPointerDown={(e) => startSplitDrag('row', idx, e)}
          className="absolute inset-x-0 z-30 h-2 -translate-y-1/2 cursor-ns-resize"
        >
          <div className="my-auto h-[1.5px] w-full bg-[#00c1cd] shadow-[0_0_4px_#00c1cd]" />
        </div>
      ))}
      {!imageUrl ? null : null}
    </div>
  );
}

export async function executeCustomGridCropSlice(
  nodeId: string,
  upscaleFactor: 1 | 2 | 4 = 1,
): Promise<string[]> {
  const st = useCanvasStore.getState();
  const node = st.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('图片节点不存在');
  const imgUrl = typeof node.data.imageUrl === 'string' && node.data.imageUrl
    ? node.data.imageUrl
    : typeof node.data.previewImageUrl === 'string' && node.data.previewImageUrl
      ? node.data.previewImageUrl
      : '';
  if (!imgUrl) throw new Error('当前节点暂无可裁切图片');

  const rows = Math.max(1, Math.min(5, typeof node.data.gridCropRows === 'number' ? node.data.gridCropRows : 3));
  const cols = Math.max(1, Math.min(5, typeof node.data.gridCropCols === 'number' ? node.data.gridCropCols : 3));
  const colSplits = Array.isArray(node.data.gridCropColSplits) && node.data.gridCropColSplits.length === cols - 1
    ? (node.data.gridCropColSplits as number[])
    : Array.from({ length: Math.max(0, cols - 1) }, (_, i) => (i + 1) / cols);
  const rowSplits = Array.isArray(node.data.gridCropRowSplits) && node.data.gridCropRowSplits.length === rows - 1
    ? (node.data.gridCropRowSplits as number[])
    : Array.from({ length: Math.max(0, rows - 1) }, (_, i) => (i + 1) / rows);
  const mask = Array.isArray(node.data.gridCropCustomMask) && node.data.gridCropCustomMask.length === rows * cols
    ? (node.data.gridCropCustomMask as boolean[])
    : Array.from({ length: rows * cols }, () => true);

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('读取原图失败'));
    el.src = imgUrl;
  });

  const cEdges = [0, ...colSplits, 1];
  const rEdges = [0, ...rowSplits, 1];
  const created: CanvasNode[] = [];
  let slotIdx = 0;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!mask[idx]) continue;
      const sx = Math.round(cEdges[c] * img.naturalWidth);
      const sy = Math.round(rEdges[r] * img.naturalHeight);
      const sw = Math.max(1, Math.round((cEdges[c + 1] - cEdges[c]) * img.naturalWidth));
      const sh = Math.max(1, Math.round((rEdges[r + 1] - rEdges[r]) * img.naturalHeight));

      const canvas = document.createElement('canvas');
      canvas.width = Math.min(4096, sw * upscaleFactor);
      canvas.height = Math.min(4096, sh * upscaleFactor);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
      let outUrl = '';
      if (blob) {
        try { outUrl = await persistAssetBlob(blob); } catch { /* fallback */ }
      }
      if (!outUrl) outUrl = canvas.toDataURL('image/png');

      created.push(canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, {
        x: (node.position?.x ?? 0) + 460 + (slotIdx % cols) * 260,
        y: (node.position?.y ?? 0) + Math.floor(slotIdx / cols) * 220,
      }, {
        displayName: `宫格 ${r + 1}-${c + 1}${upscaleFactor > 1 ? ` (${upscaleFactor === 2 ? '2K' : '4K'})` : ''}`,
        imageUrl: outUrl,
        previewImageUrl: outUrl,
        aspectRatio: `${sw}:${sh}`,
        gridCropResult: true,
      } as Partial<CanvasNodeData>));
      slotIdx += 1;
    }
  }

  if (created.length === 0) throw new Error('请至少勾选 1 个宫格再确认裁切');

  const latest = useCanvasStore.getState();
  latest.commitGraphTransaction({
    expectedRevision: latest.revision,
    nodes: [
      ...latest.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, isGridCropMode: false } } : n.selected ? { ...n, selected: false } : n)),
      ...created,
    ],
    edges: [
      ...latest.edges,
      ...created.map((target) => ({
        id: `e-grid-${nodeId}-${target.id}`,
        source: nodeId,
        target: target.id,
        sourceHandle: 'source',
        targetHandle: 'target',
        type: 'disconnectableEdge',
        data: { provenance: 'process' as const, operation: 'image.grid' as const },
      })),
    ],
    selectedNodeId: created[0].id,
  });
  const saved = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(saved.nodes, saved.edges, saved.currentViewport, saved.history);
  return created.map((n) => n.id);
}

export interface SubtitleMaskBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * In-Place Crosshair Multi-Box Subtitle Eraser Overlay (补遗三 .selectionFrame-fgHldH):
 * Allows dragging multiple `#00c1cd` dashed rectangles directly over a Video card,
 * each with a `16×16px` white delete button and corner handles.
 */
export function InPlaceSubtitleMaskOverlay({ nodeId }: { nodeId: string }) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId));
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const containerRef = useRef<HTMLDivElement>(null);
  const [drawing, setDrawing] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);

  const boxes: SubtitleMaskBox[] = useMemo(() => {
    const raw = node?.data.subtitleMaskBoxes;
    if (Array.isArray(raw) && raw.length > 0) return raw as SubtitleMaskBox[];
    return [{ id: 'default-sub-box', x: 10, y: 76, w: 80, h: 14 }];
  }, [node?.data.subtitleMaskBoxes]);

  useEffect(() => {
    if (node?.data.subtitleRemovalMode === 'selection' && !Array.isArray(node.data.subtitleMaskBoxes)) {
      updateNodeData(nodeId, { subtitleMaskBoxes: [{ id: 'default-sub-box', x: 10, y: 76, w: 80, h: 14 }] });
    }
  }, [node?.data.subtitleMaskBoxes, node?.data.subtitleRemovalMode, nodeId, updateNodeData]);

  if (node?.data.subtitleRemovalMode !== 'selection') return null;

  const beginDraw = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if ((ev.target as HTMLElement).closest('[data-mask-box-control]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = ((ev.clientX - rect.left) / rect.width) * 100;
    const sy = ((ev.clientY - rect.top) / rect.height) * 100;
    setDrawing({ startX: sx, startY: sy, curX: sx, curY: sy });

    const onMove = (moveEv: PointerEvent) => {
      const cx = Math.max(0, Math.min(100, ((moveEv.clientX - rect.left) / rect.width) * 100));
      const cy = Math.max(0, Math.min(100, ((moveEv.clientY - rect.top) / rect.height) * 100));
      setDrawing({ startX: sx, startY: sy, curX: cx, curY: cy });
    };
    const onUp = (upEv: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const ex = Math.max(0, Math.min(100, ((upEv.clientX - rect.left) / rect.width) * 100));
      const ey = Math.max(0, Math.min(100, ((upEv.clientY - rect.top) / rect.height) * 100));
      setDrawing(null);
      const w = Math.abs(ex - sx);
      const h = Math.abs(ey - sy);
      if (w >= 4 && h >= 3) {
        const nextBox: SubtitleMaskBox = {
          id: `sub-${Date.now().toString(36)}`,
          x: Math.min(sx, ex),
          y: Math.min(sy, ey),
          w,
          h,
        };
        updateNodeData(nodeId, { subtitleMaskBoxes: [...boxes, nextBox] });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  return (
    <div
      ref={containerRef}
      data-testid="in-place-subtitle-mask-overlay"
      onPointerDown={beginDraw}
      className="nodrag nopan pointer-events-auto absolute inset-0 z-30 cursor-crosshair select-none bg-black/15"
    >
      {boxes.map((box) => (
        <div
          key={box.id}
          data-mask-box-control=""
          style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.w}%`, height: `${box.h}%` }}
          className="absolute border-2 border-dashed border-[#00c1cd] bg-[#00c1cd]/15"
        >
          {/* 3 Corner 8×8 Resize Dots */}
          <span className="absolute -bottom-1 -left-1 size-2 rounded-full bg-white shadow" />
          <span className="absolute -bottom-1 -right-1 size-2 rounded-full bg-white shadow" />
          <span className="absolute -left-1 -top-1 size-2 rounded-full bg-white shadow" />
          {/* Top-Right 16×16 White Delete Button */}
          <button
            type="button"
            aria-label="删除擦除选框"
            className="absolute -right-2 -top-2 grid size-4 place-items-center rounded-full bg-white text-black shadow hover:scale-110"
            onClick={(e) => {
              e.stopPropagation();
              updateNodeData(nodeId, { subtitleMaskBoxes: boxes.filter((b) => b.id !== box.id) });
            }}
          >
            <X className="size-2.5 stroke-[3]" />
          </button>
        </div>
      ))}

      {drawing ? (
        <div
          style={{
            left: `${Math.min(drawing.startX, drawing.curX)}%`,
            top: `${Math.min(drawing.startY, drawing.curY)}%`,
            width: `${Math.abs(drawing.curX - drawing.startX)}%`,
            height: `${Math.abs(drawing.curY - drawing.startY)}%`,
          }}
          className="pointer-events-none absolute border-2 border-dashed border-[#00c1cd] bg-[#00c1cd]/20"
        />
      ) : null}
    </div>
  );
}

/**
 * Sample Draft Video Badge (`样片 ⓘ` with 254px 7-day validity hover card) + Top-Right `[生成正片 ▾]` CTA (补遗三).
 */
export function DraftVideoSurfaceWidgets({
  nodeId,
  createdAtMs,
  selectedResolution,
}: {
  nodeId: string;
  createdAtMs: number | null;
  selectedResolution?: '1080p' | '4K' | null;
}) {
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const [menuOpen, setMenuOpen] = useState(false);

  const createdDate = useMemo(() => new Date(createdAtMs ?? Date.now()), [createdAtMs]);
  const expireDate = useMemo(() => new Date(createdDate.getTime() + 7 * 24 * 3600 * 1000), [createdDate]);
  const fmt = (d: Date) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  return (
    <>
      {/* Bottom-left Sample Badge + 254px Frosted Hover Card */}
      <div className="nodrag group/draft absolute bottom-2.5 left-2.5 z-20">
        <span className="inline-flex items-center gap-1 rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
          <span>样片</span>
          <Info className="size-3 opacity-80" />
        </span>
        <div className="pointer-events-none absolute bottom-7 left-0 z-40 hidden w-[254px] rounded-xl border border-white/15 bg-[#242529]/95 p-3 text-[11px] leading-5 text-white shadow-2xl backdrop-blur-xl group-hover/draft:block">
          <div>{`样片创建时间：${fmt(createdDate)}`}</div>
          <div>{`正片生成截止时间：${fmt(expireDate)}`}</div>
          <div className="mt-1 text-[#949494]">正片生成7天内有效，逾期需重新生成样片</div>
        </div>
      </div>

      {/* Top-right White `[生成正片 ▾]` 24px CTA + 166px Dropdown */}
      <div className="nodrag absolute right-2.5 top-2.5 z-20">
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); setMenuOpen((o) => !o); }}
          className="inline-flex h-[24px] items-center gap-1 rounded-md bg-[#e0e0e0] px-2 text-[11px] font-semibold text-black shadow hover:bg-white"
        >
          <span>{selectedResolution ? `生成正片 (${selectedResolution})` : '生成正片'}</span>
          <ChevronDown className="size-3" />
        </button>
        {menuOpen ? (
          <div
            role="menu"
            aria-label="选择正片分辨率"
            className="absolute right-0 top-7 z-40 w-[166px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-xs text-white shadow-2xl"
          >
            {(['1080p', '4K'] as const).map((res) => (
              <button
                key={res}
                type="button"
                role="menuitem"
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
                onClick={(e) => {
                  e.stopPropagation();
                  updateNodeData(nodeId, { generateFinalResolution: res });
                  setMenuOpen(false);
                }}
              >
                <span>{`高清正片 ${res}`}</span>
                <span className="text-[10px] text-[#00c1cd]">{res === '4K' ? '40 积分' : '20 积分'}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}
