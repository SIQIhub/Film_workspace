import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { externalizeAssetMedia } from '@/features/assets/application/assetMediaStorage';
import { prepareCharacterReferencesForGeneration } from '@/features/characters/application/characterGraphReferences';
import { CANVAS_NODE_TYPES, type ImageEditNodeData, type CanvasNode, type CanvasEdge } from '../../domain/canvasNodes';
import { resolveActiveModelForPanel } from '../../application/resolveActiveModelForPanel';
import { assembleImageInputRequest } from '../../application/generation/imageRequest';
import { submitNodeGeneration } from '../../application/generation';
import { classifyGenerationFailure } from '../../application/generationErrorReport';
import type { ImageGenerationPlan } from '../../application/generation/types';
import { collectInputReferences, type GraphReferenceItem } from '../../application/graphReferenceResolver';
import { getChannelJob, recoverChannelJob, waitForChannelJob } from '@/features/channels/runtime/channelExecution';
import { mediaKitParams } from '@/features/mediakit/catalog';
import type { VideoBatchSnapshot } from './types';
import { prepareMediaKitJob, requireMediaKitTarget, resolveMediaKitTarget, submitMediaKitCanvas } from '@/features/mediakit/execution';
import { isBatchVideoOperation, mediaKitRowInputs } from './mediaKitBatch';
import type { BatchVideoOperation, CanvasBatchTableData, CanvasBatchRow } from './types';
import { batchData, sourceBatchNode } from './hostGraph';
import { batchGenerationRows, batchPromptForRow, batchReferenceColumns } from './canvas-batch-table';
import { batchRowInputSignature } from './canvas-batch-references';
import type { BatchInputSnapshot, CanvasGenerationBatch, CanvasGenerationBatchItem } from './types';

const active = new Set<string>();
const pending = new Set<string>();
const submitting = new Set<string>();
export const BATCH_ACTIVE_TASK_LIMIT = 10;
type FrozenSnapshot = BatchInputSnapshot;
const key = (projectId: string, nodeId: string) => `${projectId}:${nodeId}`;
const attemptKey = (projectId: string, batchId: string, item: CanvasGenerationBatchItem) => `${projectId}:${batchId}:${item.id}:${item.retryCount}`;
const running = (item: CanvasGenerationBatchItem) => ['submitting', 'queued', 'running'].includes(item.status);
const busy = (item: CanvasGenerationBatchItem) => item.status === 'waiting' || running(item);
const uncertainSubmission = (message: string) => /结果未知|可能已|uncertain|unknown|timeout|timed.?out|network|failed to fetch|load failed|connection.*(?:closed|reset|lost)|socket|超时|网络/i.test(message);

function updateBatch(projectId: string, nodeId: string, batchId: string, apply: (batch: CanvasGenerationBatch) => CanvasGenerationBatch) {
  if (useProjectStore.getState().currentProjectId !== projectId) return;
  const state = useCanvasStore.getState(), data = batchData(state.nodes.find(node => node.id === nodeId));
  if (!data) return;
  state.updateNodeData(nodeId, { generationBatches: data.generationBatches?.map(batch => batch.id === batchId && batch.projectId === projectId ? { ...apply(batch), updatedAt: new Date().toISOString() } : batch) });
}

