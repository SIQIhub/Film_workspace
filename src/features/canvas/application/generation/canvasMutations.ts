import { useCanvasStore, type CanvasState } from '@/stores/canvasStore';
import { withCanvasHistoryAgentTurn } from '@/stores/canvasHistory';
import { useProjectStore } from '@/stores/projectStore';
import type { GenerationJobBinding } from '../ports';
import type { GenerationKind } from './types';

export class GenerationContextChangedError extends Error {
  constructor() { super('生成来源已离开当前画布，停止本次画布回写'); }
}

/** A context stays invalid after switching away or deleting its source, even if later restored. */
export function captureGenerationContext(sourceNodeId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const sourceType = useCanvasStore.getState().nodes.find(node => node.id === sourceNodeId)?.type;
  let valid = true;
  const isCurrent = () => valid && useProjectStore.getState().currentProjectId === projectId
    && useCanvasStore.getState().nodes.some(node => node.id === sourceNodeId && node.type === sourceType);
  const check = () => { if (!isCurrent()) valid = false; };
  const unsubscribeProject = useProjectStore.subscribe(check);
  const unsubscribeCanvas = useCanvasStore.subscribe(check);
  return { isCurrent, dispose: () => { unsubscribeProject(); unsubscribeCanvas(); } };
}

export interface GenerationCanvasMutations {
  isCurrent: () => boolean;
  assertCurrent: () => void;
  addNode: CanvasState['addNode'];
  addEdge: CanvasState['addEdge'];
  updateNodeData: CanvasState['updateNodeData'];
  replaceNodeType: CanvasState['replaceNodeType'];
}

/** Capture provenance, not mutable global context, across provider awaits. */
export function generationCanvasMutations(agentTurnId?: string, context?: { isCurrent: () => boolean }): GenerationCanvasMutations {
  const state = useCanvasStore.getState();
  const projectId = useProjectStore.getState().currentProjectId;
  const isCurrent = context?.isCurrent ?? (() => useProjectStore.getState().currentProjectId === projectId);
  const assertCurrent = () => { if (!isCurrent()) throw new GenerationContextChangedError(); };
  const apply = <T,>(callback: () => T) => agentTurnId ? withCanvasHistoryAgentTurn(agentTurnId, callback) : callback();
  const provenance = <T extends object>(data: T) => agentTurnId ? { ...data, generationAgentTurnId: agentTurnId } : data;
  return {
    isCurrent, assertCurrent,
    addNode: (type, position, data) => { assertCurrent(); return apply(() => state.addNode(type, position, provenance(data ?? {}))); },
    addEdge: (source, target, options) => isCurrent() ? apply(() => state.addEdge(source, target, options)) : null,
    updateNodeData: (nodeId, data) => { if (isCurrent()) apply(() => state.updateNodeData(nodeId, provenance(data))); },
    replaceNodeType: (nodeId, type, data) => isCurrent() ? apply(() => state.replaceNodeType(nodeId, type, data)) : false,
  };
}

/** Keep the durable job handle in the project before calling an upstream adapter. */
export function bindCanvasGenerationJob(mutations: GenerationCanvasMutations, bind: (id: string) => void) {
  const project = useProjectStore.getState();
  const projectId = project.getCurrentProject()?.id;
  let bound = false;
  const binding: GenerationJobBinding = {
    beforeSubmit: mutations.assertCurrent,
    async onCreated(id) {
      mutations.assertCurrent();
      bind(id);
      if (projectId) await project.waitForProjectPersistence(projectId, true);
      mutations.assertCurrent();
      bound = true;
    },
  };
  const args: [] | [GenerationJobBinding] = projectId ? [binding] : [];
  return { args, finish: (id: string) => { if (!bound) bind(id); } };
}

const versionSources = {
  image: ['imageUrl'], video: ['localVideoUrl', 'videoUrl'], audio: ['localAudioUrl', 'audioUrl'], text: ['content', 'rawContent'],
} as const;

export function previousGenerationVersions(data: Record<string, unknown>, kind: GenerationKind, createdAt: number, fallbackPrompt?: unknown) {
  const previous = versionSources[kind].map(key => data[key]).find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  const versions = Array.isArray(data.mediaVersions) ? [...data.mediaVersions] as Record<string, unknown>[] : [];
  const field = kind === 'text' ? 'content' : 'url';
  if (previous && !versions.some(version => version?.[field] === previous.trim())) {
    const prompt = (kind === 'text' ? data.prompt : data.sourcePrompt) ?? fallbackPrompt;
    versions.push({
      id: `ver-${createdAt}-${Math.random().toString(36).slice(2, 8)}`, [field]: previous.trim(), createdAt,
      prompt: typeof prompt === 'string' ? prompt : '',
      ...(kind === 'image' && typeof data.previewImageUrl === 'string' ? { previewImageUrl: data.previewImageUrl } : {}),
      ...((kind === 'image' || kind === 'video') && typeof data.aspectRatio === 'string' ? { aspectRatio: data.aspectRatio } : {}),
    });
  }
  return versions.length ? { mediaVersions: versions } : {};
}
