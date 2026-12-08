// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { ensureChannelStoresHydrated, saveChannelRecord } from '@/features/channels/store/channelStore';
import { buildChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { AgentSessionRepository } from '../infrastructure/agentSessionRepository';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { cancelCanvasAgentRun, prepareCanvasAgentToolApproval, resolveCanvasAgentApproval, runCanvasAgentTurn } from './canvasAgentController';
import { canvasAgentApprovalStore, createIdempotencyKey } from './agentApproval';
import { rollbackAgentCanvasReceipt } from './agentCanvasRollback';

let engine: ReturnType<typeof managedScopeFixture>;

const projectId = 'history-controller-project';
const model = managedModelFixture({
  id: 'custom:fixture:history', providerId: 'fixture', providerLabel: 'Fixture',
  modelId: 'history', modelLabel: 'History',
});
const finalResponse = 'Done';
let runId: string | undefined;
const graph = () => structuredClone({ nodes: useCanvasStore.getState().nodes, edges: useCanvasStore.getState().edges });

const rename = (nodeId: string, displayName: string) => ({ type: 'node.rename', input: { nodeId, displayName } });
const firstArgs = rename('one', 'First title');
const secondArgs = rename('two', 'Second title');

beforeEach(() => {
  localStorage.clear();
  engine = managedScopeFixture();
  engine.send.mockImplementation(async (_request, tool) => {
    await tool('first', 'canvas_command', firstArgs);
    await tool('second', 'canvas_command', secondArgs);
    return finalResponse;
  });
  useCanvasStore.setState({
    nodes: ['one', 'two'].map((id) => ({ id, type: CANVAS_NODE_TYPES.textAnnotation, position: { x: 0, y: 0 }, data: { content: id } })),
    edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] }, dragHistorySnapshot: null,
  });
  stubManagedProjectSave(projectId);
});
afterEach(() => {
  if (runId) cancelCanvasAgentRun(runId);
  runId = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function begin() {
  const result = await runCanvasAgentTurn({ projectId, model, message: 'Rename both canvas nodes, one then two.' });
  runId = result.runId;
  expect(result.status).toBe('awaiting-approval');
  return result;
}

async function approveFirst() {
  const first = await begin();
  const next = await resolveCanvasAgentApproval({ runId: first.runId, approvalId: first.approvals[0].id, approve: true, model });
  expect(next.status).toBe('awaiting-approval');
  expect(useCanvasStore.getState().nodes[0].data.displayName).toBe('First title');
  return next;
}

describe('Agent turn undo integration', () => {
  it('groups two separately approved mutations and safely rolls back only that turn', async () => {
    useCanvasStore.getState().updateNodeData('one', { content: 'Earlier user work' });
    const before = graph();
    const next = await approveFirst();
    const completed = await resolveCanvasAgentApproval({ runId: next.runId, approvalId: next.approvals[0].id, approve: true, model });
    expect(completed.status).toBe('completed');
    const after = graph();
    expect(useCanvasStore.getState().history.past).toHaveLength(2);
    const receipt = canvasAgentApprovalStore.getReceipt(createIdempotencyKey(next.runId, 'canvas_command', 'second'))!;
    await expect(rollbackAgentCanvasReceipt(receipt.id, projectId)).resolves.toMatchObject({ ok: true });
    expect(graph()).toEqual(before);
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
    expect(useCanvasStore.getState().redo()).toBe(true);
    expect(graph()).toEqual(after);
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(graph()).toEqual(before);
  });

  it('keeps interleaved manual edits outside the Agent undo segment', async () => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      await tool('first', 'canvas_command', firstArgs);
      useCanvasStore.getState().updateNodeData('one', { content: 'Typed while the model continued' });
      await tool('second', 'canvas_command', secondArgs);
      return finalResponse;
    });
    const next = await approveFirst();
    const beforeSecond = graph();
    await resolveCanvasAgentApproval({ runId: next.runId, approvalId: next.approvals[0].id, approve: true, model });
    expect(useCanvasStore.getState().history.past).toHaveLength(3);
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(graph()).toEqual(beforeSecond);
    expect(useCanvasStore.getState().nodes[0].data.content).toBe('Typed while the model continued');
  });

  it('resolves serialized legacy approvals without a model round and retains the same undo group', async () => {
    const before = graph();
    await ensureChannelStoresHydrated();
    saveChannelRecord({ version: 2, id: 'history-legacy-model', name: 'History local', baseUrl: 'http://127.0.0.1:38511', auth: { type: 'none' },
      operations: { chat: { method: 'POST', path: '/chat/completions', body: 'json', template: { messages: '{{messages}}', tools: '{{tools}}' },
        response: { mode: 'sync', outputs: [] } } }, models: [{ id: 'history-legacy', operations: ['chat'], params: [], capabilities: { supportsTools: true } }] });
    const originalModel = buildChatModelCatalog(getChannelCatalogProviders()).find(entry => entry.modelId === 'history-legacy');
    expect(originalModel?.usable).toBe(true);
    const repository = new AgentSessionRepository();
    const session = repository.createSession({ projectId, scope: 'canvas', title: 'Stored approval', modelRef: originalModel!.id });
    runId = 'stored-undo-group';
    const calls = [firstArgs, secondArgs].map((args, index) => ({
      callId: index === 0 ? 'first' : 'second', type: 'function_call' as const, name: 'canvas_command', arguments: JSON.stringify(args),
    }));
    await repository.createSdkSession(session.id).addItems([{ type: 'message', role: 'user', content: 'Rename both canvas nodes.' }, ...calls]);
    for (const call of calls) await prepareCanvasAgentToolApproval({ runId, projectId, callId: call.callId, toolName: call.name, arguments: JSON.parse(call.arguments) });
    repository.saveRunState({ id: runId, sessionId: session.id, projectId, status: 'awaiting_approval', modelRef: originalModel!.id,
      skillRoutingContext: { surface: 'canvas', text: 'Rename both canvas nodes.', attachmentKinds: [], selectedNodeTypes: [] },
      allowedToolNames: ['canvas_command'], serializedState: JSON.stringify({ version: 1, originalInput: 'Rename both canvas nodes.',
        history: [], generatedItems: calls.map(rawItem => ({ type: 'function_call', rawItem })), currentTurn: 1,
        pendingBatch: { calls, completedResults: {}, persistedSuffix: calls, decisions: { first: { status: 'pending' }, second: { status: 'pending' } } },
      }) });
    const next = await resolveCanvasAgentApproval({ runId, approvalId: 'first', approve: true });
    expect(next.approvals.map(item => item.id)).toEqual(['second']);
    const completed = await resolveCanvasAgentApproval({ runId, approvalId: 'second', approve: true });
    expect(completed.approvals).toHaveLength(0);
    expect(useCanvasStore.getState().nodes[1].data.displayName).toBe('Second title');
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(engine.send).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'cancelled', 'stopped'] as const)('retains applied mutations when the remaining approval is %s', async (outcome) => {
    if (outcome === 'stopped') vi.useFakeTimers();
    const before = graph();
    const next = await approveFirst();
    const applied = graph();
    if (outcome === 'rejected') {
      await resolveCanvasAgentApproval({ runId: next.runId, approvalId: next.approvals[0].id, approve: false, model });
    } else if (outcome === 'cancelled') {
      cancelCanvasAgentRun(next.runId);
    } else {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    }
    expect(graph()).toEqual(applied);
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(graph()).toEqual(before);
    expect(useCanvasStore.getState().redo()).toBe(true);
    expect(graph()).toEqual(applied);
  });

  it('retains the immediate graph mutation if the model continuation fails', async () => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      await tool('first', 'canvas_command', firstArgs);
      throw new Error('Local continuation failed');
    });
    const before = graph();
    const first = await begin();
    await expect(resolveCanvasAgentApproval({ runId: first.runId, approvalId: first.approvals[0].id, approve: true, model })).rejects.toThrow(/Local continuation failed/);
    expect(useCanvasStore.getState().nodes[0].data.displayName).toBe('First title');
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(graph()).toEqual(before);
  });
});
