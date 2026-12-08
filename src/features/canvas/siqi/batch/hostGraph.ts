import { CANVAS_NODE_TYPES, isPanoramaNode, isStoryboardGenNode, isStoryboardSplitNode, type CanvasNode, type CanvasEdge } from '../../domain/canvasNodes';
import { resolveNodeDisplayName } from '../../domain/nodeDisplay';
import { resolveImageNodeResult } from '../../application/imageNodeResult';
import { getPluginNodeOutput } from '../../plugins/shared/graph';
import { characterGraphReferences, isCharacterCard } from '@/features/characters/application/characterGraphReferences';
import type { BatchTableNodeData, CanvasNodeData, CanvasConnection, CanvasBatchTableData } from './types';
import { appendVideoRows, isBatchVideoOperation } from './mediaKitBatch';
import { batchReferenceColumns, batchReferenceColumnId } from './canvas-batch-table';
import { applyBatchReferenceEdits, detachRemovedBatchCellConnections, parseBatchCellHandle, reconcileBatchCellConnections, syncBatchColumnReferences } from './canvas-batch-references';

export function batchData(node: CanvasNode | undefined): BatchTableNodeData | undefined {
  return node?.type === CANVAS_NODE_TYPES.batchTable ? node.data as BatchTableNodeData : undefined;
}

export function sourceBatchNode(node: CanvasNode, nodes: CanvasNode[] = [node], edges: CanvasEdge[] = []): CanvasNodeData {
  const data = node.data;
  const staticImage = !data.isGenerating && !data.generationError
    ? isPanoramaNode(node) || isStoryboardGenNode(node) ? node.data.imageUrl
      : isStoryboardSplitNode(node) ? node.data.frames.find(frame => frame.imageUrl)?.imageUrl : undefined
    : undefined;
  const output = node.type === CANVAS_NODE_TYPES.mediaConversion ? getPluginNodeOutput(node, nodes, edges)?.source
    : resolveImageNodeResult(node.id, nodes, edges)?.data.imageUrl || staticImage;
  const image = output || '';
  const characterRefs = isCharacterCard(node) ? characterGraphReferences(node) : undefined;
  const text = characterRefs ? characterRefs.filter(ref => ref.kind === 'text').map(ref => ref.content || '').join('\n')
    : typeof data.content === 'string' ? data.content : typeof data.rawContent === 'string' ? data.rawContent : '';
  return {
    id: node.id, type: node.type === CANVAS_NODE_TYPES.batchTable ? 'batch-table' : image ? 'image' : text ? 'text' : node.type,
    title: resolveNodeDisplayName(node.type, node.data), position: node.position,
    width: Number(node.measured?.width ?? node.style?.width) || 1280,
    height: Number(node.measured?.height ?? node.style?.height) || 560,
    metadata: {
      content: image || text, previewContent: typeof data.previewImageUrl === 'string' ? data.previewImageUrl : undefined,
      prompt: typeof data.prompt === 'string' ? data.prompt : undefined,
      status: data.isGenerating ? 'loading' : data.generationError ? 'error' : image ? 'completed' : 'idle',
      errorDetails: typeof data.generationError === 'string' ? data.generationError : undefined,
      locked: node.draggable === false,
      ...(characterRefs ? { characterSignature: JSON.stringify([data.characterId, data.selectedOutfitId, data.revisionPolicy, data.revision, characterRefs]) } : {}),
      batchTable: batchData(node)?.batchTable, generationBatches: batchData(node)?.generationBatches,
      ...Object.fromEntries(['batchSourceNodeId', 'batchRowId', 'batchInputSignature', 'batchResultInputSignature'].flatMap(key => typeof data[key] === 'string' ? [[key, data[key]]] : [])),
    },
  };
}

export function sourceBatchEdge(edge: CanvasEdge): CanvasConnection {
  return { id: edge.id, fromNodeId: edge.source, toNodeId: edge.target, fromHandleId: 'output',
    toHandleId: edge.targetHandle || undefined, relation: edge.data?.provenance === 'generationResult' ? 'batch-output' : undefined };
}

