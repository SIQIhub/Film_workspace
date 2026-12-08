import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useGenerationHistoryStore } from '@/features/library/history/historyStore';
import { buildChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { ChannelRequestFailure, classifyTransportError } from '@/features/channels/domain/errors';
import { pluginInputs } from '../shared/graph';
import { pluginOriginalDataUrl } from '../shared/media';
import { isPluginEnabled, subscribePluginRegistry, assertPluginPermissions } from '../registry';
import type { CanvasPluginNodeData } from '../types';
import { requestToolResponse } from './hostText';
import { recoverArtCritiqueStage } from './stageRecovery';
import { runArtCritiquePipeline } from './source/pipeline';
import { artCritiqueSourceFingerprint, createDefaultArtCritiqueState, type ArtCritiqueNodeState } from './source/contracts';

function stageResultIsUncertain(error: unknown): boolean {
  if (error instanceof ChannelRequestFailure) {
    if (error.category === 'network' || error.category === 'timeout') return !error.retryable;
    return error.status === 408 || (error.status !== undefined && error.status >= 500);
  }
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/结果未知|chat 操作必须返回同步文本结果|\b50[234]\b/i.test(message)) return true;
  return /abort|timeout|timed.?out|network|failed to fetch|load failed|socket|econn|connection.*(?:closed|reset|lost)|超时|网络|连接.*(?:断|失败|关闭)/i.test(message)
    && !classifyTransportError(error).beforeSend;
}

