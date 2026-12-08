import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { resolveAiTextResult } from '../../application/aiText/helpers';
import { parsePromptImportFile } from '../../application/promptImport';
import { canvasNodeFactory } from '../../application/canvasServices';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import { parseStoryboardJson, storyboardCells, storyboardColumnLabel, STORYBOARD_EDITABLE_FIELDS } from './source-storyboard-import';
import { storyboardRowsFromBatchTable } from './canvas-batch-storyboard';
import { createStoryboardRow, type StoryboardRow } from './storyboard-model';
import { restoreStoryboardTableFields } from './storyboard-table-fields';
import type { CanvasBatchTableData, CanvasBatchRow } from './types';
import type { StoryboardTableRowInput } from '../../domain/canvasCommands';

export type StoryboardImport = { title?: string; rows: StoryboardRow[]; sourceNodeIds?: string[] };
const MAX_ROWS = 500;
const MAX_BYTES = 10 * 1024 * 1024;

function checkedImport(result: StoryboardImport | null): StoryboardImport {
  if (!result?.rows.length || !result.rows.some(row => row.plotDescription || row.imageGenerationPrompt || row.videoMotionPrompt)) {
    throw new Error('未找到分镜数据，请提供画面描述或视频提示词');
  }
  if (result.rows.length > MAX_ROWS) throw new Error(`分镜最多支持 ${MAX_ROWS} 行`);
  const ids = new Set<string>();
  for (const row of result.rows) {
    if (ids.has(row.id)) throw new Error('分镜行 ID 重复');
    ids.add(row.id);
  }
  return result;
}

/** Host JSON normalization, then SIQI's actual video-analysis row parser. */
export function parseStoryboardImport(text: string): StoryboardImport {
  if (new Blob([text]).size > MAX_BYTES) throw new Error('分镜文件不能超过 10 MB');
  const resolved = resolveAiTextResult(text);
  const value = resolved.kind === 'json' ? resolved.parsedJson : undefined;
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (record?.sourceNodeIds !== undefined && (!Array.isArray(record.sourceNodeIds) || record.sourceNodeIds.some(id => typeof id !== 'string' || !id.trim()))) throw new Error('原片节点 ID 列表无效');
  const sourceNodeIds = record?.sourceNodeIds as string[] | undefined;
  const rawRows = Array.isArray(value) ? value : record?.rows;
  if (Array.isArray(rawRows)) {
    if (rawRows.length > MAX_ROWS) throw new Error(`分镜最多支持 ${MAX_ROWS} 行`);
    if (rawRows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('分镜行必须为对象');
  }
  if (record && Array.isArray(record.columns) && Array.isArray(record.rows)) {
    const columns = record.columns.filter((column): column is string => typeof column === 'string' && Boolean(column.trim()));
    const table: CanvasBatchTableData = { operation: 'creative', concurrency: 5,
      textColumns: columns.map((label, index) => ({ id: `import-${index}`, label })),
      rows: record.rows.flatMap(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
        const row = item as Record<string, unknown>;
        return [{ id: typeof row.id === 'string' && row.id.trim() ? row.id : crypto.randomUUID(), enabled: true, inputNodeIds: [], prompt: '',
          cells: Object.fromEntries(columns.map((label, column) => [`import-${column}`, String(row[label] ?? '')])) }];
      }) };
    return checkedImport({ title: typeof record.title === 'string' ? record.title : undefined, sourceNodeIds, rows: storyboardRowsFromBatchTable({ ...table, storyboardRows: undefined }) });
  }
  const normalized = Array.isArray(value) ? JSON.stringify({ rows: value }) : value ? JSON.stringify(value) : text;
  const imported = checkedImport(parseStoryboardJson(normalized));
  return { ...imported, ...(sourceNodeIds ? { sourceNodeIds: [...new Set(sourceNodeIds)] } : {}) };
}