function frozenInput(node: CanvasNode, rowId: string, nodes: CanvasNode[], edges: CanvasEdge[]): FrozenSnapshot {
  const data = batchData(node)!;
  const table = data.batchTable, row = table.rows.find(item => item.id === rowId)!;
  const refs: GraphReferenceItem[] = [];
  const imageColumns = batchReferenceColumns(table);
  row.inputNodeIds.forEach((source, index) => {
    if (!source) return;
    const reference = collectInputReferences(node.id, nodes, [...edges.filter(edge => edge.target !== node.id), { id: `snapshot:${index}`, source, target: node.id }]).find(ref => ref.kind === 'image');
    if (!reference?.imageUrl) throw new Error(`任务参考图 ${index + 1} 的原图不可用`);
    refs.push({ ...reference, label: `参考图${index + 1}`, token: `@参考图${index + 1}`, sourceSlotId: imageColumns[index]?.id } as GraphReferenceItem);
  });
  (row.textNodeIds || []).forEach((source, index) => {
    if (!source) return;
    const references = collectInputReferences(node.id, nodes, [...edges.filter(edge => edge.target !== node.id), { id: `text:${index}`, source, target: node.id }]);
    if (!references.some(ref => ref.kind === 'text' && ref.content?.trim())) throw new Error(`文字参考 ${index + 1} 不可用`);
    for (const reference of references) {
      if (!reference.characterId && reference.kind !== 'text') continue;
      // Character media and identity are frozen together. Image requests consume only
      // image/text; a voice binding or sample remains in the snapshot, never as an image.
      if (reference.characterId && refs.some(ref => ref.kind === reference.kind && ref.sourceNodeId === reference.sourceNodeId && ref.sourceItemId === reference.sourceItemId)) continue;
      refs.push(reference);
    }
  });
  const storyboard = table.storyboardRows?.find((entry) => entry && typeof entry === 'object' && (entry as { id?: string }).id === row.id) as
    | { imageGenerationPrompt?: string; imagePromptTemplateVariables?: Record<string, string> }
    | undefined;
  const vars = storyboard?.imagePromptTemplateVariables;
  const cellText = (table.textColumns || []).flatMap(column => row.cells?.[column.id]?.trim() ? [`${column.label}：${row.cells[column.id].trim()}`] : []).join('\n');
  const prompt = [storyboard?.imageGenerationPrompt?.trim() || batchPromptForRow(table, row), cellText].filter(Boolean).join('\n');
  const ratio = (typeof vars?.aspectRatio === 'string' && vars.aspectRatio) || data.modelConfig?.ratio || 'auto';
  const entryId = (typeof vars?.modelId === 'string' && vars.modelId) || data.modelConfig?.entryId;
  const extraParams = {
    ...(data.modelConfig?.extraParams || {}),
    ...(typeof vars?.resolution === 'string' && vars.resolution ? { resolutionType: vars.resolution } : {}),
  };
  return structuredClone({ data: {
    imageUrl: null, aspectRatio: ratio, prompt,
    modelConfig: entryId ? { entryId, ratio, extraParams } : data.modelConfig,
    channelModeId: data.channelModeId,
    cameraControl: data.cameraControl, extraParams,
  } as ImageEditNodeData, references: refs, operation: table.operation,
    signature: batchRowInputSignature(table, row, new Map(nodes.map(node => [node.id, sourceBatchNode(node, nodes, edges)]))) });
}

