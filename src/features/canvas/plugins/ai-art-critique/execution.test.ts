import { beforeEach, expect, it, vi } from 'vitest';
import type { ArtCritiquePipelineOptions } from './source/pipeline';
import type { ArtCritiqueNodeState } from './source/contracts';
import type { GenerationHistoryRecord } from '@/features/library/history/history';
const harness = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const target = { id: 'review', data: { enabled: true, pluginModelId: 'custom:vision:test' } as Record<string, unknown> };
  const state = { nodes: [target], edges: [{ source: 'input', target: 'review' }], updateNodeData(_id: string, patch: Record<string, unknown>) { target.data = { ...target.data, ...patch }; listeners.forEach(fn => fn()); } };
  return { state, target, listeners, pipeline: vi.fn(), request: vi.fn(), record: vi.fn(), update: vi.fn(), initialize: vi.fn(), records: [] as GenerationHistoryRecord[], source: { id: 'input', type: 'image', title: 'test', metadata: { storageKey: 'asset:original' } } };
});
vi.mock('@/stores/canvasStore', () => ({ useCanvasStore: { getState: () => harness.state, subscribe: (fn: () => void) => { harness.listeners.add(fn); return () => harness.listeners.delete(fn); } } }));
vi.mock('@/stores/projectStore', () => ({ useProjectStore: { getState: () => ({ currentProjectId: 'project' }), subscribe: () => () => {} } }));
vi.mock('@/features/library/history/historyStore', () => ({ useGenerationHistoryStore: { getState: () => ({ record: harness.record, update: harness.update, initialize: harness.initialize, records: harness.records }) } }));
vi.mock('@/features/canvas/application/chatModelCatalog', () => ({ buildChatModelCatalog: () => [{ id: 'custom:vision:test', modelLabel: 'Vision', usable: true, supportsMultimodal: true, supportsTools: true }] }));
vi.mock('@/features/channels/application/channelCatalog', () => ({ getChannelCatalogProviders: () => [] }));
vi.mock('../shared/graph', () => ({ pluginInputs: () => [harness.source] }));
vi.mock('../shared/media', () => ({ pluginOriginalDataUrl: async () => 'data:image/png;base64,cGl4ZWw=' }));
vi.mock('./hostText', () => ({ requestToolResponse: harness.request }));
vi.mock('./source/pipeline', () => ({ runArtCritiquePipeline: harness.pipeline }));
import '../definitions';
import { cancelArtCritique, runArtCritique } from './execution';
import { setPluginEnabled } from '../registry';
import { ChannelRequestFailure } from '@/features/channels/domain/errors';
const stage = { config: { textModel: 'custom:vision:test' }, messages: [], toolName: 'review', tool: { type: 'function' as const, function: { name: 'review', description: 'Review', parameters: {} } } };
const report = { schemaVersion: 1, sourceFingerprint: 'test', summary: 'test', strengths: [], issues: [], createdAt: 'today' };
const state = () => harness.target.data.artCritique as ArtCritiqueNodeState;
beforeEach(() => {
  harness.target.data = { enabled: true, pluginModelId: 'custom:vision:test' };
  harness.request.mockReset().mockResolvedValue({ content: '{}', toolCalls: [] }); harness.record.mockReset().mockResolvedValue(undefined); harness.update.mockReset().mockResolvedValue(undefined);
  harness.initialize.mockReset().mockResolvedValue(undefined); harness.records = [];
  harness.pipeline.mockReset().mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { await options.requestStage!(stage); throw new Error('later-stage-failed'); });
});
it('records ownership and resumes completed stages without another provider request', async () => {
  await runArtCritique('review'); expect(state().status).toBe('failed'); expect(harness.request).toHaveBeenCalledOnce();
  expect(harness.record).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project', nodeId: 'review', modelRef: 'custom:vision:test' }));
  harness.pipeline.mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { await options.requestStage!(stage); return report; });
  await runArtCritique('review', true);
  expect(harness.request).toHaveBeenCalledOnce(); expect(state().status).toBe('completed');
});
it('cancellation marks a submitted request unknown and never auto-retries it on resume', async () => {
  let submitted!: () => void; const ready = new Promise<void>(resolve => { submitted = resolve; });
  harness.request.mockImplementation((_config, _messages, _tools, _choice, _unused, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => { submitted(); options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }); }));
  const pending = runArtCritique('review'); await ready; cancelArtCritique('review'); await pending;
  expect(state().stageReceipts?.review.status).toBe('unknown'); expect(harness.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'unknown' }));
  await runArtCritique('review', true); expect(harness.request).toHaveBeenCalledOnce(); expect(state().errorMessage).toContain('结果未知');
});
it('disabling a plugin retains the submitted stage as unknown and enabling does not resubmit it', async () => {
  let submitted!: () => void; const ready = new Promise<void>(resolve => { submitted = resolve; });
  harness.request.mockImplementation((_config, _messages, _tools, _choice, _unused, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => { submitted(); options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }); }));
  const pending = runArtCritique('review'); await ready;
  try {
    setPluginEnabled('ai-art-critique', false);
    await pending;
    expect(state().stageReceipts?.review.status).toBe('unknown');
    expect(harness.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'unknown' }));
  } finally { setPluginEnabled('ai-art-critique', true); }
  expect(harness.request).toHaveBeenCalledOnce();
  await expect(runArtCritique('review')).rejects.toThrow('结果未知');
});
it('rejects resume after changing the selected model', async () => {
  await runArtCritique('review'); state().lastRunModel = 'another-model';
  await expect(runArtCritique('review', true)).rejects.toThrow('输入或模型已变化'); expect(harness.request).toHaveBeenCalledOnce();
});
it.each([new TypeError('Failed to fetch'), new Error('Request timed out'), new ChannelRequestFailure({ category: 'network', message: '提交结果未知', retryable: false })])('retains ambiguous stage failures and blocks resume and fresh duplicate submission: %s', async error => {
  harness.request.mockRejectedValueOnce(error);
  await runArtCritique('review');
  expect(state().stageReceipts?.review.status).toBe('unknown');
  expect(state().errorMessage).toContain('结果未知');
  expect(harness.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'unknown' }));
  await runArtCritique('review', true);
  await expect(runArtCritique('review')).rejects.toThrow('结果未知');
  expect(harness.request).toHaveBeenCalledOnce();
});
it('allows retry when the host proves a transport failure happened before sending', async () => {
  harness.request.mockRejectedValueOnce(new ChannelRequestFailure({ category: 'network', message: '连接失败', retryable: true }));
  await runArtCritique('review');
  expect(state().stageReceipts?.review.status).toBe('failed');
  await runArtCritique('review', true);
  expect(harness.request).toHaveBeenCalledTimes(2);
});
it('recovers a persisted successful stage after a node receipt save was interrupted', async () => {
  await runArtCritique('review');
  const recorded = harness.record.mock.calls[0][0] as GenerationHistoryRecord;
  harness.records = [{ ...recorded, status: 'succeeded', outputs: [{ kind: 'text', source: JSON.stringify({ content: '{}', toolCalls: [] }) }] }];
  state().stageReceipts!.review = { ...state().stageReceipts!.review, status: 'unknown', response: undefined };
  harness.pipeline.mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { await options.requestStage!(stage); return report; });
  await runArtCritique('review', true);
  expect(harness.initialize).toHaveBeenCalledOnce();
  expect(harness.request).toHaveBeenCalledOnce();
  expect(state().status).toBe('completed');
  expect(state().stageReceipts?.review.status).toBe('succeeded');
});
it('stopping while the history intent is saving does not claim a request was submitted', async () => {
  harness.record.mockImplementationOnce(async () => { cancelArtCritique('review'); });
  await runArtCritique('review');
  expect(harness.request).not.toHaveBeenCalled();
  expect(state().stageReceipts?.review.status).toBe('failed');
  expect(state().errorMessage).toBe('分析已停止');
  await runArtCritique('review', true);
  expect(harness.request).toHaveBeenCalledOnce();
});
it('a failed intent write blocks submission and remains retryable', async () => {
  harness.record.mockRejectedValueOnce(new Error('storage failed'));
  await runArtCritique('review');
  expect(harness.request).not.toHaveBeenCalled();
  expect(harness.update).not.toHaveBeenCalled();
  expect(state().stageReceipts?.review.status).toBe('failed');
  await runArtCritique('review', true);
  expect(harness.request).toHaveBeenCalledOnce();
});
it('rejects a duplicate stage in one pipeline invocation', async () => {
  harness.pipeline.mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { await options.requestStage!(stage); await options.requestStage!(stage); return report; });
  await runArtCritique('review');
  expect(harness.request).toHaveBeenCalledOnce();
  expect(state().errorMessage).toContain('阶段重复');
});
it('retains the source nine-stage maximum even if a pipeline attempts more calls', async () => {
  harness.pipeline.mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { for (let index = 0; index < 10; index++) await options.requestStage!({ ...stage, toolName: `stage-${index}` }); return report; });
  await runArtCritique('review');
  expect(harness.request).toHaveBeenCalledTimes(9);
  expect(state().errorMessage).toContain('调用上限');
});
it('does not silently submit a changed stage request while resuming the same run', async () => {
  await runArtCritique('review');
  harness.pipeline.mockImplementation(async (_config, _input, options: ArtCritiquePipelineOptions) => { await options.requestStage!({ ...stage, messages: [{ role: 'user', content: 'changed' }] }); return report; });
  await runArtCritique('review', true);
  expect(harness.request).toHaveBeenCalledOnce();
  expect(state().errorMessage).toContain('请求已变化');
});
