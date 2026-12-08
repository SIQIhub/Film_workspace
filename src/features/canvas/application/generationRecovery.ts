import { normalizeGenerationJobResults, type GenerationJobStatus } from '@/commands/ai';
import { useCanvasStore } from '@/stores/canvasStore';
import { recoverCustomProviderJob } from '../infrastructure/providerGateway';
import { DEDICATED_RESULT_NODE_TYPES, isGenerationResultNode, publishGenerationJobResults } from './generation/publishJobResults';
import { prepareEmotionResult } from './generation/prepareEmotionResult';
import { captureGenerationContext } from './generation/canvasMutations';
import { isChannelJobId, waitForChannelJob } from '@/features/channels/runtime/channelExecution';

export interface GenerationRecoveryResult {
  job: GenerationJobStatus;
  nodeIds: string[];
  status: 'succeeded';
  policy: 'poll-download-persist-only';
}

function nodeJobIds(node: ReturnType<typeof useCanvasStore.getState>['nodes'][number]): string[] {
  const data = node.data as Record<string, unknown>;
  return [data.generationJobId || data.generationLastJobId]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim());
}

export async function recoverPersistedGenerationResult(input: {
  jobId: string;
  nodeIds?: string[];
  legacyResultIndexes?: ReadonlyMap<string, number>;
}): Promise<GenerationRecoveryResult> {
  const jobId = input.jobId.trim();
  if (!jobId) throw new Error('安全取回需要有效的 jobId。');
  const requested = input.nodeIds ? new Set(input.nodeIds) : null;
  const linkedNodes = useCanvasStore.getState().nodes.filter((node) => (
    nodeJobIds(node).includes(jobId) && (!requested || requested.has(node.id))
  ));
  if (linkedNodes.length === 0) {
    throw new Error('当前画布没有与该 jobId 关联的结果节点，未执行网络请求。');
  }
  if (requested && linkedNodes.length !== requested.size) {
    throw new Error('请求中的节点与持久任务不匹配，未执行网络请求。');
  }
  const anchor = linkedNodes.find((node) => DEDICATED_RESULT_NODE_TYPES.has(node.type))
    ?? linkedNodes.find(isGenerationResultNode);
  if (!anchor) throw new Error('当前画布没有与该 jobId 关联的结果节点，未执行网络请求。');

  const context = captureGenerationContext(anchor.id);
  const assertOwner = () => {
    const nodes = useCanvasStore.getState().nodes;
    if (!context.isCurrent() || !linkedNodes.every(previous => nodes.some(node => node.id === previous.id
      && node.type === previous.type && nodeJobIds(node).includes(jobId)))) throw new Error('取回期间项目或结果节点已改变，未写入当前画布');
  };
  try {
    let recovered = await recoverCustomProviderJob(jobId);
    assertOwner();
    if (isChannelJobId(jobId) && ['queued', 'submitting', 'running', 'materializing', 'recoverable_wait'].includes(recovered.status)) {
      recovered = await waitForChannelJob(jobId);
      assertOwner();
    }
    const job = await prepareEmotionResult(anchor.id, recovered);
    assertOwner();
    if (job.status !== 'succeeded' || !normalizeGenerationJobResults(job).length) {
      throw new Error(job.error || '已查询上游任务，但结果尚未成功保存到本机。');
    }
    const nodeIds = await publishGenerationJobResults(anchor.id, job, false, { nodes: linkedNodes, legacyResultIndexes: input.legacyResultIndexes });
    return { job, nodeIds, status: 'succeeded', policy: 'poll-download-persist-only' };
  } finally { context.dispose(); }
}