export function validBatchHandle(table: CanvasBatchTableData, handle: string): boolean {
  if (handle === 'target' || handle === 'batch-video' && isBatchVideoOperation(table.operation)) return true;
  const cell = parseBatchCellHandle(handle);
  if (cell) return table.rows.some(row => row.id === cell.rowId) && batchReferenceColumns(table).some(col => col.id === cell.columnId);
  const column = batchReferenceColumnId(handle);
  if (column) return batchReferenceColumns(table).some(col => col.id === column);
  return handle.startsWith('batch-text:') && Boolean(table.textColumns?.some(col => handle === `batch-text:${col.id}`));
}

/** Applies source row/column binding rules in the host's single graph transaction. */
export function reconcileHostBatchGraph(nodes: CanvasNode[], edges: CanvasEdge[], previousEdges = edges) {
  if (!nodes.some(node => node.type === CANVAS_NODE_TYPES.batchTable)) return { nodes, edges };
  const sourceNodes = nodes.map(node => sourceBatchNode(node, nodes, edges));
  let connections = edges.filter(edge => {
    const table = batchData(nodes.find(node => node.id === edge.target))?.batchTable;
    return !table || validBatchHandle(table, edge.targetHandle || 'target');
  }).map(sourceBatchEdge);
  let updated = detachRemovedBatchCellConnections(sourceNodes, previousEdges.map(sourceBatchEdge), connections);
  for (const edge of connections) {
    const cell = parseBatchCellHandle(edge.toHandleId);
    const table = updated.find(node => node.id === edge.toNodeId)?.metadata?.batchTable;
    const index = table && cell ? batchReferenceColumns(table).findIndex(col => col.id === cell.columnId) : -1;
    const row = cell && table?.rows.find(item => item.id === cell.rowId);
    if (row && index >= 0 && row.inputNodeIds[index] !== edge.fromNodeId && !previousEdges.some(old => old.id === edge.id)) {
      const result = applyBatchReferenceEdits(updated, connections, edge.toNodeId, [{ rowId: row.id, columnId: cell!.columnId, sourceId: edge.fromNodeId, expectedSourceId: row.inputNodeIds[index] || '' }]);
      if (result) { updated = result.nodes; connections = result.connections; }
    }
  }
  updated = syncBatchColumnReferences(updated, connections);
  connections = reconcileBatchCellConnections(updated, connections);
  const byId = new Map(updated.map(node => [node.id, node]));
  const oldEdges = new Map(edges.map(edge => [edge.id, edge]));
  return {
    nodes: nodes.map(node => {
      const data = batchData(node), table = byId.get(node.id)?.metadata?.batchTable;
      if (data?.batchTable && isBatchVideoOperation(data.batchTable.operation)) {
        const added = edges.filter(edge => edge.target === node.id && (edge.targetHandle === 'batch-video' || edge.targetHandle === 'target' || !edge.targetHandle)
          && !previousEdges.some(old => old.id === edge.id)
          && !data.batchTable.rows.some(row => row.mediaKitVideoEdgeId === edge.id && row.mediaKitVideoNodeId === edge.source));
        const removed = previousEdges.filter(edge => edge.target === node.id && !edges.some(current => current.id === edge.id));
        if (!added.length && !removed.length) return node;
        const rows = data.batchTable.rows.map(row => removed.some(edge => edge.id === row.mediaKitVideoEdgeId && edge.source === row.mediaKitVideoNodeId)
          ? {...row, mediaKitVideoNodeId: undefined, mediaKitVideoEdgeId: undefined} : row);
        return { ...node, data: { ...data, batchTable: { ...data.batchTable, rows: appendVideoRows(rows, added.map(edge => edge.source), added.map(edge => edge.id)) } } };
      }
      return data && table && JSON.stringify(table) !== JSON.stringify(data.batchTable) ? { ...node, data: { ...data, batchTable: table } } : node;
    }),
    edges: connections.map(edge => oldEdges.get(edge.id) ?? {
      id: edge.id, source: edge.fromNodeId, target: edge.toNodeId, sourceHandle: 'source', targetHandle: edge.toHandleId || 'target', type: 'disconnectableEdge',
    }),
  };
}
