// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { stageCommands } from '@/features/stage/application/stageCommands';
import type { AgentInputItem } from '../domain/agentModel';
import { AgentSessionRepository } from '../infrastructure/agentSessionRepository';
import { canvasAgentApprovalStore, createIdempotencyKey } from './agentApproval';
import { assertCompleteAgentToolTranscript } from './agentToolTranscript';
import { getCanvasAgentSession, getCanvasAgentSessionMessages, prepareCanvasAgentToolApproval, runCanvasAgentTurn } from './canvasAgentController';

const projectId = 'interrupted-history';
const model = managedModelFixture({
  id: 'custom:local:fixture', providerId: 'local', providerLabel: 'Local fixture',
  modelId: 'local-fixture', modelLabel: 'Local fixture', supportsStreaming: true, supportsMultimodal: true,
});
const ids = ['read-scene', 'recorded-edit', 'unexecuted-edit'];
const previousTurn = 'Inspect and edit the local scene.';
const applicationResult = (callId: string, name: string, output: string): AgentInputItem => ({
  type: 'function_call_result', callId, name, status: 'completed', output,
});
let engine: ReturnType<typeof managedScopeFixture>;
let stageId: string;

beforeEach(() => {
  engine = managedScopeFixture();
  resetManagedCanvas({ dragHistorySnapshot: null, activeDirectorStudioNodeId: null });
  stubManagedProjectSave(projectId);
  stageId = stageCommands.create({ name: 'Scene retained after interruption' }).nodeId;
});
afterEach(() => vi.restoreAllMocks());

