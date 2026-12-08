import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { listenOpenCodeSessionEvents } from '@/commands/opencode';
import type { AgentScope } from '../domain/agentModel';
import { canvasAgentApprovalStore, createIdempotencyKey } from './agentApproval';
import { stageCommands } from '@/features/stage/application/stageCommands';
import {
  cancelCanvasAgentRun, getCanvasAgentSession, listPendingCanvasAgentApprovals,
  resolveCanvasAgentApproval, runCanvasAgentTurn,
} from './canvasAgentController';

// The managed transport boundary is controlled. Controller, canvas, history and approval receipts are real.
let engine: ReturnType<typeof managedScopeFixture>;

const model = managedModelFixture({
  id: 'custom:concurrency:fixture', providerId: 'fixture', providerLabel: 'Fixture',
  modelId: 'local', modelLabel: 'Local fixture', supportsStreaming: true,
});
const done = 'Finished once.';
let projectId: string;
let stageId: string;
let sequence = 0;
const runIds = new Set<string>();
function identity({ runId }: { sessionId: string; runId: string }): void { runIds.add(runId); }
function addObjects(...ids: string[]) {
  return async (_request: Parameters<typeof engine.send>[0], tool: Parameters<typeof engine.send>[1]) => {
    await Promise.all(ids.map(id => tool(`add-${id}`, 'stage_command', { nodeId: stageId,
      command: { type: 'object.add', item: { id, label: id, x: 0, y: 0, color: '#778899', category: 'object' } },
    })));
    return done;
  };
}
function deferred<T>() {
  let resolve: (value: T) => void = () => { throw new Error('Deferred response was not initialized'); };
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}
beforeEach(() => {
  engine = managedScopeFixture();
  projectId = `concurrency-fixture-${++sequence}`;
  resetManagedCanvas({ dragHistorySnapshot: null, activeDirectorStudioNodeId: null });
  stubManagedProjectSave(projectId);
  stageId = stageCommands.create({ name: 'Concurrency fixture' }).nodeId;
});
afterEach(() => {
  for (const runId of runIds) cancelCanvasAgentRun(runId);
  runIds.clear();
  vi.restoreAllMocks();
});

