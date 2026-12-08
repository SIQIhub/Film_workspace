import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from './__fixtures__/managedScope';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { stageCommands } from '@/features/stage/application/stageCommands';
import { getCanvasAgentSession } from '@/features/canvas/agent/application/canvasAgentController';
import { canvasAgentApprovalStore } from '@/features/canvas/agent/application/agentApproval';
import { createScopedAgentSession, type ScopedAgentSession } from './scopedAgentSession';
let engine: ReturnType<typeof managedScopeFixture>;
const model = managedModelFixture({
  id: 'custom:fixture:resilience', providerId: 'fixture', providerLabel: 'Fixture',
  modelId: 'resilience', modelLabel: 'Resilience', supportsStreaming: true,
});
let service: ScopedAgentSession;
let stageId: string;
function add(id: string) {
  return { nodeId: stageId, command: { type: 'object.add', item: { id, label: id, x: 0, y: 0, color: '#778899', category: 'object' } } };
}
beforeEach(() => {
  engine = managedScopeFixture();
  resetManagedCanvas({ dragHistorySnapshot: null, activeDirectorStudioNodeId: null });
  stubManagedProjectSave('resilience');
  stageId = stageCommands.create({ name: 'Resilience fixture' }).nodeId;
  service = createScopedAgentSession({ scope: 'stage', projectId: 'resilience' });
});
afterEach(() => { service.stop(); vi.restoreAllMocks(); });

describe('stage long task and failure recovery through the managed controller and tools', () => {
  it('finishes more than the old 24 calls and 32 auto-approval steps in one turn', async () => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      for (let index = 1; index <= 36; index++) {
        const result = await tool('step-' + index, 'stage_command', add('object-' + index));
        expect(result.outcome).toBe('approved');
      }
      return 'Scene finished';
    });
    const history = useCanvasStore.getState().history.past.length;
    const result = await service.send({ message: '搭建舞台，创建36件道具', model, executionMode: 'full' });
    expect(result?.status).toBe('completed');
    expect(stageCommands.query(stageId).data.items).toHaveLength(36);
    expect(useCanvasStore.getState().history.past.length - history).toBe(36);
    expect(engine.send).toHaveBeenCalledOnce();
    expect(engine.replies).toHaveBeenCalledTimes(36);
    expect(useCanvasStore.getState().undo()).toBe(true);
    expect(stageCommands.query(stageId).data.items).toHaveLength(35);
  }, 20_000);
  it.each([false, true])('keeps the same first session and executed result after a provider failure (stream=%s)', async streaming => {
    engine.send.mockImplementationOnce(async (_request, tool) => {
      expect((await tool('first-call', 'stage_command', add('existing'))).outcome).toBe('approved');
      throw new Error('provider continuation refused');
    });
    await expect(service.send({ message: '先创建一件道具，再完成场景', model: { ...model, supportsStreaming: streaming }, executionMode: 'full' })).rejects.toThrow('provider continuation refused');
    const failed = service.getSnapshot();
    expect(failed.sessionId).toBeTruthy(); expect(failed.status).toBe('error');
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['existing']);
    const persisted = getCanvasAgentSession(failed.sessionId!);
    expect(persisted?.id).toBe(failed.sessionId);
    const approval = canvasAgentApprovalStore.listByRun(failed.runId!).find(item => item.interruptionId === 'first-call');
    expect(approval?.status).toBe('succeeded');
    expect(canvasAgentApprovalStore.listReceiptsByRun(failed.runId!)).toEqual(expect.arrayContaining([
      expect.objectContaining({ approvalId: approval?.id, status: 'succeeded' }),
    ]));
    const reopened = createScopedAgentSession({ scope: 'stage', projectId: 'resilience' });
    reopened.loadSession(failed.sessionId!);
    engine.send.mockImplementationOnce(async (request, tool) => {
      expect(request.sessionId).toBe(engine.send.mock.calls[0][0].sessionId);
      expect((await tool('second-call', 'stage_command', add('remaining'))).outcome).toBe('approved');
      return 'Scene finished';
    });
    const resumed = await reopened.send({ message: '继续未完成的部分，先检查已有结果', model: { ...model, supportsStreaming: streaming }, executionMode: 'full' });
    expect(resumed?.sessionId).toBe(failed.sessionId);
    expect(stageCommands.query(stageId).data.items.map(item => item.id)).toEqual(['existing', 'remaining']);
    reopened.stop();
  });
});
