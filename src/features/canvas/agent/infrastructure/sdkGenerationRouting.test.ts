import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { canvasGenerationFacade } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import type { CanvasCommandExecutionResult } from '@/features/canvas/domain/canvasCommands';
import { useCanvasStore } from '@/stores/canvasStore';
import { cancelCanvasAgentRun, resolveCanvasAgentApproval, runCanvasAgentTurn } from '../application/canvasAgentController';
import { canvasAgentApprovalStore, createApprovalId } from '../application/agentApproval';
import type { AgentGenerationPreferences } from '../application/agentGenerationPreferences';

const projectId = 'generation-routing-fixture';
const model = managedModelFixture({
  id: 'custom:deepseek-channel:deepseek-flash', providerId: 'deepseek-channel', providerLabel: 'DeepSeek',
  modelId: 'deepseek-flash', modelLabel: 'DeepSeek Flash',
});
const target = 'custom:channel-image-fixture-image:gpt-image-2.6';
const originalJob = 'approved-original-job';
let runId: string;
afterEach(() => {
  if (runId) cancelCanvasAgentRun(runId);
  vi.restoreAllMocks();
});

it.each(['生成吧', '你直接帮我提交生成呀'])('preserves the selected DeepSeek dialogue and runs the approved image chain after “%s”', async (message) => {
  const engine = managedScopeFixture();
  const { updateNodeData, addNode } = useCanvasStore.getState();
  stubManagedProjectSave(projectId);
  resetManagedCanvas();
  let source: string;
  let derived: string;
  const submit = vi.spyOn(canvasGenerationFacade, 'submit').mockImplementation(async ([id]) => {
    updateNodeData(id, { generationJobId: originalJob, generationJobState: 'running' });
    return { status: 'accepted', acceptedNodeIds: [id], outcomes: [{ ok: true, nodeId: id,
      jobIds: [originalJob], resultNodeIds: [id] }] };
  });
  const readStatus = canvasGenerationFacade.getStatus.bind(canvasGenerationFacade);
  const read = vi.spyOn(canvasGenerationFacade, 'getStatus').mockImplementation((nodes, edges, query) => {
    if (read.mock.calls.length === 2) {
      derived = addNode(CANVAS_NODE_TYPES.exportImage, { x: 500, y: 0 },
        { imageUrl: 'fixture-image.png', generationLastJobId: originalJob, generationJobState: 'succeeded' });
      updateNodeData(source, { generationLastJobId: originalJob, generationJobState: 'succeeded', resultNodeId: derived });
      return readStatus(useCanvasStore.getState().nodes, useCanvasStore.getState().edges, query);
    }
    return readStatus(nodes, edges, query);
  });
  engine.send.mockResolvedValueOnce('先确定图片目标。').mockImplementationOnce(async (request, tool) => {
    expect(request.model).toEqual({ providerId: 'deepseek-channel', id: 'deepseek-flash' });
    expect(request.contextInstructions).toContain(`modelId=${target}`);
    expect(request.contextInstructions).toContain('1024x1536');
    const placement = { nodeType: 'imageNode', position: { x: 0, y: 0 } };
    const configuration = { prompt: '动漫风格插画', modelId: target, modeId: 'generate', aspectRatio: '2:3' };
    const requestedParams = { size: '1024x1536', quality: 'high' };
    const invalid = await tool('old-params', 'node.create', { ...placement, configuration: { ...configuration, params: requestedParams } });
    expect(invalid).toMatchObject({ outcome: 'error', message: expect.stringContaining('configuration field: params') });
    const created = await tool('image-create', 'node.create', { ...placement, configuration: { ...configuration, extraParams: requestedParams } });
    if (created.outcome !== 'approved') throw new Error(created.message ?? 'Original node creation was denied');
    const output = created.result as CanvasCommandExecutionResult;
    if (!output.ok || typeof output.output.references.nodeId !== 'string') throw new Error('Missing original node id');
    source = output.output.references.nodeId;
    const accepted = await tool('image-submit', 'generation.submit', { nodeIds: [source] });
    expect(accepted.result, JSON.stringify(accepted)).toHaveProperty('followThrough');
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ outcome: 'approved', result: { followThrough: {
      outcome: 'succeeded', attempts: 2, inputNodeIds: [source], resultNodeIds: expect.arrayContaining([derived]),
    } } });
    return '生成已完成。';
  });
  const choice: AgentGenerationPreferences = { image: { modelId: target, supportedRatios: ['2:3'], supportedResolutions: ['1024x1536'],
    modes: [{ id: 'generate', label: '文生图', operation: 'image.generate', slots: [], params: [
      { key: 'size', label: '尺寸', type: 'enum', values: ['1024x1536'], default: '1024x1536' },
      { key: 'quality', label: '质量', type: 'enum', values: ['high'], default: 'high' },
    ] }] } };
  const initial = await runCanvasAgentTurn({ projectId, model, message: '帮我生成一张动漫风格插画' });
  const proposed = await runCanvasAgentTurn({ projectId, model, message, sessionId: initial.sessionId,
    generationPreferences: choice, onRunStarted: run => { runId = run.runId; } });
  expect(engine.start.mock.calls[1][0]?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['node.create', 'generation.submit']));
  expect(proposed.approvals).toHaveLength(1);
  expect(useCanvasStore.getState().nodes).toEqual([]);
  const resolve = (approvalId: string) => resolveCanvasAgentApproval({ runId: proposed.runId, approvalId, approve: true });
  const submitted = await resolve(proposed.approvals[0].id);
  expect(submitted.approvals).toHaveLength(1);
  expect(submitted.approvals[0].arguments).toMatchObject({ type: 'generation.submit', input: { nodeIds: [source!] } });
  expect(useCanvasStore.getState().nodes.find(node => node.id === source)?.data).toMatchObject({
    model: target, channelModeId: 'generate', requestAspectRatio: '2:3', extraParams: { size: '1024x1536', quality: 'high' },
  });
  expect(submit).not.toHaveBeenCalled();
  expect((await resolve(submitted.approvals[0].id)).finalText).toBe('生成已完成。');
  expect(submit).toHaveBeenCalledExactlyOnceWith([source!], expect.any(Array), 'agent');
  expect(read.mock.calls.map(([, , query]) => query)).toEqual([
    { nodeId: source!, jobId: originalJob }, { nodeId: source!, jobId: originalJob },
  ]);
  expect(engine.send).toHaveBeenCalledTimes(2);
}, 10_000);