function videoSignature({tool, values, target, extra}: Omit<VideoBatchSnapshot, 'input'>) {
  const params = mediaKitParams(tool, values, {source:target.original, ...(extra ? {[extra.media]:extra.original} : {})});
  delete params.client_token;
  return JSON.stringify([tool, target.projectId, target.sourceId, extra?.sourceId, params], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}

function videoInputs(tool: BatchVideoOperation, table: CanvasBatchTableData, row: CanvasBatchRow) {
  const ids = mediaKitRowInputs(table, row);
  if (!ids.video) throw new Error('请为每行选择原视频');
  const target = resolveMediaKitTarget(ids.video, 'video');
  const role = tool === 'lip-sync' ? 'audio' : tool === 'face-swap-video' ? 'image' : undefined;
  const extraId = role && ids[role];
  if (role && !extraId) throw new Error(role === 'audio' ? '请为每行选择配音' : '请为每行选择目标人脸图片');
  const extra = role && extraId ? resolveMediaKitTarget(extraId, role) : undefined;
  const values = structuredClone(table.mediaKitValues || {});
  const signature = videoSignature({tool, values, target, extra});
  // Bind execution to the chosen result node, even if the AI card later selects a different version.
  return { tool, target: {...target, anchorId: target.sourceId}, extra: extra && {...extra, anchorId: extra.sourceId}, values, signature };
}

async function prepareVideo(tool: BatchVideoOperation, table: CanvasBatchTableData, row: CanvasBatchRow): Promise<BatchInputSnapshot> {
  const { signature, ...video } = videoInputs(tool, table, row);
  const {target, extra, values} = video;
  const input = await prepareMediaKitJob(tool, values, { source: target.original, ...(extra ? {[extra.media]: extra.original} : {}) });
  return { operation: tool, signature, video: { ...video, input }, references: [], data: { imageUrl: null, aspectRatio: 'auto', prompt: '' } };
}

async function prepare(snapshot: FrozenSnapshot, nodeId: string, rowId: string, batchId: string, itemId?: string, attempt = 0): Promise<ImageGenerationPlan> {
  const assembled = snapshot.request && snapshot.modelEntryId ? {
    resolved: resolveActiveModelForPanel('aiImageNode', { entryId: snapshot.modelEntryId, ratio: snapshot.data.modelConfig?.ratio || 'auto', extraParams: snapshot.data.modelConfig?.extraParams }),
    gatewayPayload: structuredClone(snapshot.request),
  } : await assembleImageInputRequest(structuredClone(snapshot.data), structuredClone(snapshot.references), { count: 1 });
  if (snapshot.modelEntryId && assembled.resolved.entryId !== snapshot.modelEntryId) throw new Error('原任务模型已不可用，不能改用其他模型重试');
  if (!assembled.resolved.usable || assembled.resolved.requiresApiKey && !assembled.resolved.apiKey) throw new Error('原任务模型或凭据不可用');
  return { resolved: assembled.resolved, sourceType: 'imageEdit', resultType: CANVAS_NODE_TYPES.exportImage,
    resultPatch: { batchSourceNodeId: nodeId, batchRowId: rowId, batchInputSignature: snapshot.signature, batchRunId: batchId, batchItemId: itemId, batchAttempt: attempt },
    gatewayPayload: assembled.gatewayPayload };
}

export async function startBatchGeneration(nodeId: string, rowIds?: string[]) {
  const projectId = useProjectStore.getState().currentProjectId;
  const state = useCanvasStore.getState(), node = state.nodes.find(node => node.id === nodeId), data = batchData(node);
  if (!projectId || !node || !data) throw new Error('请先打开画布');
  if (node.draggable === false || node.data.enabled === false) throw new Error('节点已锁定或停用');
  const runKey = key(projectId, nodeId);
  if (pending.has(runKey) || data.generationBatches?.some(batch => batch.projectId === projectId && batch.items.some(busy))) throw new Error('此表格还有未完成任务');
  const projected = sourceBatchNode(node, state.nodes, state.edges);
  projected.metadata = { ...projected.metadata, generationBatches: data.generationBatches?.filter(batch => batch.projectId === projectId) };
  const tool = data.batchTable.operation;
  if (tool !== 'try_on' && tool !== 'creative' && !isBatchVideoOperation(tool)) throw new Error('该工具仅支持单次处理');
  const rows = isBatchVideoOperation(tool)
    ? data.batchTable.rows.filter(row => row.enabled && (!rowIds || rowIds.includes(row.id)))
    : batchGenerationRows(projected, state.nodes.map(candidate => sourceBatchNode(candidate, state.nodes, state.edges)), rowIds);
  if (!rows.length || (rowIds && rows.length !== new Set(rowIds).size)) throw new Error('请检查启用状态、提示词及参考图数量');
  pending.add(runKey);
  try {
    const batchId = crypto.randomUUID();
    let snapshots: BatchInputSnapshot[];
    if (isBatchVideoOperation(tool)) {
      snapshots = [];
      for (const row of rows) {
        const snapshot = await prepareVideo(tool, data.batchTable, row);
        if (data.generationBatches?.some(batch => batch.projectId === projectId && batch.items.some(item => item.rowId === row.id && item.costUncertain && (item.inputSnapshot?.video ? videoSignature(item.inputSnapshot.video) : item.inputSnapshot?.signature) === snapshot.signature))) {
          throw new Error('原任务结果尚未确认，请先核对任务记录');
        }
        snapshots.push(snapshot);
      }
    } else {
      const sources = [...new Set(rows.flatMap(row => [...row.inputNodeIds, ...(row.textNodeIds || [])]).filter(Boolean))];
      const referenceEdges = [...state.edges.filter(edge => edge.target !== nodeId), ...sources.map((source, index) => ({ id: `batch-prepare:${index}`, source, target: nodeId }))];
      await prepareCharacterReferencesForGeneration(nodeId, state.nodes, referenceEdges);
      if (useCanvasStore.getState().revision !== state.revision || useProjectStore.getState().currentProjectId !== projectId) throw new Error('准备期间画布已改变，请重新执行');
      snapshots = rows.map(row => frozenInput(node, row.id, state.nodes, state.edges));
      // Validate the whole batch before publishing any task or output placeholder.
      for (let index = 0; index < rows.length; index++) {
        const plan = await prepare(snapshots[index], nodeId, rows[index].id, batchId);
        snapshots[index] = await externalizeAssetMedia({ ...snapshots[index], modelEntryId: plan.resolved.entryId, request: plan.gatewayPayload,
          data: { ...snapshots[index].data, modelConfig: { entryId: plan.resolved.entryId, ratio: plan.resolved.ratio, extraParams: structuredClone(plan.resolved.extraParams) } } });
      }
    }
    const current = useCanvasStore.getState();
    if (current.revision !== state.revision || useProjectStore.getState().currentProjectId !== projectId) throw new Error('准备期间画布已改变，请重新执行');
    const now = new Date().toISOString();
    const batch: CanvasGenerationBatch = { id: batchId, projectId, sourceNodeId: nodeId, mode: isBatchVideoOperation(tool) ? 'batch_video' : 'batch_image', status: 'queued',
      concurrency: Math.max(1, Math.min(10, Math.floor(data.batchTable.concurrency || 1))), createdAt: now, updatedAt: now,
      items: rows.map((row, index) => ({ id: crypto.randomUUID(), rowId: row.id, nodeId: '', status: 'waiting', retryCount: 0, inputSnapshot: snapshots[index] })) };
    const history = [...(data.generationBatches || []), batch];
    const generationBatches = history.filter((entry, index) => index >= history.length - 20 || entry.items.some(item => busy(item) || item.costUncertain));
    const nodes = current.nodes.map(candidate => candidate.id === nodeId ? { ...candidate, data: { ...candidate.data, generationBatches } } : candidate);
    if (current.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges: current.edges, selectedNodeId: current.selectedNodeId }) === null) throw new Error('准备期间画布已改变，请重新执行');
    active.add(runKey);
  } finally { pending.delete(runKey); }
  void pumpBatch(nodeId);
}

