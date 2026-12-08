import { useEffect } from 'react';
import type { Node } from '@xyflow/react';
import {
  CANVAS_NODE_TYPES, isExportImageNode, isImageEditNode, isUploadNode,
  type CanvasEdge, type CanvasNode, type ExportImageNodeData, type ImageEditNodeData, type UploadImageNodeData,
} from '../domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useGenerationHistoryStore } from '@/features/library/history/historyStore';
import type { GenerationHistoryRecord } from '@/features/library/history/history';
import { getSharedCanvasNodeIndex } from './canvasGraphIndex';
import { selectCanvasContentNodes } from './canvasContentSelector';

type ImageResult = Node<ExportImageNodeData, typeof CANVAS_NODE_TYPES.exportImage>;
type ImageNode = ImageResult | Node<ImageEditNodeData, typeof CANVAS_NODE_TYPES.imageEdit>
  | Node<UploadImageNodeData, typeof CANVAS_NODE_TYPES.upload>;
export type ImageResultOwner = ImageNode & { data: { imageUrl: string } };

function hasReadyOriginal(node: ImageNode): node is ImageResultOwner {
  const data = node.data;
  return typeof data.imageUrl === 'string' && Boolean(data.imageUrl.trim())
    && !data.isGenerating && !data.generationError && (!data.generationJobState || data.generationJobState === 'succeeded');
}

const outgoingByEdges = new WeakMap<readonly CanvasEdge[], Map<string, CanvasEdge[]>>();
function outgoingImageEdges(edges: readonly CanvasEdge[], id: string): readonly CanvasEdge[] {
  let index = outgoingByEdges.get(edges);
  if (!index) {
    index = new Map();
    for (const edge of edges) {
      const outgoing = index.get(edge.source);
      if (outgoing) outgoing.push(edge);
      else index.set(edge.source, [edge]);
    }
    outgoingByEdges.set(edges, index);
  }
  return index.get(id) ?? [];
}

function matchesSavedResult(source: ImageEditNodeData, result: ImageResult, records: readonly GenerationHistoryRecord[], nodeId: string, projectId: string | null): boolean {
  if (source.resultNodeId === result.id || (Array.isArray(source.resultNodeIds) && source.resultNodeIds.includes(result.id))) return true;
  const jobId = result.data.generationLastJobId || result.data.generationJobId;
  if (jobId && (source.generationLastJobId === jobId || source.generationJobId === jobId)) return true;
  return Boolean(projectId) && records.some((record) => record.projectId === projectId && record.nodeId === nodeId
    && (record.resultNodeIds?.includes(result.id) || (jobId && record.jobIds?.includes(jobId))));
}

function ownedBatches(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[],
  records: readonly GenerationHistoryRecord[], projectId: string | null) {
  const byId = getSharedCanvasNodeIndex(nodes);
  const source = byId.get(nodeId);
  // An extra output from a slow earlier job can be appended after a newer submission.
  // Group by first appearance of each batch, preserving the original submission order.
  const batches = new Map<string, ImageResult[]>();
  let latest: ImageResult[] | undefined;
  if (!isImageEditNode(source)) return { batches, latest };
  for (const edge of outgoingImageEdges(edges, nodeId)) {
    const result = byId.get(edge.target);
    if (!isExportImageNode(result)) continue;
    if (edge.data?.provenance !== 'generationResult' && !matchesSavedResult(source.data, result, records, nodeId, projectId)) continue;
    const key = result.data.batchId || result.data.generationLastJobId || result.data.generationJobId || result.id;
    const group = batches.get(key);
    if (group) group.push(result);
    else { latest = [result]; batches.set(key, latest); }
  }
  return { batches, latest };
}

export function generatedImageVersions(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]) {
  const { batches, latest } = ownedBatches(nodeId, nodes, edges,
    useGenerationHistoryStore.getState().records, useProjectStore.getState().currentProjectId);
  const hidden = getSharedCanvasNodeIndex(nodes).get(nodeId)?.data.hiddenImageVersionIds;
  const hiddenIds = new Set(Array.isArray(hidden) ? hidden : []);
  const ready = [...batches.values()].flat().filter(
    (result): result is ImageResult & { data: { imageUrl: string } } => hasReadyOriginal(result) && !hiddenIds.has(result.id)
  );
  return { latestResultId: latest?.[0]?.id, ready };
}

/** The displayed picture and every picture action use the same owner, never an incoming reference. */
export function resolveImageNodeResult(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[],
  records = useGenerationHistoryStore.getState().records, projectId = useProjectStore.getState().currentProjectId): ImageResultOwner | null {
  const source = getSharedCanvasNodeIndex(nodes).get(nodeId);
  if (isExportImageNode(source) || isUploadNode(source)) return hasReadyOriginal(source) ? source : null;
  if (!isImageEditNode(source)) return null;
  const { batches, latest } = ownedBatches(nodeId, nodes, edges, records, projectId);
  const sourceReady = hasReadyOriginal(source) ? source : null;
  if (!latest) return sourceReady;
  const selection = source.data.imageVersionSelection;
  if (selection && selection.latestResultId === latest[0].id) {
    for (const group of batches.values()) {
      const selected = group.find(result => result.id === selection.resultId);
      if (selected && hasReadyOriginal(selected)) return selected;
    }
  }
  let chosen: (ImageResult & { data: { imageUrl: string } }) | null = null;
  for (const result of latest) {
    if (!hasReadyOriginal(result)) continue;
    if (result.data.batchPrimary) {
      chosen = result;
      break;
    }
    if (!chosen || (result.data.batchIndex ?? Infinity) < (chosen.data.batchIndex ?? Infinity)) chosen = result;
  }
  if (sourceReady && chosen) {
    const sourceUpdated = Number((sourceReady.data as Record<string, unknown>).generationJobUpdatedAt ?? 0);
    const chosenUpdated = Number(chosen.data.generationJobUpdatedAt ?? 0);
    if (sourceUpdated > 0 && sourceUpdated >= chosenUpdated) return sourceReady;
  }
  return chosen ?? sourceReady;
}

export function useImageNodeResult(nodeId: string): ImageResultOwner | null {
  const records = useGenerationHistoryStore(state => state.records);
  const projectId = useProjectStore(state => state.currentProjectId);
  const result = useCanvasStore(state => resolveImageNodeResult(nodeId, selectCanvasContentNodes(state.nodes), state.edges, records, projectId));
  const needsSavedRecord = useCanvasStore(state => {
    const index = getSharedCanvasNodeIndex(selectCanvasContentNodes(state.nodes));
    return isImageEditNode(index.get(nodeId)) && outgoingImageEdges(state.edges, nodeId)
      .some(edge => edge.data?.provenance !== 'generationResult' && isExportImageNode(index.get(edge.target)));
  });
  useEffect(() => {
    if (needsSavedRecord && projectId) void useGenerationHistoryStore.getState().initialize().catch(() => undefined);
  }, [needsSavedRecord, projectId]);
  return result;
}