describe('interrupted Agent conversation history', () => {
  it.each([
    ['openai-chat-completions', '@ai-sdk/openai-compatible'], ['google-gemini', '@ai-sdk/google'],
    ['anthropic-messages', '@ai-sdk/anthropic'], ['openai-responses', '@ai-sdk/openai'],
  ] as const)('keeps the saved tool batch and opens a managed %s turn without executing it again', async (agentProtocol, providerPackage) => {
    const selected = { ...model, agentProtocol };
    const repository = new AgentSessionRepository();
    const session = repository.createSession({ projectId, scope: 'stage', modelRef: selected.id });
    const savedQuery = applicationResult(ids[0], 'stage_query', '{"objectId":"existing-object"}');
    const saved: AgentInputItem[] = [
      { role: 'user', content: previousTurn },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Inspecting the real scene.' }] },
      ...ids.map((callId, index) => ({ type: 'function_call' as const, callId, name: index === 0 ? 'stage_query' : 'stage_command', arguments: '{}' })),
      savedQuery,
    ];
    repository.replaceItems(session.id, saved);
    const other = repository.createSession({ projectId, scope: 'stage', modelRef: selected.id });
    for (const [owner, callId, objectId] of [[session, ids[1], 'already-created'], [other, ids[2], 'not-from-this-session']] as const) {
      const runId = owner.id + '-previous';
      repository.saveRunState({ id: runId, projectId, sessionId: owner.id, status: 'failed', serializedState: '{}' });
      const { record } = await prepareCanvasAgentToolApproval({ runId, projectId, scope: 'stage', callId, toolName: 'stage_command',
        arguments: { nodeId: stageId, command: { type: 'object.add', item: { id: objectId, label: objectId, x: 0, y: 0, color: '#000000', category: 'object' } } },
      });
      canvasAgentApprovalStore.putReceipt({ id: owner.id + '-receipt', approvalId: record.id, executionId: owner.id + '-execution',
        idempotencyKey: createIdempotencyKey(runId, 'stage_command', callId), status: 'succeeded', createdAt: 1, updatedAt: 2, output: { objectId },
      });
    }
    engine.send.mockResolvedValueOnce('Continued without repeating work.');
    const next = await runCanvasAgentTurn({ projectId, scope: 'stage', sessionId: session.id, model: selected, message: 'Continue using the retained results.' });
    expect(next).toMatchObject({ sessionId: session.id, finalText: 'Continued without repeating work.' });
    const kept = getCanvasAgentSession(session.id)!.items;
    assertCompleteAgentToolTranscript(kept.filter(item => item.type === 'function_call' || item.type === 'function_call_result'));
    expect(kept.slice(0, saved.length)).toEqual(saved);
    expect(kept.filter(item => item.type === 'function_call').map(item => item.callId)).toEqual(ids);
    expect(kept.filter(item => item.type === 'function_call_result')).toEqual([
      savedQuery, expect.objectContaining({ callId: ids[1], output: expect.stringContaining('already-created') }),
      expect.objectContaining({ callId: ids[2], output: expect.stringContaining('interrupted_without_result') }),
    ]);
    expect(JSON.stringify(kept)).toContain('unconfirmed');
    const [request] = engine.send.mock.calls[0];
    expect(request.contextInstructions).toContain(previousTurn);
    expect(request.contextInstructions).toContain('existing-object');
    expect(request.contextInstructions).toContain('already-created');
    expect(request.contextInstructions).toContain('unconfirmed');
    expect(request.contextInstructions).not.toContain('not-from-this-session');
    expect(request.contextInstructions).not.toMatch(/PRIVATE_PROVIDER_FIXTURE|CONTEXT_MUST_NOT_BE_COPIED|data:image/);
    expect(engine.start.mock.calls[0][0]?.providers?.find(provider => provider.id === selected.providerId)?.package).toBe(providerPackage);
    expect(engine.send).toHaveBeenCalledOnce();
    expect(engine.replies).not.toHaveBeenCalled();
    expect(stageCommands.query(stageId).data.items).toEqual([]);
  });

  it.each([true, false])('keeps the actual scoped query receipt after the native turn fails (stream=%s)', async supportsStreaming => {
    const selected = { ...model, supportsStreaming };
    const callId = 'read-before-failure';
    const failure = 'Local continuation failure';
    let physicalSession: string | undefined;
    engine.send.mockImplementationOnce(async (request, tool) => {
      physicalSession = request.sessionId;
      const reply = await tool(callId, 'stage_query', { nodeId: stageId });
      expect(reply).toMatchObject({ outcome: 'approved' });
      expect(JSON.stringify(reply.result)).toContain(stageId);
      if (supportsStreaming) engine.emitSession({ sessionId: request.sessionId, event: 'session.text.delta', data: { delta: 'Already read the stage.' } });
      throw new Error(failure);
    });
    let runId: string | undefined;
    let sessionId: string | undefined;
    const deltas: string[] = [];
    await expect(runCanvasAgentTurn({ projectId, scope: 'stage', model: selected, message: 'Read then finish.',
      onRunStarted: identity => { runId = identity.runId; sessionId = identity.sessionId; }, onTextDelta: delta => deltas.push(delta),
    })).rejects.toThrow(failure);
    expect(deltas).toEqual(supportsStreaming ? ['Already read the stage.'] : []);
    expect(runId).toBeDefined();
    expect(canvasAgentApprovalStore.getReceipt(createIdempotencyKey(runId!, 'stage_query', callId))).toMatchObject({
      status: 'succeeded', output: expect.objectContaining({ nodeId: stageId }),
    });
    expect(sessionId).toBeDefined();
    expect(getCanvasAgentSessionMessages(sessionId!).map(message => message.text)).toEqual(['Read then finish.']);
    engine.send.mockImplementationOnce(async request => {
      expect(request.sessionId).toBe(physicalSession);
      return 'Continued using the same stage.';
    });
    await runCanvasAgentTurn({ projectId, scope: 'stage', sessionId, model: selected, message: 'Continue the conversation.' });
    expect(engine.send).toHaveBeenCalledTimes(2);
    expect(engine.replies).toHaveBeenCalledOnce();
  });
});