/** Source stop semantics: remote submissions keep their receipts and callbacks. */
export function stopBatchGeneration(nodeId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const state = useCanvasStore.getState(), data = batchData(state.nodes.find(node => node.id === nodeId));
  if (!data || !projectId) return;
  state.updateNodeData(nodeId, { generationBatches: data.generationBatches?.map(batch => batch.projectId !== projectId ? batch : ({ ...batch,
    items: batch.items.map(item => item.status === 'waiting' && !item.taskId && !state.nodes.find(output => output.id === item.nodeId)?.data.generationJobId ? { ...item, status: 'cancelled' } : item), updatedAt: new Date().toISOString() })) });
}

export function retryBatchItem(nodeId: string, batchId: string, itemId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const node = useCanvasStore.getState().nodes.find(node => node.id === nodeId), data = batchData(node);
  const item = data?.generationBatches?.find(batch => batch.id === batchId)?.items.find(item => item.id === itemId);
  if (!projectId || !item || item.status !== 'failed' || !item.inputSnapshot) throw new Error('此任务不能重试');
  if (node?.data.enabled === false || node?.draggable === false) throw new Error('节点已锁定或停用');
  if (data?.generationBatches?.find(batch => batch.id === batchId)?.projectId !== projectId) throw new Error('任务不属于当前项目');
  if (!data?.batchTable.rows.some(row => row.id === item.rowId)) throw new Error('原任务行已删除');
  if (item.costUncertain) throw new Error('提交结果未知，请先在任务记录中核对，不能重复提交');
  const batch = data!.generationBatches!.find(batch => batch.id === batchId)!;
  const output = outputFor(batch, item, useCanvasStore.getState().nodes);
  if (batch.mode === 'batch_video' && item.taskId) {
    const receipt = getChannelJob(item.taskId);
    const status = receipt.status === 'not_found' ? output?.data.generationJobState : receipt.status;
    if (status !== 'failed' || receipt.resumable || output?.data.generationSafeRecoveryAvailable) throw new Error('请在任务记录中核对原提交，不能重复提交');
  }
  if (classifyGenerationFailure(output?.data.generationFailure).moderation || /审核|safety|moderation|content.?policy/i.test(item.errorDetails || '')) throw new Error('原输入未通过内容审核，请修改本行后重新生成');
  const snapshot = structuredClone(item.inputSnapshot);
  if (snapshot.video) snapshot.video.input.params = { ...snapshot.video.input.params, client_token: crypto.randomUUID() };
  updateBatch(projectId, nodeId, batchId, batch => ({ ...batch, status: 'queued', items: batch.items.map(entry => entry.id === itemId ? { ...entry, inputSnapshot: snapshot, nodeId: '', taskId: undefined, status: 'waiting', retryCount: entry.retryCount + 1, errorDetails: undefined, costUncertain: false } : entry) }));
  active.add(key(projectId, nodeId));
  void pumpBatch(nodeId);
}

