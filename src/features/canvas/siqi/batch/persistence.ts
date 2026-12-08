import type { BatchInputSnapshot, BatchTableNodeData, CanvasBatchReferenceColumn, CanvasBatchRow, CanvasGenerationBatch, CanvasGenerationBatchItem } from './types';
import { defaultBatchReferenceColumns, MAX_BATCH_REFERENCE_COLUMNS } from './canvas-batch-table';
import { isBatchVideoOperation, isFormerBatchOperation } from './mediaKitBatch';
import { restoreStoryboardTableFields } from './storyboard-table-fields';

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const strings = (value: unknown) => Array.isArray(value) ? value.map(item => text(item)) : [];
const integer = (value: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
function extras(value: unknown) {
  const ids = record(value);
  return value === undefined ? undefined : Object.fromEntries(['image', 'audio'].flatMap(kind => typeof ids[kind] === 'string' && ids[kind] ? [[kind, ids[kind]]] : []));
}
function uniqueId(value: unknown, fallback: string, used: Set<string>) {
  const base = text(value).trim() || fallback;
  let id = base;
  for (let index = 2; used.has(id); index++) id = `${base}-${index}`;
  used.add(id);
  return id;
}
function columns(value: unknown, fallback: CanvasBatchReferenceColumn[], kind: 'image' | 'text') {
  const used = new Set<string>();
  const entries = Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
  return (entries.length ? entries : fallback).slice(0, kind === 'image' ? MAX_BATCH_REFERENCE_COLUMNS : 64).map((entry, index) => {
    const column = record(entry);
    return { ...column, id: uniqueId(column.id, `${kind}-${index + 1}`, used), label: text(column.label, `${kind === 'image' ? '参考图' : '文字'} ${index + 1}`), ...(column.type === undefined ? {} : { type: kind }) };
  });
}
function snapshot(value: unknown): BatchInputSnapshot | undefined {
  const input = record(value), data = record(input.data);
  if (!Object.keys(data).length || !Array.isArray(input.references) || typeof input.signature !== 'string') return undefined;
  if (input.request && (typeof record(input.request).model !== 'string' || typeof record(input.request).prompt !== 'string')) return undefined;
  return { ...input, data, references: input.references.filter(item => item && typeof item === 'object' && !Array.isArray(item)), signature: input.signature } as BatchInputSnapshot;
}

/** Normalize only the new batch payload; preserve unrelated node fields and valid saved receipts. */
export function normalizeBatchTableData(value: unknown, nodeId: string): Pick<BatchTableNodeData, 'batchTable' | 'generationBatches'> {
  const data = record(value), raw = record(data.batchTable);
  const rawRows = Array.isArray(raw.rows) ? raw.rows.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
  const defaultColumns = defaultBatchReferenceColumns();
  const inferredColumnCount = Math.min(MAX_BATCH_REFERENCE_COLUMNS, Math.max(defaultColumns.length,
    ...rawRows.map(row => Array.isArray(record(row).inputNodeIds) ? (record(row).inputNodeIds as unknown[]).length : 0)));
  while (defaultColumns.length < inferredColumnCount) defaultColumns.push({ id: `reference-${defaultColumns.length + 1}`, label: `参考图 ${defaultColumns.length + 1}` });
  const referenceColumns = columns(raw.referenceColumns, defaultColumns, 'image');
  const textColumns = columns(raw.textColumns, [], 'text');
  const rowIds = new Set<string>();
  const rows: CanvasBatchRow[] = rawRows.map((entry, index) => {
    const row = record(entry);
    return { ...row, mediaKitVideoNodeId: text(row.mediaKitVideoNodeId) || undefined, mediaKitExtras: extras(row.mediaKitExtras), id: uniqueId(row.id, `row-${index + 1}`, rowIds), enabled: row.enabled !== false,
      inputNodeIds: strings(row.inputNodeIds), textNodeIds: row.textNodeIds === undefined ? undefined : strings(row.textNodeIds).filter(Boolean),
      referenceOverrides: row.referenceOverrides === undefined ? undefined : strings(row.referenceOverrides).filter(Boolean), prompt: text(row.prompt),
      outputNodeId: text(row.outputNodeId) || undefined, generatedInputSignature: text(row.generatedInputSignature) || undefined,
      cells: row.cells === undefined ? undefined : Object.fromEntries(Object.entries(record(row.cells)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
  });
  const batchIds = new Set<string>();
  const generationBatches: CanvasGenerationBatch[] = (Array.isArray(data.generationBatches) ? data.generationBatches : []).flatMap((entry, batchIndex) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const batch = record(entry), itemIds = new Set<string>();
    const items: CanvasGenerationBatchItem[] = (Array.isArray(batch.items) ? batch.items : []).flatMap((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
      const item = record(entry);
      const status = ['waiting', 'submitting', 'queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(text(item.status)) ? item.status as CanvasGenerationBatchItem['status'] : 'failed';
      return [{ ...item, id: uniqueId(item.id, `item-${index + 1}`, itemIds), rowId: text(item.rowId), nodeId: text(item.nodeId), taskId: text(item.taskId) || undefined,
        status, retryCount: integer(item.retryCount, 0), inputSnapshot: snapshot(item.inputSnapshot), errorDetails: text(item.errorDetails) || undefined,
        costUncertain: status !== item.status ? true : item.costUncertain === undefined ? undefined : Boolean(item.costUncertain) }];
    });
    return [{ ...batch, id: uniqueId(batch.id, `batch-${batchIndex + 1}`, batchIds), projectId: text(batch.projectId), sourceNodeId: text(batch.sourceNodeId, nodeId), mode: batch.mode === 'batch_video' ? 'batch_video' as const : 'batch_image' as const,
      status: ['queued', 'running', 'partial_failed', 'completed', 'cancelled'].includes(text(batch.status)) ? batch.status as CanvasGenerationBatch['status'] : 'partial_failed',
      items, concurrency: integer(batch.concurrency, 1, 1, 10), createdAt: text(batch.createdAt), updatedAt: text(batch.updatedAt) }];
  });
  const operation = raw.operation;
  return { batchTable: restoreStoryboardTableFields({ ...raw, mediaKitCommon: extras(raw.mediaKitCommon), contentKind: raw.contentKind === 'storyboard' ? 'storyboard' : raw.contentKind === 'content' ? 'content' : undefined, operation: isBatchVideoOperation(operation) || isFormerBatchOperation(operation) || operation === 'creative' ? operation : 'try_on', concurrency: integer(raw.concurrency, 5, 1, 10),
    globalPrompt: text(raw.globalPrompt) || undefined, referenceColumns, textColumns: raw.textColumns === undefined ? undefined : textColumns, rows,
    storyboardRows: Array.isArray(raw.storyboardRows) ? raw.storyboardRows : undefined,
    storyboardSourceNodeIds: raw.storyboardSourceNodeIds === undefined ? undefined : strings(raw.storyboardSourceNodeIds).filter(Boolean),
    referenceColumnInputs: raw.referenceColumnInputs === undefined ? undefined : Object.fromEntries(Object.entries(record(raw.referenceColumnInputs)).map(([id, value]) => [id, strings(value).filter(Boolean)])) }),
    generationBatches: data.generationBatches === undefined ? undefined : generationBatches };
}