it('matches an ambiguous submit to the original task through the managed status tool without a new submit', async () => {
  const engine = managedScopeFixture();
  stubManagedProjectSave(projectId);
  resetManagedCanvas();
  const canvas = useCanvasStore.getState();
  const source = canvas.addNode(CANVAS_NODE_TYPES.imageEdit, { x: 0, y: 0 }, { prompt: '原图片请求' });
  const submit = vi.spyOn(canvasGenerationFacade, 'submit').mockImplementation(async () => {
    canvas.updateNodeData(source, { generationJobId: originalJob, generationJobState: 'running' });
    throw new Error('network closed after request send');
  });
  const query = vi.spyOn(canvasGenerationFacade, 'getStatus');
  const events: string[] = [];
  engine.send.mockImplementationOnce(async (_request, tool) => {
    const initial = await tool('original-submit', 'generation.submit', { nodeIds: [source] });
    expect(initial).toMatchObject({ outcome: 'error', errorCode: 'submission_unknown' });
    expect(canvasAgentApprovalStore.getReceipt(createApprovalId(runId, 'canvas_command', 'original-submit'))?.status).toBe('unknown');
    const found = await tool('existing-status', 'generation.status', { nodeId: source });
    expect(found).toMatchObject({ outcome: 'approved', result: { output: { value: { nodeId: source, jobId: originalJob, status: 'running' } } } });
    return '原任务仍在生成。';
  });
  const pending = await runCanvasAgentTurn({ projectId, model, message: '生成这张图片',
    onRunStarted: run => { runId = run.runId; }, onToolEvent: event => events.push(event.status) });
  expect(pending.approvals).toHaveLength(1);
  const resolved = await resolveCanvasAgentApproval({ runId, approvalId: pending.approvals[0].id, approve: true });
  expect(resolved.finalText).toBe('原任务仍在生成。');
  expect(submit).toHaveBeenCalledExactlyOnceWith([source], expect.any(Array), 'agent');
  expect(query).toHaveBeenCalledOnce();
  expect({ events, receipt: canvasAgentApprovalStore.getReceipt(createApprovalId(runId, 'canvas_command', 'original-submit')) }).toMatchObject({
    events: expect.arrayContaining(['unknown']),
    receipt: { status: 'accepted', safeRecovery: { kind: 'generation-status', nodeIds: [source], jobIds: [originalJob] } },
  });
});
