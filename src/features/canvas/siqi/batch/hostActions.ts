import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';
import type { MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import { canvasNodeFactory } from '../../application/canvasServices';
import { prepareNodeImageFromFile } from '../../application/imageData';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../../domain/canvasNodes';
import type { CanvasBatchTableData } from './types';
import { appendVideoRows, isBatchVideoOperation } from './mediaKitBatch';
import { batchData, reconcileHostBatchGraph, sourceBatchNode, sourceBatchEdge } from './hostGraph';
import { batchReferenceColumns, batchTextInputColumns, batchInputColumns, createBatchRowsFromColumns } from './canvas-batch-table';
import { applyBatchReferenceEdits } from './canvas-batch-references';

export function patchBatchTable(id: string, patch: Partial<CanvasBatchTableData>) {
  const state = useCanvasStore.getState();
  const source = state.nodes.find(node => node.id === id), data = batchData(source);
  if (!source || !data || source.draggable === false) return;
  const table = { ...data.batchTable, ...patch };
  if (patch.operation || patch.globalPrompt !== undefined) table.rows = table.rows.map(row => ({ ...row, inputChanged: Boolean(row.outputNodeId) || row.inputChanged }));
  const nodes = state.nodes.map(node => node.id === id ? { ...node, data: { ...data, batchTable: table } } : node);
  const removed = new Set(isBatchVideoOperation(table.operation) && patch.rows ? data.batchTable.rows.flatMap(row => {
    const next = table.rows.find(next => next.id === row.id);
    return row.mediaKitVideoEdgeId && next?.mediaKitVideoNodeId !== row.mediaKitVideoNodeId ? [row.mediaKitVideoEdgeId] : [];
  }) : []);
  const edges = removed.size ? state.edges.filter(edge => !removed.has(edge.id)) : state.edges;
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges, selectedNodeId: state.selectedNodeId }) === null) throw new Error('表格已更新，请重试');
}

export function fillBatchColumns(id: string) {
  const state = useCanvasStore.getState(), node = state.nodes.find(item => item.id === id), data = batchData(node);
  if (!node || !data) return;
  const dto = sourceBatchNode(node, state.nodes, state.edges), edges = state.edges.map(sourceBatchEdge);
  const columns = batchInputColumns(dto, edges);
  if (!columns.some(column => column.length)) throw new Error('请先连接参考图列');
  // Cell overrides, including an explicit clear, remain authoritative.
  const previous = data.batchTable.rows;
  const rows = createBatchRowsFromColumns(data.batchTable.operation, columns, previous).map(row => {
    const old = previous.find(item => item.id === row.id);
    const refs = batchReferenceColumns(data.batchTable);
    return { ...row, referenceOverrides: old?.referenceOverrides, inputNodeIds: row.inputNodeIds.map((id, index) => old?.referenceOverrides?.includes(refs[index].id) ? old.inputNodeIds[index] || '' : id) };
  });
  const texts = batchTextInputColumns(dto, edges);
  patchBatchTable(id, { rows: rows.map((row, index) => ({ ...row, textNodeIds: texts.some(col => col.length) ? texts.flatMap(col => col.length === 1 ? col : col[index] ? [col[index]] : []) : row.textNodeIds })) });
}

export async function setBatchReference(tableId: string, rowId: string, columnIndex: number, source: File | MediaAssetRecord | null) {
  const projectId = useProjectStore.getState().currentProjectId;
  const before = useCanvasStore.getState();
  const target = before.nodes.find(node => node.id === tableId), table = batchData(target)?.batchTable;
  const row = table?.rows.find(row => row.id === rowId), column = table && batchReferenceColumns(table)[columnIndex];
  if (!target || !row || !column) throw new Error('目标参考格已不存在');
  const expectedSourceId = row.inputNodeIds[columnIndex] || '';
  const file = source instanceof File;
  const prepared = file ? await prepareNodeImageFromFile(source) : undefined;
  const original = file ? prepared!.imageUrl : source ? await getAssetPortableSource(source.source) : '';
  if (projectId !== useProjectStore.getState().currentProjectId) throw new Error('画布已切换');
  const state = useCanvasStore.getState();
  const direct = source && !file && source.projectId === projectId ? state.nodes.find(node => node.id === source.nodeId && node.data.imageUrl === source.source) : undefined;
  const added: CanvasNode | undefined = source ? direct ?? canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload,
    { x: target.position.x - 380, y: target.position.y + columnIndex * 180 },
    { imageUrl: original, previewImageUrl: prepared?.previewImageUrl || null, aspectRatio: prepared?.aspectRatio || '1:1', displayName: source.name }) : undefined;
  const nodes = added && !direct ? [...state.nodes, added] : state.nodes;
  const result = applyBatchReferenceEdits(nodes.map(node => sourceBatchNode(node, nodes, state.edges)), state.edges.map(sourceBatchEdge), tableId,
    [{ rowId, columnId: column.id, sourceId: added?.id || '', expectedSourceId }]);
  if (!result) throw new Error('参考格已更新，请重新选择');
  const updated = result.nodes.find(node => node.id === tableId)!.metadata!.batchTable!;
  const next = nodes.map(node => node.id === tableId ? { ...node, data: { ...node.data, batchTable: updated } } : node);
  const oldIds = new Set(result.connections.map(edge => edge.id));
  const graph = reconcileHostBatchGraph(next, state.edges.filter(edge => oldIds.has(edge.id)));
  if (state.commitGraphTransaction({ expectedRevision: state.revision, ...graph, selectedNodeId: state.selectedNodeId }) === null) throw new Error('画布已更新，请重试');
}

export function importBatchMedia(tableId: string, projectId: string, operation: string, kind: 'video' | 'image' | 'audio', paths: string[], rowId?: string) {
  if (!paths.length) return;
  const state = useCanvasStore.getState(), node = state.nodes.find(entry => entry.id === tableId);
  const table = batchData(node)?.batchTable;
  if (useProjectStore.getState().currentProjectId !== projectId || !node || !table || node.draggable === false || node.data.enabled === false || table.operation !== operation || !isBatchVideoOperation(operation)
    || rowId && !table.rows.some(row => row.id === rowId)) throw new Error('原表格或任务行已改变，请重新选择');
  const added = paths.map((path, index) => {
    const common = { displayName: path.split(/[\\/]/).pop(), aspectRatio: 'auto' };
    const position = { x: node.position.x - 380, y: node.position.y + (index + table.rows.length) * 160 };
    return kind === 'video' ? canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, position, {...common, videoUrl: path, localVideoUrl: path})
      : kind === 'image' ? canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload, position, {...common, imageUrl: path})
      : canvasNodeFactory.createNode(CANVAS_NODE_TYPES.audio, position, {...common, audioUrl: path, localAudioUrl: path});
  });
  const first = added[0].id;
  const next = kind === 'video' ? {...table, rows: appendVideoRows(table.rows, added.map(node => node.id))}
    : rowId ? {...table, rows: table.rows.map(row => row.id === rowId ? {...row, mediaKitExtras: {...row.mediaKitExtras, [kind]: first}} : row)}
    : {...table, mediaKitCommon: {...table.mediaKitCommon, [kind]: first}};
  const nodes = [...state.nodes.map(entry => entry.id === tableId ? {...entry, data: {...entry.data, batchTable: next}} : entry), ...added];
  if (state.commitGraphTransaction({expectedRevision: state.revision, nodes, edges: state.edges, selectedNodeId: tableId}) === null) throw new Error('画布已更新，请重试');
}