export function resumeBatchGeneration(nodeId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  if (!projectId) return;
  active.add(key(projectId, nodeId));
  void pumpBatch(nodeId);
}

function outputFor(batch: CanvasGenerationBatch, item: CanvasGenerationBatchItem, nodes: CanvasNode[]) {
  const owns = (node: CanvasNode) => node.data.batchSourceNodeId === batch.sourceNodeId && node.data.batchRunId === batch.id && node.data.batchRowId === item.rowId
    && (node.data.batchItemId === item.id && node.data.batchAttempt === item.retryCount || !node.data.batchItemId && node.id === item.nodeId);
  const exact = nodes.find(node => node.id === item.nodeId && owns(node));
  if (exact) return exact;
  const matches = nodes.filter(owns);
  return matches.length === 1 ? matches[0] : undefined;
}
function batchStatus(items: CanvasGenerationBatchItem[]): CanvasGenerationBatch['status'] {
  return items.some(busy) ? 'running' : items.some(item => item.status === 'failed') ? 'partial_failed' : items.every(item => item.status === 'cancelled') ? 'cancelled' : 'completed';
}
function currentItem(projectId: string, nodeId: string, batchId: string, itemId: string, attempt: number) {
  if (useProjectStore.getState().currentProjectId !== projectId) return undefined;
  const canvas = useCanvasStore.getState(), node = canvas.nodes.find(node => node.id === nodeId), data = batchData(node);
  const batch = data?.generationBatches?.find(batch => batch.id === batchId && batch.projectId === projectId);
  const item = batch?.items.find(item => item.id === itemId && item.retryCount === attempt);
  return data && batch && item ? { canvas, node: node!, data, batch, item } : undefined;
}
export async function recoverDetachedBatchJob(projectId: string, tableId: string, batchId: string, item: CanvasGenerationBatchItem) {
  const owner = currentItem(projectId, tableId, batchId, item.id, item.retryCount);
  const jobId = owner?.item.taskId;
  if (!owner || owner.batch.mode !== 'batch_video' || !jobId || jobId !== item.taskId || !owner.item.costUncertain
    || outputFor(owner.batch, owner.item, owner.canvas.nodes)) throw new Error('原任务或画布已改变，请重新查看任务记录');
  try {
    const receipt = await recoverChannelJob(jobId);
    const result = ['succeeded','failed','canceled'].includes(receipt.status) ? receipt : await waitForChannelJob(jobId);
    if (result.status !== 'succeeded') throw new Error(result.error || '原任务尚未取回');
  } finally {
    if (currentItem(projectId, tableId, batchId, item.id, item.retryCount)?.item.taskId === jobId) refreshBatchResults(tableId);
  }
}

