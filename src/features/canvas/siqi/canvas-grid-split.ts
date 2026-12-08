import type { ImageSplitParams } from "./canvas-image-data";

export const CANVAS_GRID_SPLIT_MAX = 5;
export const CANVAS_GRID_SPLIT_GAP = 48;

export const CANVAS_GRID_SPLIT_PRESETS: Array<{ rows: number; columns: number; label: string }> = [
    { rows: 2, columns: 2, label: "4宫格 (2×2)" },
    { rows: 3, columns: 3, label: "9宫格 (3×3)" },
    { rows: 4, columns: 4, label: "16宫格 (4×4)" },
    { rows: 5, columns: 5, label: "25宫格 (5×5)" },
];

export type GridSplitCellSize = {
    row: number;
    column: number;
    width: number;
    height: number;
};

export function clampGridSplitSize(value: number) {
    if (!Number.isFinite(value)) return 2;
    return Math.max(1, Math.min(CANVAS_GRID_SPLIT_MAX, Math.round(value)));
}

export function isValidGridSplit(params: ImageSplitParams) {
    const rows = clampGridSplitSize(params.rows);
    const columns = clampGridSplitSize(params.columns);
    return rows * columns >= 2;
}