export async function parseStoryboardImportFile(file: File): Promise<StoryboardImport> {
  if (file.size > MAX_BYTES) throw new Error('分镜文件不能超过 10 MB');
  if (/\.(json|txt)$/i.test(file.name)) return parseStoryboardImport(await file.text());
  const workbook = await parsePromptImportFile(file);
  const populated = workbook.sheets.filter(sheet => sheet.rows.some(row => row.some(cell => cell !== null && String(cell).trim())));
  if (populated.length !== 1) throw new Error('请使用只含一个数据工作表的分镜文件');
  const [header, ...rows] = populated[0].rows;
  const columns = header.map(value => String(value ?? '').trim());
  if (columns.some(label => !label) || new Set(columns).size !== columns.length) throw new Error('分镜列名不能留空或重复');
  return parseStoryboardImport(JSON.stringify({ title: file.name.replace(/\.[^.]+$/, ''), columns,
    rows: rows.filter(row => row.some(cell => cell !== null && String(cell).trim())).map(row => Object.fromEntries(columns.map((label, index) => [label, row[index] ?? '']))) }));
}

/** Shared table payload for UI import, Agent open_plan, and storyboard.table.create. */
function materializeStoryboardRow(row: StoryboardTableRowInput, index: number, prior?: StoryboardRow): StoryboardRow {
  const explicitId = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : undefined;
  const id = explicitId ?? globalThis.crypto.randomUUID();
  const shotNumber = row.shotNumber ?? prior?.shotNumber ?? index + 1;
  return createStoryboardRow(shotNumber, {
    ...(prior ?? {}),
    id,
    plotDescription: row.plotDescription ?? prior?.plotDescription ?? '',
    imageGenerationPrompt: row.imageGenerationPrompt ?? prior?.imageGenerationPrompt ?? '',
    videoMotionPrompt: row.videoMotionPrompt ?? prior?.videoMotionPrompt ?? '',
    dialogue: row.dialogue ?? prior?.dialogue ?? '',
    shotSize: row.shotSize ?? prior?.shotSize ?? '',
    camera: row.camera ?? prior?.camera ?? '',
    motion: row.motion ?? prior?.motion ?? '',
    ...(typeof row.durationSeconds === 'number' ? { durationSeconds: row.durationSeconds } : prior ? { durationSeconds: prior.durationSeconds } : {}),
    ...(row.imagePromptTemplateVariables ? { imagePromptTemplateVariables: row.imagePromptTemplateVariables } : prior?.imagePromptTemplateVariables ? { imagePromptTemplateVariables: prior.imagePromptTemplateVariables } : {}),
  });
}

function mergeBatchRowRuntime(next: CanvasBatchRow, prior?: CanvasBatchRow): CanvasBatchRow {
  if (!prior) return next;
  return {
    ...next,
    enabled: prior.enabled,
    inputNodeIds: prior.inputNodeIds,
    textNodeIds: prior.textNodeIds,
    outputNodeId: prior.outputNodeId,
    generatedInputSignature: prior.generatedInputSignature,
    inputChanged: prior.inputChanged,
    referenceOverrides: prior.referenceOverrides,
    mediaKitVideoNodeId: prior.mediaKitVideoNodeId,
    mediaKitVideoEdgeId: prior.mediaKitVideoEdgeId,
    mediaKitExtras: prior.mediaKitExtras,
  };
}

