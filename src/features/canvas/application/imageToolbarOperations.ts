import { isTauri } from '@tauri-apps/api/core';
import { copyImageSourceToClipboard } from '@/commands/image';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { acquireGenerationSubmitLock, generationSubmitLockKey } from './generationSubmitLock';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasEdge } from '../domain/canvasNodes';
import { canvasNodeFactory } from './canvasServices';
import { prepareNodeImageFromFile } from './imageData';
import { generatedImageVersions, resolveImageNodeResult } from './imageNodeResult';
import { readMediaBlob } from './media/resources';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { canRetryGenerationFetch, buildRetryGenerationFetchPatch } from './generationRetry';
import { classifyGenerationFailure } from './generationErrorReport';
import { submitNodeGeneration } from './generation';
import { buildChatModelCatalog } from './chatModelCatalog';

export type ImageActionTarget = { nodeId: string; source: string };

export function requireImageTarget(anchorId: string, target: ImageActionTarget) {
  const { nodes, edges } = useCanvasStore.getState();
  const owner = resolveImageNodeResult(anchorId, nodes, edges);
  if (!owner || owner.id !== target.nodeId || owner.data.imageUrl !== target.source) {
    throw new Error('当前结果图已更改或断开，请重新打开图片工具。');
  }
  return owner;
}

export async function copyOriginalImage(source: string) {
  if (isTauri()) return copyImageSourceToClipboard(source);
  const blob = await readMediaBlob(source);
  if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') throw new Error('当前浏览器不支持复制图片');
  if (blob.type === 'image/png') {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return;
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法复制图片');
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('无法复制图片')), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } finally { bitmap.close(); }
}

export function failedImageSlots(anchorId: string, nodes: CanvasNode[], edges: CanvasEdge[]): CanvasNode[] {
  const source = nodes.find(node => node.id === anchorId);
  if (source?.type !== CANVAS_NODE_TYPES.imageEdit) return [];
  const owned = new Set(edges.filter(edge => edge.source === anchorId && edge.data?.provenance === 'generationResult').map(edge => edge.target));
  const groups = new Map<string, CanvasNode[]>();
  let last: CanvasNode[] = [];
  for (const node of nodes) {
    if (!owned.has(node.id) || node.type !== CANVAS_NODE_TYPES.exportImage) continue;
    const key = String(node.data.batchId || node.data.generationLastJobId || node.data.generationJobId || node.id);
    let group = groups.get(key);
    if (!group) { group = []; groups.set(key, group); last = group; }
    group.push(node);
  }
  if (last.some(node => node.data.isGenerating)) return [];
  return last.filter(node => {
    const data = node.data;
    if (!data.generationError || data.imageUrl || data.generationReferenceFailure) return false;
    if ([data.generationFailure, data.generationError, data.generationErrorDetails].some(value => classifyGenerationFailure(value).moderation)) return false;
    if (canRetryGenerationFetch(node)) return true;
    return !data.generationJobId && !['unknown', 'recoverable_wait', 'queued', 'running', 'submitting', 'materializing', 'canceled'].includes(String(data.generationJobState));
  });
}

export async function retryFailedImageSlots(anchorId: string, expected: readonly string[]) {
  const graph = useCanvasStore.getState();
  const failed = failedImageSlots(anchorId, graph.nodes, graph.edges);
  if (!failed.length || failed.length !== expected.length || failed.some((node, index) => node.id !== expected[index])) throw new Error('失败项已改变，请重新打开工具栏。');
  const retryFetch = failed.filter(canRetryGenerationFetch);
  const submitCount = failed.length - retryFetch.length;
  // Fetching a known job never submits a new request; only a confirmed submit failure is regenerated.
  if (submitCount) {
    const result = await submitNodeGeneration(anchorId, { count: submitCount });
    if (!result.ok) throw new Error(result.message);
  }
  for (const node of retryFetch) {
    const current = useCanvasStore.getState().nodes.find(item => item.id === node.id);
    if (current && canRetryGenerationFetch(current)) useCanvasStore.getState().updateNodeData(node.id, buildRetryGenerationFetchPatch(current));
  }
}

type ImageVersion = { imageUrl: string; previewImageUrl: string | null; aspectRatio: string; sourcePrompt?: string; generatedAt?: number };

function currentVersion(node: CanvasNode): ImageVersion | null {
  const { imageUrl, previewImageUrl, aspectRatio, sourcePrompt } = node.data;
  if (typeof imageUrl !== 'string' || !imageUrl) return null;
  return { imageUrl, previewImageUrl: typeof previewImageUrl === 'string' ? previewImageUrl : null, aspectRatio: typeof aspectRatio === 'string' ? aspectRatio : '1:1', sourcePrompt: typeof sourcePrompt === 'string' ? sourcePrompt : undefined };
}

