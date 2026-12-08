import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';

const projectId = 'restart-project';
const runId = 'legacy-run';
const question = { questions: [{ id: 'title', title: 'Title?', options: [], allowCustom: true }] };
const toolCall = (name: string, args: unknown, callId = name) => ({ type: 'function_call' as const, name, callId, arguments: JSON.stringify(args) });
const legacyCall = (callId: string, displayName: string) =>
  toolCall('canvas_command', { type: 'node.rename', input: { nodeId: 'note', displayName } }, callId);
const calls = [legacyCall('rename-1', 'Name 1'), legacyCall('rename-2', 'Name 2'),
  toolCall('diagnostics', { operation: 'classify-error', error: 'timeout' }),
  toolCall('config_patch', { action: 'preview', settingsTarget: 'generation-network', networkRoute: 'direct' }),
  toolCall('prompting_vendor_card_get', { modelId: 'seedance' }), toolCall('request_user_input', question),
  toolCall('prompting_vendor_card_get', { modelId: 'missing-card-in-local-fixture' }, 'missing-card'),
];
const profile = (id: string) => ({ version: 2, id, name: id, baseUrl: 'http://127.0.0.1:44411', auth: { type: 'none' },
  operations: { chat: { method: 'POST', path: '/chat/completions', body: 'json', template: { messages: '{{messages}}', tools: '{{tools}}' },
    response: { mode: 'sync', outputs: [] } } }, models: [{ id, operations: ['chat'], params: [], capabilities: { supportsTools: true } }] });

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it.each(['run-state', 'approval-ledger'] as const)('restores one approved legacy action from %s without switching model, replaying a receipt, or approving its sibling', async (recoverySource) => {
  const values = new Map<string, string>();
  const storage = { getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value); }, removeItem: (name: string) => values.delete(name) };
  const requests = vi.fn(() => { throw new Error('Legacy approval must not start a model turn'); });
  const invoke = async (command: string, args: { skillId?: string; relativePath?: string }) => {
    const { listBundledDiskSkillsSync } = await import('@/commands/skillsFs');
    const skills = listBundledDiskSkillsSync(true);
    if (command === 'skills_fs_list') return skills;
    if (command === 'skills_fs_read_file' && args.relativePath === 'SKILL.md') {
      const skill = skills.find(entry => entry.skillId === args.skillId);
      if (skill) return { content: skill.entryContent, binary: false };
    }
    if (command.startsWith('opencode_') || command === 'external_agent_resolve_tool_call') return requests();
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('isTauri', true);
  vi.stubGlobal('window', { localStorage: storage, __TAURI_INTERNALS__: { invoke } });
  vi.stubGlobal('fetch', requests);

  const prepareGraph = async () => {
    const { useCanvasStore } = await import('@/stores/canvasStore');
    const { useProjectStore } = await import('@/stores/projectStore');
    useCanvasStore.setState({ nodes: [{ id: 'note', type: 'textAnnotationNode', position: { x: 0, y: 0 }, data: { content: 'Note' } }],
      edges: [], revision: 0, history: { past: [], future: [] }, dragHistorySnapshot: null });
    const save = vi.fn();
    useProjectStore.setState({ currentProjectId: projectId, saveCurrentProject: save, waitForProjectPersistence: vi.fn(async () => {}) });
    return { useCanvasStore, useProjectStore, save };
  };
  const models = async () => {
    const channels = await import('@/features/channels/store/channelStore');
    await channels.ensureChannelStoresHydrated();
    for (const id of ['original-model', 'new-model']) channels.saveChannelRecord(profile(id));
    const { getChannelCatalogProviders } = await import('@/features/channels/application/channelCatalog');
    const { buildChatModelCatalog } = await import('@/features/canvas/application/chatModelCatalog');
    const catalog = buildChatModelCatalog(getChannelCatalogProviders());
    return { channels, original: catalog.find(entry => entry.modelId === 'original-model')!, newer: catalog.find(entry => entry.modelId === 'new-model')! };
  };
  await prepareGraph();
  const { original } = await models();
  expect(original?.usable).toBe(true);
  const { AgentSessionRepository } = await import('../infrastructure/agentSessionRepository');
  const { prepareCanvasAgentToolApproval } = await import('./canvasAgentController');
  const { canvasAgentApprovalStore } = await import('./agentApproval');
  const repository = new AgentSessionRepository();
  const userMessage = { type: 'message' as const, role: 'user' as const, content: 'Rename canvas node' };
  const session = repository.createSession({ projectId, scope: 'canvas', modelRef: original.id, title: 'Old conversation' });
  await repository.createSdkSession(session.id).addItems([userMessage, ...calls]);
  const serializedState = JSON.stringify({ version: 1, originalInput: userMessage.content, history: [userMessage], currentTurn: 1,
    generatedItems: calls.map(rawItem => ({ type: 'function_call', rawItem })), pendingBatch: { calls, persistedSuffix: calls,
      decisions: Object.fromEntries(calls.map(call => [call.callId, { status: 'pending' }])), completedResults: {} } });
  const preferences = { image: { modelId: 'custom:selected-image:gpt-image-2.6', supportedResolutions: ['1024x1536'] } };
  const skillRoutingContext = { surface: 'canvas' as const, text: 'Rename canvas node and diagnose 配置', attachmentKinds: [], selectedNodeTypes: ['textAnnotationNode'] };
  const binding = { sessionId: session.id, projectId, serializedState, modelRef: original.id, executionMode: 'manual' as const,
    generationPreferences: preferences, skillRoutingContext, allowedToolNames: [...new Set(calls.map(call => call.name))] };
  const saved = repository.saveRunState({ ...binding, id: runId, status: 'awaiting_approval' });
  const approvals = await Promise.all(calls.map(call => prepareCanvasAgentToolApproval({ projectId, runId, callId: call.callId,
    toolName: call.name, arguments: JSON.parse(call.arguments), persist: false })));
  const records = approvals.map(item => item.record);
  canvasAgentApprovalStore.putRunRecovery(records, { ...binding, runId, createdAt: saved.createdAt,
    runtimeVersion: saved.runtimeVersion, agentDefinitionVersion: saved.agentDefinitionVersion, commandSchemaVersion: saved.commandSchemaVersion });
  repository.updateSessionMetadata(session.id, { executionMode: 'full' });
  if (recoverySource === 'approval-ledger') {
    const { createAgentCompressedStorage } = await import('../infrastructure/agentCompressedStorage');
    createAgentCompressedStorage(storage).removeItem('storyboard-copilot:canvas-agent:run-states:v1');
  }

  vi.resetModules();
  const { useCanvasStore, useProjectStore, save } = await prepareGraph();
  const { newer, channels } = await models();
  const { resolveCanvasAgentApproval, getCanvasAgentSessionMessages } = await import('./canvasAgentController');
  const { canvasAgentApprovalStore: reopened } = await import('./agentApproval');
  const approve = (approvalId = 'rename-1') => resolveCanvasAgentApproval({ runId, approvalId, approve: true, model: newer });
  expect(getCanvasAgentSessionMessages(session.id).map(message => message.text)).toEqual([userMessage.content]);
  useProjectStore.setState({ currentProjectId: 'wrong-project' });
  await expect(approve()).rejects.toThrow('项目已切换');
  useProjectStore.setState({ currentProjectId: projectId });
  channels.removeChannelRecord('original-model');
  await expect(approve()).rejects.toThrow('原回合选择的模型已不可用');
  expect(save).not.toHaveBeenCalled();
  channels.saveChannelRecord(profile('original-model'));
  reopened.update(records[0].id, { requestFingerprint: records[1].requestFingerprint });
  await expect(approve()).rejects.toThrow('工具、参数或项目与持久记录不一致');
  expect(save).not.toHaveBeenCalled();
  reopened.update(records[0].id, { requestFingerprint: records[0].requestFingerprint });

  const result = await approve();
  expect(result.status).toBe('awaiting-approval');
  expect(result.approvals.map(item => item.id).sort()).toEqual(calls.slice(1).map(call => call.callId).sort());
  expect(useCanvasStore.getState().nodes[0].data.displayName).toBe('Name 1');
  expect(save).toHaveBeenCalledOnce();
  const receipts = reopened.listReceiptsByRun(runId);
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({ approvalId: records[0].id, status: 'succeeded' });
  await approve();
  expect(reopened.listReceiptsByRun(runId)).toEqual(receipts);
  expect(save).toHaveBeenCalledOnce();
  expect(reopened.get(records[1].id)?.status).toBe('awaiting-approval');
  reopened.update(records[1].id, { expiresAt: Date.now() - 1 });
  await expect(approve('rename-2')).rejects.toThrow('已过期');
  const receiptFor = (callId: string) => reopened.listReceiptsByRun(runId)
    .find(receipt => receipt.approvalId === records.find(record => record.interruptionId === callId)?.id);
  const { useSettingsStore } = await import('@/stores/settingsStore');
  const originalNetwork = useSettingsStore.getState().generationNetworkSettings;
  const { answerAgentUserInput } = await import('./agentUserInput');
  for (const call of calls.slice(2)) {
    if (call.name === 'request_user_input') {
      await expect(approve(call.callId)).rejects.toThrow('请先在询问卡');
      expect(receiptFor(call.callId)).toBeUndefined();
      answerAgentUserInput({ projectId, runId, callId: call.callId }, question, { title: 'New title' });
    }
    await approve(call.callId);
    expect(receiptFor(call.callId)?.status, call.callId).toBe(call.callId === 'missing-card' ? 'failed' : 'succeeded');
  }
  expect(receiptFor('prompting_vendor_card_get')?.output).toMatchObject({ matched: true, matchedCardId: 'seedance' });
  expect(receiptFor('missing-card')?.output).toMatchObject({ ok: false, matched: false });
  expect(receiptFor('request_user_input')?.output).toEqual({ answers: { title: 'New title' } });
  expect(receiptFor('config_patch')?.output).toMatchObject({ ok: true });
  expect(useSettingsStore.getState().generationNetworkSettings).toEqual(originalNetwork);
  expect(save).toHaveBeenCalledOnce();
  expect(requests).not.toHaveBeenCalled();
});