/** Replace storyboard rows on an existing table while preserving batch row linkage and source metadata. */
export function rebuildStoryboardBatchTableFromUpdate(
  existing: CanvasBatchTableData,
  input: { title?: string; rows?: StoryboardTableRowInput[] },
): CanvasBatchTableData {
  if (existing.contentKind !== 'storyboard') throw new Error('节点不是分镜批量表。');
  if (input.title === undefined && !input.rows?.length) throw new Error('storyboard.table.update 需要 title 或 rows。');
  const priorBatchRows = new Map(existing.rows.map((row) => [row.id, row]));
  const priorStoryboard = new Map((existing.storyboardRows || []).flatMap((row) => (
    row && typeof row === 'object' && 'id' in row && typeof row.id === 'string' ? [[row.id, row as StoryboardRow] as const] : []
  )));
  let table: CanvasBatchTableData = input.title !== undefined
    ? { ...existing, storyboardTitle: input.title }
    : existing;
  if (!input.rows?.length) return restoreStoryboardTableFields(table);
  const imported: StoryboardImport = {
    title: input.title ?? table.storyboardTitle,
    sourceNodeIds: table.storyboardSourceNodeIds,
    rows: input.rows.map((row, index) => {
      const explicitId = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : undefined;
      return materializeStoryboardRow(row, index, explicitId ? priorStoryboard.get(explicitId) : undefined);
    }),
  };
  let built = restoreStoryboardTableFields(buildStoryboardBatchTableData(imported));
  built = {
    ...built,
    concurrency: table.concurrency,
    globalPrompt: table.globalPrompt,
    mediaKitCommon: table.mediaKitCommon,
    mediaKitValues: table.mediaKitValues,
    storyboardSourceNodeIds: table.storyboardSourceNodeIds,
    referenceMode: table.referenceMode,
    referenceColumns: table.referenceColumns,
    referenceColumnInputs: table.referenceColumnInputs,
    aiGenerated: table.aiGenerated,
  };
  built.rows = built.rows.map((row) => mergeBatchRowRuntime(row, priorBatchRows.get(row.id)));
  built.storyboardRows = built.storyboardRows?.map((row) => {
    if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string') return row;
    const prior = priorStoryboard.get(row.id);
  return prior?.assetBindings?.length ? { ...row, assetBindings: prior.assetBindings } : row;
  });
  return built;
}

export function buildStoryboardBatchTableData(imported: StoryboardImport): CanvasBatchTableData {
  checkedImport(imported);
  const rows = structuredClone(imported.rows);
  return {
    operation: 'creative', concurrency: 5, contentKind: 'storyboard', storyboardTitle: imported.title || '分镜表',
    storyboardRows: rows, storyboardSourceNodeIds: imported.sourceNodeIds ? [...new Set(imported.sourceNodeIds)] : undefined,
    aiGenerated: true, referenceMode: 'cells', referenceColumns: [{ id: 'ai-ref', label: '参考图', type: 'image' }],
    textColumns: STORYBOARD_EDITABLE_FIELDS.map(column => ({ id: `storyboard-${column}`, label: storyboardColumnLabel(column), type: 'text' })),
    rows: rows.map(row => ({ id: row.id, enabled: true, inputNodeIds: [], prompt: row.videoMotionPrompt || row.plotDescription, cells: storyboardCells(row) })),
  };
}

/** Mirrors source list-mode-generator's projection without invoking a second AI service. */
export function createStoryboardBatch(anchorId: string, imported: StoryboardImport): string {
  checkedImport(imported);
  const state = useCanvasStore.getState();
  const anchor = state.nodes.find(node => node.id === anchorId);
  if (!anchor) throw new Error('来源节点已不存在');
  if (imported.sourceNodeIds?.some(id => !state.nodes.some(node => node.id === id))) throw new Error('引用的原片节点不在当前画布，请重新选择原片');
  const sourceIds = [...new Set([...(imported.sourceNodeIds || []), anchorId, ...state.edges.filter(edge => edge.target === anchorId).map(edge => edge.source)])];
  const table = buildStoryboardBatchTableData({ ...imported, sourceNodeIds: sourceIds });
  const position = state.findNodePositions(anchorId, 1, 1280, 560)[0];
  const node = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.batchTable, position, { displayName: table.storyboardTitle, batchTable: table });
  const nodes = [...state.nodes.map(item => item.selected ? { ...item, selected: false } : item), { ...node, selected: true }];
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges: state.edges, selectedNodeId: node.id }) === null) throw new Error('画布已更新，请重试');
  const next = useCanvasStore.getState();
  useProjectStore.getState().saveCurrentProject(next.nodes, next.edges, next.currentViewport, next.history);
  return node.id;
}

export function createStoryboardBatchFromNode(nodeId: string): string {
  const node = useCanvasStore.getState().nodes.find(item => item.id === nodeId);
  if (!node) throw new Error('来源节点已不存在');
  const text = typeof node.data.rawContent === 'string' ? node.data.rawContent
    : typeof node.data.content === 'string' ? node.data.content : '';
  return createStoryboardBatch(nodeId, parseStoryboardImport(text));
}
