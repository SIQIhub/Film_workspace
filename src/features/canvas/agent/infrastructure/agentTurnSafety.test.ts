import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas } from '@/features/agents/application/__fixtures__/managedScope';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { AgentTurnSafety, normalizeAgentTurnSafetySnapshot } from '../application/agentTurnSafety';
import { canvasAgentApprovalStore } from '../application/agentApproval';
import { cancelCanvasAgentRun, resolveCanvasAgentApproval, runCanvasAgentTurn } from '../application/canvasAgentController';

const projectId = 'safety-policy-project';
const model = managedModelFixture({
  id: 'custom:fixture:tools', providerId: 'fixture', providerLabel: 'Fixture',
  modelId: 'tools', modelLabel: 'Tools', supportsStreaming: true,
});
const create = { nodeType: 'tagNode', position: { x: 0, y: 0 } };
let engine: ReturnType<typeof managedScopeFixture>;
let runId: string;
beforeEach(() => {
  engine = managedScopeFixture();
  useProjectStore.setState({ currentProjectId: projectId });
  resetManagedCanvas();
});
afterEach(() => {
  if (runId) cancelCanvasAgentRun(runId);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const turn = (supportsStreaming = true) => runCanvasAgentTurn({ projectId, model: { ...model, supportsStreaming },
  message: '创建画布节点', onRunStarted: value => { runId = value.runId; } });

describe('Agent whole-turn safety limits', () => {
  it('counts only the current run when restoring a legacy snapshot with extensive prior turns', () => {
    const call = (callId: string) => ({ type: 'function_call', callId, name: 'stage_query', arguments: '{}' });
    const saved = JSON.stringify({
      originalInput: Array.from({ length: 120 }, (_, index) => call(`old-${index}`)),
      generatedItems: [{ rawItem: call('current') }, { rawItem: call('current') }],
      modelResponses: [{ output: [call('current')] }],
    });
    expect(normalizeAgentTurnSafetySnapshot(undefined, 123, saved)).toEqual({ startedAt: 123, toolCalls: 1 });
  });

  it.each([false, true])('revokes a burst of 97 requests before exposing approval authority (stream capability=%s)', async (stream) => {
    engine.send.mockImplementation(async (_request, tool) => {
      await Promise.all(Array.from({ length: 97 }, (_, index) => tool('create-' + index, 'node.create', create)));
      return 'Unexpected completion';
    });
    await expect(turn(stream)).rejects.toThrow(/96.*工具调用.*停止/);
    expect(canvasAgentApprovalStore.listByRun(runId).map(item => item.status)).not.toContain('awaiting-approval');
    expect(useCanvasStore.getState().nodes).toEqual([]);
    expect(engine.interrupt).toHaveBeenCalledOnce();
  });

  it('counts 96 controller tool calls across one pending approval and refuses the next call', async () => {
    engine.send.mockImplementation(async (_request, tool) => {
      for (let index = 0; index < 97; index += 1) {
        if (index === 47) await tool('approval-48', 'node.create', create);
        else await tool('query-' + index, 'canvas.query', { scope: 'nodes' });
      }
      return 'Unexpected completion';
    });
    const first = await turn();
    expect(first.approvals).toHaveLength(1);
    expect(engine.replies).toHaveBeenCalledTimes(47);
    await expect(resolveCanvasAgentApproval({ runId: first.runId, approvalId: first.approvals[0].id, approve: false }))
      .rejects.toThrow(/96.*工具调用.*停止/);
    expect(engine.replies.mock.calls.filter(([reply]) => reply.resolution.outcome === 'approved')).toHaveLength(95);
    expect(engine.send).toHaveBeenCalledOnce();
    expect(useCanvasStore.getState().nodes).toEqual([]);
  });

  it.each(['snapshot', 'legacy'])('preserves the existing 48 calls and original deadline from %s', async restored => {
    vi.useFakeTimers();
    const original = new AgentTurnSafety();
    original.consumeToolCalls(48);
    const snapshot = original.snapshot();
    const saved = JSON.stringify({ generatedItems: Array.from({ length: 48 }, (_, id) => ({ type: 'function_call', callId: String(id) })) });
    original.dispose();
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    const existing = normalizeAgentTurnSafetySnapshot(restored === 'legacy' ? undefined : snapshot, snapshot.startedAt, saved);
    const limit = new AgentTurnSafety(existing);
    const deadline = new AgentTurnSafety(existing);
    expect(existing).toEqual(snapshot);
    limit.consumeToolCalls(48);
    expect(() => limit.consumeToolCalls(1)).toThrow(/96.*工具调用.*停止/);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(() => deadline.assertActive()).toThrow(/30 分钟.*停止/);
  });

  it('stops a stalled managed model at the thirty-minute whole-turn deadline', async () => {
    vi.useFakeTimers();
    engine.send.mockReturnValue(Promise.withResolvers<never>().promise);
    const stopped = expect(turn()).rejects.toThrow(/30 分钟.*停止/);
    await vi.waitFor(() => expect(engine.send).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await stopped;
    expect(engine.interrupt).toHaveBeenCalledOnce();
  });
});
