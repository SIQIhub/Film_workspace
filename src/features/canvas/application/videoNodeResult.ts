import { useCanvasStore } from '@/stores/canvasStore';
import { useGenerationHistoryStore } from '@/features/library/history/historyStore';
import { useProjectStore } from '@/stores/projectStore';
import { isAiVideoNode, isVideoNode, type CanvasNode, type CanvasEdge, type VideoNodeData } from '../domain/canvasNodes';
import type { Node } from '@xyflow/react';
import type { GenerationHistoryRecord } from '@/features/library/history/history';

export type VideoResultOwner = Node<VideoNodeData>;
export function generatedVideoVersions(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], records: readonly GenerationHistoryRecord[] = useGenerationHistoryStore.getState().records, projectId = useProjectStore.getState().currentProjectId) {
  const source = nodes.find(node => node.id === nodeId);
  if (!isAiVideoNode(source)) return { latestResultId: undefined, ready: [] as VideoResultOwner[], latest: undefined as VideoResultOwner | undefined };
  const owned = edges.filter(edge => edge.source === nodeId).flatMap(edge => {
    const result = nodes.find(node => node.id === edge.target);
    if (!isVideoNode(result)) return [];
    const job = result.data.generationLastJobId || result.data.generationJobId;
    const linked = edge.data?.provenance === 'generationResult' || source.data.resultNodeId === result.id
      || records.some(row => row.projectId === projectId && row.nodeId === nodeId && (row.resultNodeIds?.includes(result.id) || Boolean(job && row.jobIds?.includes(job))));
    return linked ? [result] : [];
  });
  const latest = owned.at(-1);
  const hidden = new Set(Array.isArray(source.data.hiddenVideoVersionIds) ? source.data.hiddenVideoVersionIds : []);
  const ready = owned.filter(node => !hidden.has(node.id) && Boolean(node.data.localVideoUrl || node.data.videoUrl) && !node.data.isGenerating && !node.data.generationError
    && (!node.data.generationJobState || node.data.generationJobState === 'succeeded'));
  return { latestResultId: latest?.id, ready, latest };
}
export function resolveVideoNodeResult(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], records?: readonly GenerationHistoryRecord[], projectId?: string | null): VideoResultOwner | null {
  const source = nodes.find(node => node.id === nodeId);
  if (isVideoNode(source)) return source.data.localVideoUrl || source.data.videoUrl ? source : null;
  if (!isAiVideoNode(source)) return null;
  const raw = source.data as unknown as VideoNodeData;
  const inPlaceReady = Boolean(raw.localVideoUrl || raw.videoUrl)
    && !source.data.isGenerating
    && !raw.generationError
    && (!raw.generationJobState || raw.generationJobState === 'succeeded');
  const versions = generatedVideoVersions(nodeId, nodes, edges, records, projectId);
  const selection = source.data.videoVersionSelection;
  if (inPlaceReady && selection?.resultId === source.id && selection.latestResultId === versions.latestResultId) return source as unknown as VideoResultOwner;
  const legacyChosen = (selection?.latestResultId === versions.latestResultId ? versions.ready.find(node => node.id === selection?.resultId) : undefined)
    ?? versions.ready.at(-1);
  if (inPlaceReady && legacyChosen) {
    const inPlaceUpdated = Number(raw.generationJobUpdatedAt ?? 0);
    const legacyUpdated = Number(legacyChosen.data.generationJobUpdatedAt ?? 0);
    if (inPlaceUpdated >= legacyUpdated) return source as unknown as VideoResultOwner;
  }
  if (inPlaceReady && !legacyChosen) {
    return source as unknown as VideoResultOwner;
  }
  return legacyChosen ?? null;
}
export function useVideoNodeResult(nodeId: string) {
  const records = useGenerationHistoryStore(state => state.records);
  const projectId = useProjectStore(state => state.currentProjectId);
  return useCanvasStore(state => resolveVideoNodeResult(nodeId, state.nodes, state.edges, records, projectId));
}