export function refreshBatchResults(nodeId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const state = useCanvasStore.getState(), data = batchData(state.nodes.find(node => node.id === nodeId));
  if (!projectId || !data?.generationBatches) return;
  let changed = false;
  const results: { id: string; signature: string }[] = [];
  const generationBatches = data.generationBatches.map(batch => {
    if (batch.projectId !== projectId) return batch;
    const items = batch.items.map(item => {
      // An uncertain receipt may later be reconciled by the host job poller.
      // Observe that same attempt without submitting a replacement request.
      if (!busy(item) && !(item.status === 'failed' && item.costUncertain)) return item;
      const output = outputFor(batch, item, state.nodes);
      const inFlight = submitting.has(attemptKey(projectId, batch.id, item));
      const jobId = typeof output?.data.generationJobId === 'string' ? output.data.generationJobId : item.taskId;
      const job = batch.mode === 'batch_video' && jobId ? getChannelJob(jobId) : undefined;
      const receipt = job?.status !== 'not_found' ? job : undefined;
      if (!output) {
        if (inFlight || item.status === 'waiting' && !item.taskId) return item;
        const remote = receipt?.status;
        const status: CanvasGenerationBatchItem['status'] = remote === 'succeeded' ? 'succeeded' : remote === 'canceled' ? 'cancelled'
          : remote && ['queued','submitting','running','materializing'].includes(remote) ? 'running' : 'failed';
        const costUncertain = !remote || remote === 'unknown' || remote === 'recoverable_wait' || receipt?.resumable === true && remote === 'failed';
        const labels = {succeeded:'已完成',cancelled:'已取消',running:'处理中',failed:remote === 'recoverable_wait' ? '待取回' : costUncertain ? '未确认' : '已失败'};
        const errorDetails = batch.mode === 'batch_video' && jobId
          ? '原任务' + labels[status] + '，画布结果节点缺失' + (receipt?.error ? '：' + receipt.error : '')
          : '原提交结果尚未确认；请核对任务记录，不会自动重新提交';
        if (item.status === status && item.costUncertain === costUncertain && item.errorDetails === errorDetails) return item;
        changed = true;
        return { ...item, status, costUncertain, errorDetails };
      }
      const jobState = receipt?.status ?? output.data.generationJobState;
      const media = batch.mode === 'batch_video' ? output.data.localVideoUrl || output.data.videoUrl : output.data.imageUrl;
      const succeeded = typeof media === 'string' && Boolean(media) && !output.data.isGenerating && !output.data.generationError && (!jobState || jobState === 'succeeded');
      const error = receipt?.error || (typeof output.data.generationError === 'string' ? output.data.generationError : '');
      const unknown = jobState === 'unknown' || jobState === 'not_found' || (jobState === 'failed' && receipt?.resumable === true);
      const patch: Partial<CanvasGenerationBatchItem> = { nodeId: output.id, taskId: jobId };
      if (succeeded) { patch.status = 'succeeded'; patch.costUncertain = false; patch.errorDetails = undefined; if (item.inputSnapshot) results.push({ id: output.id, signature: item.inputSnapshot.signature }); }
      else if (jobState === 'canceled') { patch.status = 'cancelled'; patch.errorDetails = error || undefined; }
      else if (jobState === 'recoverable_wait') { patch.status = 'running'; patch.costUncertain = true; patch.errorDetails = error || '请在任务记录中取回原任务'; }
      else if (unknown) { patch.status = 'failed'; patch.costUncertain = true; patch.errorDetails = error || '任务结果未知，请在任务记录中核对'; }
      else if (jobState === 'succeeded' && error && !output.data.isGenerating) {
        patch.status = 'failed'; patch.costUncertain = true; patch.errorDetails = '原任务已完成，画布发布失败：' + error;
      }
      else if (receipt && ['queued','submitting','running','materializing','succeeded'].includes(receipt.status)) { patch.status = 'running'; patch.costUncertain = false; patch.errorDetails = undefined; }
      else if (error || jobState === 'failed') { patch.status = 'failed'; patch.costUncertain = uncertainSubmission(error); patch.errorDetails = error || '生成失败'; }
      else if (jobId || output.data.isGenerating) patch.status = inFlight ? 'submitting' : 'running';
      else if (!inFlight) { patch.status = 'failed'; patch.costUncertain = true; patch.errorDetails = '提交回执未保存，请在任务记录中核对'; }
      const next = { ...item, ...patch };
      if (JSON.stringify(next) !== JSON.stringify(item)) changed = true;
      return next;
    });
    const status = batchStatus(items);
    if (status !== batch.status) changed = true;
    return { ...batch, items, status };
  });
  if (changed) {
    state.updateNodeData(nodeId, { generationBatches });
    for (const result of results) state.updateNodeData(result.id, { batchResultInputSignature: result.signature });
  }
  void pumpBatch(nodeId);
}
/** Count remote media tasks and claimed batch submissions together, without counting their result node twice. */
function activeTaskCount(nodes: CanvasNode[], projectId: string): number {
  const jobs = new Set<string>(); const representedNodes = new Set<string>();
  for (const node of nodes) {
    if (node.data.isGenerating || ['queued', 'submitting', 'running', 'recoverable_wait', 'materializing'].includes(String(node.data.generationJobState))) {
      jobs.add(typeof node.data.generationJobId === 'string' ? node.data.generationJobId : `node:${node.id}`); representedNodes.add(node.id);
    }
  }
  for (const source of nodes) for (const batch of batchData(source)?.generationBatches || []) for (const item of batch.items) {
    if (batch.projectId === projectId && running(item) && !representedNodes.has(item.nodeId)) jobs.add(item.taskId || `item:${batch.id}:${item.id}:${item.retryCount}`);
  }
  return jobs.size;
}
async function pumpBatch(nodeId: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  if (!projectId) return;
  const runKey = key(projectId, nodeId);
  if (!active.has(runKey) || pending.has(runKey)) return;
  const state = useCanvasStore.getState(), node = state.nodes.find(node => node.id === nodeId), data = batchData(node);
  if (!data || node?.data.enabled === false || node?.draggable === false || activeTaskCount(state.nodes, projectId) >= BATCH_ACTIVE_TASK_LIMIT) return;
  const batch = data.generationBatches?.find(batch => batch.projectId === projectId && batch.items.some(item => item.status === 'waiting' && !item.taskId));
  if (!batch || batch.items.filter(running).length >= (batch.concurrency || 1)) return;
  const item = batch.items.find(item => item.status === 'waiting' && !item.taskId)!;
  if (outputFor(batch, item, state.nodes)) { refreshBatchResults(nodeId); return; }
  if (!data.batchTable.rows.some(row => row.id === item.rowId)) {
    updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id ? { ...entry, status: 'cancelled' } : entry) }));
    void pumpBatch(nodeId); return;
  }
  const attempt = attemptKey(projectId, batch.id, item);
  pending.add(runKey); submitting.add(attempt);
  updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id ? { ...entry, status: 'submitting' } : entry) }));
  let providerInvoked = false;
  try {
    if (!item.inputSnapshot) throw new Error('任务缺少输入快照，请重新生成');
    const video = item.inputSnapshot.video;
    if (batch.mode === 'batch_video') {
      if (!video || !isBatchVideoOperation(video.tool) || video.target.projectId !== projectId) throw new Error('原视频任务快照不可用');
      const verifySource = () => {
        const owner = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount);
        if (!owner || owner.node.draggable === false || owner.node.data.enabled === false || !owner.data.batchTable.rows.some(row => row.id === item.rowId)) throw new Error('原任务行已删除或停用');
        if (video.extra) requireMediaKitTarget(video.extra);
      };
      verifySource();
      await submitMediaKitCanvas(video.target, video.tool, video.values, video.extra ? {[video.extra.media]: video.extra.original} : {}, {
        resultAnchorId: nodeId, preparedInput: video.input, verifySource,
        resultData: { batchSourceNodeId: nodeId, batchRunId: batch.id, batchRowId: item.rowId, batchItemId: item.id, batchAttempt: item.retryCount, batchInputSignature: item.inputSnapshot.signature },
        onCreated: (taskId, resultId) => {
          verifySource();
          updateBatch(projectId, nodeId, batch.id, current => ({...current, items: current.items.map(entry => entry.id === item.id && entry.retryCount === item.retryCount ? {...entry, taskId, nodeId: resultId, status: 'running'} : entry)}));
          const owner = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount)!;
          const table = owner.data.batchTable, row = table.rows.find(entry => entry.id === item.rowId)!;
          let signature: string | undefined;
          try { if (isBatchVideoOperation(table.operation)) signature = videoInputs(table.operation, table, row).signature; } catch { /* Edited or removed input. The receipt remains in batch history. */ }
          if (signature === item.inputSnapshot!.signature) owner.canvas.updateNodeData(nodeId, {batchTable: {...table, rows: table.rows.map(entry => entry.id === row.id ? {...entry, outputNodeId: resultId, generatedInputSignature: signature, inputChanged: false} : entry)}});
          providerInvoked = true;
        },
      });
    } else {
      const operation = item.inputSnapshot.operation;
      if (operation && operation !== 'creative' && operation !== 'try_on') throw new Error('原任务不是批量图片操作');
      const plan = await prepare(item.inputSnapshot, nodeId, item.rowId, batch.id, item.id, item.retryCount);
      const owned = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount);
      if (!owned) return;
      if (owned.node.data.enabled === false || owned.node.draggable === false || !owned.data.batchTable.rows.some(row => row.id === item.rowId)) {
        updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id ? { ...entry, status: 'cancelled' } : entry) })); return;
      }
      providerInvoked = true;
      const outcome = await submitNodeGeneration(nodeId, { count: 1, preparedBatchImage: plan });
      const latest = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount);
      if (!latest) return;
      if (!outcome.ok && outcome.reason === 'busy') {
        updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id ? { ...entry, status: 'waiting' } : entry) })); return;
      }
      const output = outcome.ok ? latest.canvas.nodes.find(node => node.id === outcome.resultNodeIds[0]) : outputFor(batch, item, latest.canvas.nodes);
      updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id && entry.retryCount === item.retryCount ? { ...entry,
        nodeId: output?.id || '', taskId: outcome.ok ? outcome.jobIds[0] : typeof output?.data.generationJobId === 'string' ? output.data.generationJobId : undefined,
        status: outcome.ok ? 'running' : 'failed', costUncertain: !outcome.ok && outcome.reason === 'failed' && uncertainSubmission(outcome.message), errorDetails: outcome.ok ? undefined : outcome.message } : entry) }));
      if (output) {
        const current = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount);
        if (current) current.canvas.updateNodeData(nodeId, { batchTable: { ...current.data.batchTable, rows: current.data.batchTable.rows.map(row => row.id === item.rowId ? { ...row, outputNodeId: output.id, generatedInputSignature: item.inputSnapshot!.signature } : row) } });
      }
    }
  } catch (error) {
    const owned = currentItem(projectId, nodeId, batch.id, item.id, item.retryCount);
    if (owned) updateBatch(projectId, nodeId, batch.id, batch => ({ ...batch, items: batch.items.map(entry => entry.id === item.id && entry.retryCount === item.retryCount ? { ...entry, status: 'failed', costUncertain: providerInvoked, errorDetails: error instanceof Error ? error.message : String(error) } : entry) }));
  } finally { pending.delete(runKey); submitting.delete(attempt); }
  if (useProjectStore.getState().currentProjectId === projectId) { refreshBatchResults(nodeId); void pumpBatch(nodeId); }
}