const active = new Map<string, AbortController>();
// Source art-critique-execution.ts bounds the nine named pipeline stages independently of the UI.
export const ART_CRITIQUE_MAX_MODEL_CALLS = 9;
export const isArtCritiqueRunning = (id: string) => active.has(id);
export function cancelArtCritique(id: string) { active.get(id)?.abort(); }
export function fingerprintStage(value: unknown): string {
  const source = JSON.stringify(value); let hash = 2166136261;
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return `${source.length}:${(hash >>> 0).toString(16)}`;
}
export async function runArtCritique(id: string, resume = false): Promise<void> {
  if (active.has(id)) return;
  assertPluginPermissions('ai-art-critique', ['canvas.read', 'canvas.write', 'media.read', 'ai.text']);
  const initial = useCanvasStore.getState(); const node = initial.nodes.find(item => item.id === id);
  const data = node?.data as CanvasPluginNodeData | undefined;
  if (!data || data.enabled === false || data.pluginEnabled === false || !isPluginEnabled('ai-art-critique')) throw new Error('审美插件或节点未启用');
  const modelId = data.pluginModelId || '';
  const model = buildChatModelCatalog(getChannelCatalogProviders()).find(item => item.id === modelId);
  if (!model?.usable || !model.supportsMultimodal || !model.supportsTools) throw new Error('请选择已配置且支持图片理解和工具调用的文本模型');
  const inputs = pluginInputs(id, initial.nodes, initial.edges);
  const connected = new Set(initial.edges.filter(edge => edge.target === id && edge.data?.provenance !== 'generationResult').map(edge => edge.source));
  if (inputs.length !== 1 || connected.size !== 1 || inputs[0].type !== 'image') throw new Error('审美批改需要一个可读图片原件');
  const input = inputs[0]; const fingerprint = artCritiqueSourceFingerprint(input);
  const state = data.artCritique ?? createDefaultArtCritiqueState();
  if (resume && (state.sourceFingerprint !== fingerprint || state.lastRunModel !== modelId || !state.lastRunId)) throw new Error('输入或模型已变化，请重新分析');
  if (!resume && state.sourceFingerprint === fingerprint && state.lastRunModel === modelId
    && Object.values(state.stageReceipts ?? {}).some(receipt => receipt.status === 'running' || receipt.status === 'unknown')) {
    throw new Error('上次分析仍有结果未知的请求，请先核对任务记录，不能重复提交相同输入');
  }
  const runId = resume ? state.lastRunId! : crypto.randomUUID();
  const projectId = useProjectStore.getState().currentProjectId;
  const controller = new AbortController(); active.set(id, controller);
  const receipts = resume ? { ...state.stageReceipts } : {};
  const calledStages = new Set<string>();
  const current = () => {
    if (useProjectStore.getState().currentProjectId !== projectId) return undefined;
    const canvas = useCanvasStore.getState(); const target = canvas.nodes.find(item => item.id === id);
    const latest = (target?.data as CanvasPluginNodeData | undefined)?.artCritique;
    return latest?.lastRunId === runId && target ? { canvas, target, latest } : undefined;
  };
  const update = (patch: Partial<ArtCritiqueNodeState>) => {
    const owned = current();
    if (owned) owned.canvas.updateNodeData(id, { artCritique: { ...owned.latest, ...patch, updatedAt: new Date().toISOString() } });
  };
  initial.updateNodeData(id, { artCritique: { ...state, schemaVersion: 1, status: 'running', analysisStage: 'preparing', sourceNodeId: input.id, sourceFingerprint: fingerprint, lastRunId: runId, lastRunModel: modelId, stageReceipts: receipts, stageTaskIds: resume ? state.stageTaskIds : {}, errorCode: undefined, errorMessage: undefined } });
  const check = () => {
    const owned = current(); const incoming = owned ? pluginInputs(id, owned.canvas.nodes, owned.canvas.edges) : [];
    const connectedCount = owned ? new Set(owned.canvas.edges.filter(edge => edge.target === id && edge.data?.provenance !== 'generationResult').map(edge => edge.source)).size : 0;
    if (!owned || !isPluginEnabled('ai-art-critique') || connectedCount !== 1 || owned.target.data.enabled === false || owned.target.data.pluginEnabled === false || owned.target.data.pluginModelId !== modelId || incoming.length !== 1 || artCritiqueSourceFingerprint(incoming[0]) !== fingerprint) controller.abort();
  };
  const stopCanvas = useCanvasStore.subscribe(check); const stopProject = useProjectStore.subscribe(check);
  const stopRegistry = subscribePluginRegistry(check);
  try {
    const dataUrl = await pluginOriginalDataUrl(input.metadata!.storageKey!, controller.signal);
    check(); controller.signal.throwIfAborted();
    const report = await runArtCritiquePipeline({ textModel: modelId }, { dataUrl, title: input.title || '图片', sourceFingerprint: fingerprint }, {
      signal: controller.signal,
      onStage: analysisStage => { check(); if (!controller.signal.aborted) update({ analysisStage }); },
      onDraftReport: report => { check(); if (!controller.signal.aborted) update({ report }); },
      requestStage: async stage => {
        check(); controller.signal.throwIfAborted();
        if (calledStages.has(stage.toolName) || calledStages.size >= ART_CRITIQUE_MAX_MODEL_CALLS) throw new Error('审美分析阶段重复或超出调用上限');
        calledStages.add(stage.toolName);
        const requestFingerprint = fingerprintStage([modelId, fingerprint, stage.messages, stage.tool]);
        const previous = receipts[stage.toolName];
        const publishReceipts = () => update({ stageReceipts: { ...receipts }, stageTaskIds: Object.fromEntries(Object.entries(receipts).map(([key, receipt]) => [key, receipt.historyId])) });
        if (resume && previous && previous.requestFingerprint !== requestFingerprint) throw new Error('该分析阶段的请求已变化，请开始新的分析');
        if (previous?.status === 'succeeded' && previous.requestFingerprint === requestFingerprint && previous.response) return previous.response;
        if (resume && previous && ['running', 'unknown'].includes(previous.status)) {
          await useGenerationHistoryStore.getState().initialize();
          check(); controller.signal.throwIfAborted();
          const recovered = recoverArtCritiqueStage(useGenerationHistoryStore.getState().records, { historyId: previous.historyId, projectId, nodeId: id, runId, modelId, stage: stage.toolName, sourceFingerprint: fingerprint, requestFingerprint });
          if (recovered) {
            receipts[stage.toolName] = { ...previous, status: 'succeeded', response: recovered, error: undefined };
            publishReceipts();
            return recovered;
          }
        }
        // A submitted request with no result is not silently billed again during recovery.
        if (resume && previous && ['running', 'unknown'].includes(previous.status)) throw new Error('上次请求结果未知，请确认后重新分析');
        const historyId = `art-critique:${runId}:${stage.toolName}:${crypto.randomUUID()}`;
        receipts[stage.toolName] = { requestFingerprint, status: 'running', historyId };
        let submitted = false;
        let recorded = false;
        try {
          await useGenerationHistoryStore.getState().record({ id: historyId, createdAt: Date.now(), surface: 'canvas', projectId: projectId ?? undefined, nodeId: id, modelRef: modelId, prompt: stage.tool.function.description, params: { kind: 'chat', pluginId: 'ai-art-critique', runId, stage: stage.toolName, sourceFingerprint: fingerprint, requestFingerprint }, references: [{ id: input.id, kind: 'image', source: input.metadata!.storageKey!, name: input.title }], status: 'running', outputs: [] });
          recorded = true;
          publishReceipts();
          check(); controller.signal.throwIfAborted();
          submitted = true;
          const response = await requestToolResponse(stage.config, stage.messages, [stage.tool], { type: 'function', name: stage.toolName }, undefined, { signal: controller.signal });
          receipts[stage.toolName] = { requestFingerprint, status: 'succeeded', response, historyId };
          try { await useGenerationHistoryStore.getState().update({ id: historyId, status: 'succeeded', outputs: [{ kind: 'text', source: JSON.stringify(response) }] }); }
          finally { publishReceipts(); }
          check(); controller.signal.throwIfAborted(); return response;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (receipts[stage.toolName]?.status !== 'succeeded') {
            const uncertain = submitted && (controller.signal.aborted || stageResultIsUncertain(error));
            const receiptError = uncertain ? `请求结果未知，请先核对任务记录，不能重复提交。${message}` : message;
            receipts[stage.toolName] = { requestFingerprint, status: uncertain ? 'unknown' : 'failed', error: receiptError, historyId };
            try { if (recorded) await useGenerationHistoryStore.getState().update({ id: historyId, status: uncertain ? 'unknown' : 'failed', outputs: [], error: receiptError }); }
            finally { publishReceipts(); }
            if (uncertain) throw new Error(receiptError);
          }
          throw error;
        }
      },
    });
    check(); controller.signal.throwIfAborted();
    update({ status: 'completed', analysisStage: 'completed', report: { ...report, modelLabel: model.modelLabel }, errorCode: undefined, errorMessage: undefined });
  } catch (error) {
    const unresolved = Object.values(receipts).some(receipt => receipt.status === 'running' || receipt.status === 'unknown');
    update({ status: 'failed', analysisStage: 'failed', errorCode: controller.signal.aborted ? 'aborted' : 'review_failed', errorMessage: controller.signal.aborted ? unresolved ? '已停止等待；已提交请求的远端结果可能仍未知' : '分析已停止' : error instanceof Error ? error.message : String(error) });
  } finally { stopCanvas(); stopProject(); stopRegistry(); if (active.get(id) === controller) active.delete(id); }
}
