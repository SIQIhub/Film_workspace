import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture, resetManagedCanvas, stubManagedProjectSave } from '@/features/agents/application/__fixtures__/managedScope';
import { useCanvasStore } from '@/stores/canvasStore';
import { cancelCanvasAgentRun, resolveCanvasAgentApproval, runCanvasAgentTurn } from './canvasAgentController';
import { answerAgentUserInput, requestUserInputSchema } from './agentUserInput';
import { canvasAgentApprovalStore } from './agentApproval';

const model = managedModelFixture({
  id: 'custom:questions:deepseek-flash', providerId: 'questions', providerLabel: 'Questions',
  modelId: 'deepseek-flash', modelLabel: 'DeepSeek',
});
const request = requestUserInputSchema.parse({ questions: [{ id: 'field-0', title: '选择生成模型', allowCustom: false,
  options: [{ label: 'GPT Image 2.6', value: 'custom:configured-image:gpt-image-2.6', description: '已接入的图片模型' }] }] });
let runId: string | undefined;
let engine: ReturnType<typeof managedScopeFixture>;

beforeEach(() => {
  engine = managedScopeFixture();
  const resume = Promise.withResolvers<void>();
  engine.send.mockImplementationOnce(async ({ sessionId }) => {
    engine.emitSession({ sessionId, event: 'form.created', data: { form: { id: 'choose-model', sessionID: sessionId,
      fields: [{ key: 'model', type: 'string', title: '选择生成模型', options: request.questions[0].options }] } } });
    await resume.promise;
    return '已收到模型选择。';
  });
  engine.replyForm.mockImplementation(async () => { resume.resolve(); });
  resetManagedCanvas({ dragHistorySnapshot: null });
  stubManagedProjectSave('question-project');
});
afterEach(() => {
  if (runId) { cancelCanvasAgentRun(runId); canvasAgentApprovalStore.deleteRun(runId); }
  runId = undefined;
  vi.restoreAllMocks();
});

it.each(['manual', 'auto', 'full'] as const)('waits for an explicit question answer in %s mode and resumes only once', async (executionMode) => {
  const first = await runCanvasAgentTurn({ projectId: 'question-project', model, executionMode, message: '帮我生成图片' });
  runId = first.runId;
  expect(first.status).toBe('awaiting-approval');
  expect(first.approvals).toEqual([expect.objectContaining({ toolName: 'request_user_input', id: 'choose-model' })]);
  expect(engine.send).toHaveBeenCalledOnce();
  expect(useCanvasStore.getState().nodes).toEqual([]);
  await expect(resolveCanvasAgentApproval({ runId: first.runId, approvalId: 'choose-model', approve: true, model })).rejects.toThrow(/回答问题/);
  expect(() => answerAgentUserInput({ projectId: 'question-project', runId: first.runId, callId: 'choose-model' }, request, { 'field-0': 'invented-model' })).toThrow();
  const binding = { projectId: 'question-project', runId: first.runId, callId: 'choose-model' };
  answerAgentUserInput(binding, request, { 'field-0': request.questions[0].options[0].value });
  const completed = await resolveCanvasAgentApproval({ runId: first.runId, approvalId: 'choose-model', approve: true, model });
  expect(completed.status).toBe('completed');
  expect(completed.finalText).toBe('已收到模型选择。');
  expect(engine.send).toHaveBeenCalledOnce();
  expect(engine.replyForm).toHaveBeenCalledExactlyOnceWith({ sessionId: engine.send.mock.calls[0][0].sessionId,
    formId: 'choose-model', answer: { model: request.questions[0].options[0].value } });
  // Repeated card delivery/submit keeps the completed result and does not invoke
  // the provider again or turn an answer into another generation submission.
  answerAgentUserInput(binding, request, { 'field-0': request.questions[0].options[0].value });
  const repeated = await resolveCanvasAgentApproval({ runId: first.runId, approvalId: 'choose-model', approve: true, model });
  expect(repeated.status).toBe('completed');
  expect(engine.send).toHaveBeenCalledOnce();
  expect(engine.replyForm).toHaveBeenCalledOnce();
  expect(useCanvasStore.getState().nodes).toEqual([]);
});