export function imageVersions(node: CanvasNode): ImageVersion[] {
  const versions = new Map<string, ImageVersion>();
  const addVersion = (entry: ImageVersion) => {
    const prior = versions.get(entry.imageUrl);
    versions.set(entry.imageUrl, prior ? { ...entry, ...prior,
      previewImageUrl: prior.previewImageUrl || entry.previewImageUrl,
      sourcePrompt: prior.sourcePrompt ?? entry.sourcePrompt, generatedAt: prior.generatedAt ?? entry.generatedAt } : entry);
  };
  const legacy = node.data.imageVersions;
  if (Array.isArray(legacy)) for (const entry of legacy) {
    if (entry && typeof entry.imageUrl === 'string' && entry.imageUrl && typeof entry.aspectRatio === 'string') addVersion(entry);
  }
  const generated = node.data.mediaVersions;
  if (Array.isArray(generated)) for (const entry of generated) {
    if (typeof entry?.url !== 'string' || !entry.url) continue;
    addVersion({ imageUrl: entry.url, previewImageUrl: typeof entry.previewImageUrl === 'string' ? entry.previewImageUrl : null,
      aspectRatio: typeof entry.aspectRatio === 'string' ? entry.aspectRatio : typeof node.data.aspectRatio === 'string' ? node.data.aspectRatio : '1:1',
      sourcePrompt: typeof entry.prompt === 'string' ? entry.prompt : undefined, generatedAt: typeof entry.createdAt === 'number' ? entry.createdAt : undefined });
  }
  return [...versions.values()];
}

export function rememberCurrentImageVersion(node: CanvasNode): ImageVersion[] {
  const current = currentVersion(node);
  const versions = imageVersions(node);
  if (current && !versions.some(version => version.imageUrl === current.imageUrl)) versions.push(current);
  return versions;
}

function uploadWouldInterruptJob(node: CanvasNode) {
  const data = node.data;
  const status = data.generationJobState;
  if (data.isGenerating === true && !data.generationError) return true;
  if (status === 'failed' || status === 'canceled' || status === 'not_found' || status === 'succeeded') return false;
  if (status || data.generationJobId) return true;
  // Some older failed nodes retained the spinner flag after recording a terminal error.
  return data.isGenerating === true && Boolean(data.generationStartedAt);
}

function imageUploadTarget(anchorId: string, target?: ImageActionTarget) {
  const { nodes, edges } = useCanvasStore.getState();
  const anchor = nodes.find(node => node.id === anchorId);
  const owner = target ? requireImageTarget(anchorId, target) : anchor;
  if (!anchor || !owner || (!target && (anchor.type !== CANVAS_NODE_TYPES.imageEdit || resolveImageNodeResult(anchorId, nodes, edges)))) {
    throw new Error('图片节点已更改，请重新选择。');
  }
  const latestId = generatedImageVersions(anchorId, nodes, edges).latestResultId;
  const latest = latestId ? nodes.find(item => item.id === latestId) : undefined;
  const siblings = latest?.data.batchId ? new Set(edges.filter(edge => edge.source === anchorId).map(edge => edge.target)) : null;
  if (uploadWouldInterruptJob(anchor) || uploadWouldInterruptJob(owner) || (latest && uploadWouldInterruptJob(latest))
    || (siblings && nodes.some(node => siblings.has(node.id) && node.data.batchId === latest?.data.batchId && uploadWouldInterruptJob(node)))) {
    throw new Error('图片正在生成，请等待当前任务结束后再上传。');
  }
  return { owner, latestId };
}

export async function replaceNodeImage(anchorId: string, target?: ImageActionTarget) {
  const projectId = useProjectStore.getState().currentProjectId;
  const initial = imageUploadTarget(anchorId, target);
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*';
  return new Promise<void>((resolve, reject) => {
    input.oncancel = () => resolve();
    input.onchange = async () => {
      try {
        const file = input.files?.[0];
        if (!file) { resolve(); return; }
        const prepared = await prepareNodeImageFromFile(file);
        // Submissions can be building their request before publishing a result node.
        const release = acquireGenerationSubmitLock(generationSubmitLockKey(anchorId, 'generation-service'));
        if (!release) throw new Error('图片正在提交生成任务，请稍后再上传。');
        try {
          const { owner, latestId } = imageUploadTarget(anchorId, target);
          if (useProjectStore.getState().currentProjectId !== projectId || initial.latestId !== latestId
            || owner.id !== initial.owner.id || owner.data.imageUrl !== initial.owner.data.imageUrl
            || owner.data.generationJobUpdatedAt !== initial.owner.data.generationJobUpdatedAt
            || owner.data.generationLastJobId !== initial.owner.data.generationLastJobId) {
            throw new Error('图片节点已更改，请重新选择。');
          }
          useCanvasStore.getState().updateNodeData(owner.id, {
            ...prepared, imageVersions: rememberCurrentImageVersion(owner), sourcePrompt: '', sourceFileName: file.name,
            isGenerating: false, generationError: null, generationErrorDetails: null, generationFailure: null,
            generationReferenceFailure: null, generationJobId: null, generationJobState: undefined, generationJobPhase: null,
            generationStartedAt: null, generationElapsedMs: null, generationJobUpdatedAt: null,
            generationProviderId: null, generationClientSessionId: null, generationDebugContext: null,
            generationRetryRequestedAt: null, generationRetryResultUrl: null, generationSafeRecoveryAvailable: false,
            // Older result edges can still rely on the original job identity for ownership.
            generationLastJobId: owner.data.generationLastJobId || owner.data.generationJobId || null,
          });
        } finally { release(); }
        resolve();
      } catch (error) { reject(error); }
    };
    input.click();
  });
}

