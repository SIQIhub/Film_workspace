import { cellValue } from './canvas-batch-storyboard';
import { STORYBOARD_EDITABLE_FIELDS, storyboardColumnLabel } from './source-storyboard-import';
import type { CanvasBatchTableData } from './types';

/** Repair legacy tables whose text column list was capped at the image-column limit. */
export function restoreStoryboardTableFields(table: CanvasBatchTableData): CanvasBatchTableData {
  if (table.contentKind !== 'storyboard') return table;
  const columns = table.textColumns || [], ids = new Set(columns.map(column => column.id));
  const missing = STORYBOARD_EDITABLE_FIELDS.filter(field => !ids.has(`storyboard-${field}`));
  const snapshots = new Map((table.storyboardRows || []).flatMap(value => value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' ? [[value.id, value as Record<string, unknown>] as const] : []));
  const rows = table.rows.map(row => {
    const cells = { ...row.cells }, snapshot = snapshots.get(row.id);
    let changed = false;
    for (const field of STORYBOARD_EDITABLE_FIELDS) {
      const key = `storyboard-${field}`;
      if (cells[key] !== undefined) continue; // Explicit clearing must never resurrect the old snapshot.
      const importedValue = cellValue({ ...table, storyboardRows: undefined }, row, field);
      const value = snapshot?.[field];
      cells[key] = importedValue ?? (Array.isArray(value) && (field === 'mustHave' || field === 'optionalDetails') ? value.map(String).join('、')
        : value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
      changed = true;
    }
    return changed ? { ...row, cells } : row;
  });
  if (!missing.length && rows.every((row, index) => row === table.rows[index])) return table;
  return { ...table, rows, textColumns: [...columns, ...missing.map(field => ({ id: `storyboard-${field}`, label: storyboardColumnLabel(field), type: 'text' as const }))] };
}
