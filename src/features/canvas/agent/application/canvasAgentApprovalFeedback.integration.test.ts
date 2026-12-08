import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { stageCommands } from '@/features/stage/application/stageCommands';
import { cancelCanvasAgentRun, resolveCanvasAgentApproval, runCanvasAgentTurn } from './canvasAgentController';

const model = managedModelFixture({
  id: 'custom:feedback:fixture', providerId: 'fixture', providerLabel: 'Fixture',
  modelId: 'fixture', modelLabel: 'Fixture', supportsStreaming: true,
});
let engine: ReturnType<typeof managedScopeFixture>;
const runs = new Set<string>();
let stageId: string;
beforeEach(() => {
  engine = managedScopeFixture();
  resetManagedCanvas({ dragHistorySnapshot: null });
  stubManagedProjectSave('feedback');
  stageId = stageCommands.create({ name: 'Feedback fixture' }).nodeId;
});
afterEach(() => { runs.forEach(cancelCanvasAgentRun); runs.clear(); vi.restoreAllMocks(); });
const initial = (onToolEvent = vi.fn(), onRetry = vi.fn()) => runCanvasAgentTurn({ projectId: 'feedback', scope: 'stage', model,
  message: 'Please prepare this stage operation.', executionMode: 'manual', signal: new AbortController().signal,
  onToolEvent, onRetry, onRunStarted: ({ runId }) => runs.add(runId) });

describe('approval continuation uses the current operation feedback', () => {
  it('delivers tool events and model retries to the new approval callback', async () => {
    engine.send.mockImplementationOnce(async ({ sessionId }, tool) => {
      await tool('add', 'stage_command', { nodeId: stageId, command: { type: 'object.add', item: { id: 'once', label: 'once', x: 0, y: 0, color: '#888888', category: 'object' } } });
      engine.emitSession({ sessionId, event: 'session.retry.scheduled', data: { sessionID: sessionId, attempt: 1, error: { status: 503 } } });
      return 'Done';
    });
    const oldEvents = vi.fn(), oldRetry = vi.fn();
    const waiting = await initial(oldEvents, oldRetry);
    const events = vi.fn(), retry = vi.fn();
    const result = await resolveCanvasAgentApproval({ runId: waiting.runId, approvalId: 'add', approve: true, model,
      signal: new AbortController().signal, onToolEvent: events, onRetry: retry });
    expect(result.status).toBe('completed');
    expect(events.mock.calls.map(([event]) => event.status)).toEqual(['executing', 'succeeded']);
    expect(retry).toHaveBeenCalledWith({ attempt: 1, status: 503 });
    expect(oldEvents.mock.calls.map(([event]) => event.status)).toEqual(['awaiting-approval']);
    expect(oldRetry).not.toHaveBeenCalled();
    expect(engine.send).toHaveBeenCalledOnce();
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['once']);
  });
  it('cancels a running scoped tool using the approval operation signal', async () => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      await tool('capture', 'stage_capture', { nodeId: stageId });
      return 'Done';
    });
    const started = Promise.withResolvers<AbortSignal>();
    vi.spyOn(stageCommands, 'capture').mockImplementation(async (_id, _time, signal) => {
      if (!signal) throw new Error('Capture must receive an abort signal');
      started.resolve(signal);
      return new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const waiting = await initial();
    const controller = new AbortController();
    const pending = resolveCanvasAgentApproval({ runId: waiting.runId, approvalId: 'capture', approve: true, model, signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const signal = await started.promise;
    controller.abort();
    expect(signal.aborted).toBe(true);
    await rejected;
    expect(engine.send).toHaveBeenCalledOnce();
  });
});