export function selectGeneratedImageVersion(anchorId: string, target: ImageActionTarget, resultId: string, source: string) {
  requireImageTarget(anchorId, target);
  const state = useCanvasStore.getState();
  const { ready, latestResultId } = generatedImageVersions(anchorId, state.nodes, state.edges);
  if (!latestResultId || !ready.some(node => node.id === resultId && node.data.imageUrl === source)) {
    throw new Error('该版本已更改或断开，请重新选择。');
  }
  state.updateNodeData(anchorId, { imageVersionSelection: { latestResultId, resultId } });
}

export function restoreImageVersion(anchorId: string, target: ImageActionTarget, version: ImageVersion) {
  const owner = requireImageTarget(anchorId, target);
  const versions = imageVersions(owner);
  if (!versions.some(item => item.imageUrl === version.imageUrl)) throw new Error('此版本已不存在');
  const current = currentVersion(owner);
  if (current && !versions.some(item => item.imageUrl === current.imageUrl)) versions.push(current);
  useCanvasStore.getState().updateNodeData(owner.id, { imageUrl: version.imageUrl, previewImageUrl: version.previewImageUrl, thumbnailUrl: null,
    aspectRatio: version.aspectRatio, sourcePrompt: version.sourcePrompt ?? '', imageVersions: versions });
}

/** Removes a historical entry only; other nodes can continue to use the original asset. */
export function removeImageVersion(anchorId: string, target: ImageActionTarget, source: string, resultId?: string) {
  const owner = requireImageTarget(anchorId, target);
  const state = useCanvasStore.getState();
  if (resultId) {
    if (owner.id === resultId) throw new Error('当前版本不能删除');
    const result = generatedImageVersions(anchorId, state.nodes, state.edges).ready.find(item => item.id === resultId);
    const anchor = state.nodes.find(item => item.id === anchorId);
    if (!anchor || result?.data.imageUrl !== source) throw new Error('该版本已更改或断开');
    const hidden = anchor.data.hiddenImageVersionIds;
    state.updateNodeData(anchorId, { hiddenImageVersionIds: [...(Array.isArray(hidden) ? hidden : []), resultId] });
    return;
  }
  if (owner.data.imageUrl === source) throw new Error('当前版本不能删除');
  const versions = imageVersions(owner);
  if (!versions.some(item => item.imageUrl === source)) throw new Error('该版本已移除');
  const generated = owner.data.mediaVersions;
  state.updateNodeData(owner.id, { imageVersions: versions.filter(item => item.imageUrl !== source),
    ...(Array.isArray(generated) ? { mediaVersions: generated.filter(item => item?.url !== source) } : {}) });
}

export function createReversePromptDraft(anchorId: string, target: ImageActionTarget) {
  const source = requireImageTarget(anchorId, target);
  const state = useCanvasStore.getState();
  const [instructionsAt, resultAt] = state.findNodePositions(source.id, 2, 400, 260);
  const instruction = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.textAnnotation, instructionsAt, {
    displayName: '反推提示词说明',
    content: '仔细观察参考图片，描述主体、构图、镜头、光线、材质、色彩及风格，整理为一段可用于重现画面的中文生图提示词。',
  });
  const model = buildChatModelCatalog(getChannelCatalogProviders()).find(entry => entry.usable && entry.supportsMultimodal);
  const generator = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiText, resultAt, {
    displayName: '反推图片提示词', prompt: '根据相连的图片和说明反推提示词。', ...(model ? { model: model.id, providerId: model.providerId } : {}),
  });
  const edges = [source, instruction].map(node => ({ id: crypto.randomUUID(), source: node.id, target: generator.id, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' }));
  const revision = state.commitGraphTransaction({ expectedRevision: state.revision, nodes: [...state.nodes.map(node => node.selected ? { ...node, selected: false } : node), instruction, { ...generator, selected: true }], edges: [...state.edges, ...edges], selectedNodeId: generator.id });
  if (revision === null) throw new Error('画布已发生变化，请重试。');
}

export function setImageNodeLocked(nodeId: string, locked: boolean) {
  const state = useCanvasStore.getState();
  state.commitGraphTransaction({ expectedRevision: state.revision, nodes: state.nodes.map(node => node.id === nodeId ? { ...node, draggable: !locked, data: { ...node.data, imagePositionLocked: locked } } : node), edges: state.edges, selectedNodeId: state.selectedNodeId });
}