describe('one advancing managed turn per session and approval run', () => {
  it.each<AgentScope>(['home', 'canvas', 'stage'])('rejects a second turn while the same %s session is running', async scope => {
    engine.send.mockResolvedValueOnce(done);
    const first = await runCanvasAgentTurn({ projectId, scope, model, message: 'Create the conversation.', onRunStarted: identity });
    const entered = deferred<void>();
    const response = deferred<string>();
    engine.send.mockImplementationOnce(async () => { entered.resolve(); return response.promise; });
    const running = runCanvasAgentTurn({ projectId, scope, sessionId: first.sessionId, model, message: 'Hold this turn.', onRunStarted: identity });
    await entered.promise;
    const historyBefore = getCanvasAgentSession(first.sessionId)!.items;
    await expect(runCanvasAgentTurn({ projectId, scope, sessionId: first.sessionId, model, message: 'Must not enter the model.' }))
      .rejects.toThrow(/正在运行|等待确认/);
    expect(engine.send).toHaveBeenCalledTimes(2);
    expect(getCanvasAgentSession(first.sessionId)!.items).toEqual(historyBefore);
    response.resolve(done);
    expect((await running).sessionId).toBe(first.sessionId);
    engine.send.mockResolvedValueOnce(done);
    expect((await runCanvasAgentTurn({ projectId, scope, sessionId: first.sessionId, model, message: 'Now the next turn can start.', onRunStarted: identity })).status).toBe('completed');
    expect(engine.send).toHaveBeenCalledTimes(3);
  });

  it('preserves waiting approvals and refuses to close their history as an abandoned run', async () => {
    engine.send.mockImplementationOnce(addObjects('pending-object'));
    const pending = await runCanvasAgentTurn({ projectId, scope: 'stage', model, message: 'Review adding an object.', executionMode: 'manual', onRunStarted: identity });
    expect(pending.status).toBe('awaiting-approval');
    const before = getCanvasAgentSession(pending.sessionId)!.items;
    await expect(runCanvasAgentTurn({ projectId, scope: 'stage', sessionId: pending.sessionId, model, message: 'Do not overwrite this pending run.' }))
      .rejects.toThrow(/正在运行|等待确认/);
    expect(getCanvasAgentSession(pending.sessionId)!.items).toEqual(before);
    expect(listPendingCanvasAgentApprovals(projectId, pending.sessionId, 'stage').map(approval => approval.id)).toEqual(['add-pending-object']);
    expect(stageCommands.query(stageId).data.items).toEqual([]);
    expect(engine.send).toHaveBeenCalledOnce();
    expect((await resolveCanvasAgentApproval({ runId: pending.runId, approvalId: pending.approvals[0].id, approve: true, model })).status).toBe('completed');
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['pending-object']);
  });

  it('refuses simultaneous decisions for different approvals in the same run, then accepts the remaining decision', async () => {
    engine.send.mockImplementationOnce(addObjects('first-object', 'second-object'));
    const pending = await runCanvasAgentTurn({ projectId, scope: 'stage', model, message: 'Review two independent edits.', executionMode: 'manual', onRunStarted: identity });
    expect(pending.approvals).toHaveLength(2);
    const first = resolveCanvasAgentApproval({ runId: pending.runId, approvalId: 'add-first-object', approve: true, model });
    await expect(resolveCanvasAgentApproval({ runId: pending.runId, approvalId: 'add-second-object', approve: false, model }))
      .rejects.toThrow(/另一个操作|等待完成/);
    const remaining = await first;
    expect(remaining.status).toBe('awaiting-approval');
    expect(remaining.approvals.map(approval => approval.id)).toEqual(['add-second-object']);
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['first-object']);
    expect(engine.send).toHaveBeenCalledOnce();
    const completed = await resolveCanvasAgentApproval({ runId: pending.runId, approvalId: 'add-second-object', approve: false, model });
    expect(completed.status).toBe('completed');
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['first-object']);
    expect(listPendingCanvasAgentApprovals(projectId, pending.sessionId, 'stage')).toEqual([]);
    expect(engine.replies.mock.calls.map(([reply]) => [reply.callId, reply.resolution.outcome])).toEqual([['add-first-object', 'approved'], ['add-second-object', 'denied']]);
    expect(engine.send).toHaveBeenCalledOnce();
  });

  it.each([false, true])('releases turn and resolution locks after a model failure without losing executed work (stream=%s)', async streaming => {
    const selected = { ...model, supportsStreaming: streaming };
    const deltas: string[] = [];
    engine.send.mockImplementationOnce(async (request, tool) => {
      const receipt = await tool('add-existing-object', 'stage_command', { nodeId: stageId,
        command: { type: 'object.add', item: { id: 'existing-object', label: 'existing-object', x: 0, y: 0, color: '#778899', category: 'object' } } });
      expect(receipt.outcome).toBe('approved');
      if (streaming) vi.mocked(listenOpenCodeSessionEvents).mock.calls.at(-1)?.[0]({ sessionId: request.sessionId,
        event: 'session.text.delta', data: { delta: 'Project already changed' } });
      throw new Error('Local continuation failed');
    });
    const pending = await runCanvasAgentTurn({ projectId, scope: 'stage', model: selected, message: 'Approve this edit.', executionMode: 'manual', onRunStarted: identity });
    await expect(resolveCanvasAgentApproval({ runId: pending.runId, approvalId: 'add-existing-object', approve: true, model: selected,
      onTextDelta: text => deltas.push(text) })).rejects.toThrow('Local continuation failed');
    expect(deltas).toEqual(streaming ? ['Project already changed'] : []);
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['existing-object']);
    expect(listPendingCanvasAgentApprovals(projectId, pending.sessionId, 'stage')).toEqual([]);
    const saved = canvasAgentApprovalStore.getReceipt(createIdempotencyKey(pending.runId, 'stage_command', 'add-existing-object'));
    expect(saved?.status).toBe('succeeded');
    expect(JSON.stringify(saved?.output)).toContain('existing-object');
    const physicalSession = engine.send.mock.calls[0][0].sessionId;
    engine.send.mockImplementationOnce(async request => { expect(request.sessionId).toBe(physicalSession); return done; });
    const continued = await runCanvasAgentTurn({ projectId, scope: 'stage', sessionId: pending.sessionId, model: selected, message: 'Continue using the completed edit.', onRunStarted: identity });
    expect(continued.status).toBe('completed');
    expect(continued.sessionId).toBe(pending.sessionId);
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['existing-object']);
    expect(engine.send).toHaveBeenCalledTimes(2);
    expect(engine.replies).toHaveBeenCalledOnce();
  });
});
