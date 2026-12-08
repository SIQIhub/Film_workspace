import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { AgentAssetVisualReview } from './agentAssetVisualReview';
import type { ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canvasGenerationFacade } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasAgentApprovalStore, createApprovalId } from './agentApproval';
import { canvasAgentBudgetLedger } from './agentBudget';
import { buildExternalCanvasMcpManifest, assertExternalCanvasToolAllowed } from './externalAgentToolManifest';
import type { ExternalAgentToolRequestInput } from './externalAgentToolRequest';
import type { CanvasCommandExecutionResult } from '@/features/canvas/domain/canvasCommands';
import {
  cancelExternalAgentToolRequest,
  prepareExternalAgentToolRequest,
  processExternalAgentToolRequest,
  resolveExternalAgentToolApproval,
} from './externalAgentCanvasBridge';
import type { ExternalAgentToolRequest } from '../domain/agentModel';
import { getScopedAgentTools } from '@/features/agents/application/scopedAgentTools';
import { stageCommands } from '@/features/stage/application/stageCommands';

const commandMocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  detectFaces: vi.fn(),
}));
vi.mock('@/commands/externalAgent', () => ({ resolveExternalAgentToolCall: commandMocks.resolve }));
vi.mock('@/commands/faceDetect', () => ({ detectImageFacesNative: commandMocks.detectFaces }));

function request(): ExternalAgentToolRequest {
  return {
    version: 1,
    runtime: 'codex',
    sessionId: 'session-1',
    turnId: 'turn-1',
    callId: 'call-1',
    toolName: 'canvas_command',
    arguments: { type: 'node.delete', input: { nodeIds: ['node-1'] } },
  };
}

function toolCall(callId: string, toolName: string, args: unknown, origin = request()): ExternalAgentToolRequestInput {
  return { ...origin, callId, toolName, arguments: args };
}

const approvalId = createApprovalId('turn-1', 'canvas_command', 'call-1');
const managedRequest = { ...request(), runtime: 'opencode' as const, sessionId: 'opencode-mcp-1' };
function preview(request: ExternalAgentToolRequestInput, allowedToolNames?: string[]) {
  return prepareExternalAgentToolRequest({ projectId: 'project-1', request, allowedToolNames });
}
function decide(request: ExternalAgentToolRequestInput, approve: boolean) {
  return resolveExternalAgentToolApproval({ projectId: 'project-1', request, approve });
}

function mockCanvasPersistence() {
  vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
  vi.spyOn(useProjectStore.getState(), 'waitForProjectPersistence').mockResolvedValue(undefined);
}

function pricePreparedApproval() {
  const approval = canvasAgentApprovalStore.get(approvalId);
  if (!approval) throw new Error('Missing prepared approval.');
  canvasAgentApprovalStore.update(approvalId, { impact: { ...approval.impact, estimatedCost: { value: 5, confidence: 'known' } } });
}

describe('external Agent Canvas approval bridge', () => {
  beforeEach(() => {
    commandMocks.resolve.mockReset().mockResolvedValue(undefined);
    commandMocks.detectFaces.mockReset().mockResolvedValue({
      imageWidth: 1024,
      imageHeight: 768,
      faces: [{ id: 'face-1', x: 100, y: 120, width: 200, height: 240, normX: 0.1, normY: 0.15, normW: 0.2, normH: 0.3, confidence: 0.98 }],
    });
    canvasAgentApprovalStore.deleteRun('turn-1');
    canvasAgentBudgetLedger.reset('project-1');
    canvasAgentBudgetLedger.setLimit('project-1', null);
    useProjectStore.setState({ currentProjectId: 'project-1' });
    useCanvasStore.setState((state) => ({
      ...state,
      nodes: [{
        id: 'node-1',
        type: 'tagNode',
        position: { x: 0, y: 0 },
        data: { displayName: 'Reference' },
      } as any],
      edges: [],
      selectedNodeId: null,
      revision: 0,
      history: { past: [], future: [] },
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([true, false])('records approved original images and completes all batches when first verdict is %s', async firstPass => {
    vi.stubGlobal('crypto', webcrypto);
    try {
      mockCanvasPersistence();
      const original = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
      useCanvasStore.setState({ nodes: [
        { id: 'group', type: CANVAS_NODE_TYPES.group, position: { x: 0, y: 0 }, data: { label: '资产', containerKind: 'asset-organizer' } },
        { id: 'scene', parentId: 'group', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 0, y: 0 },
          data: { displayName: '场景', assetType: 'scene', aspectRatio: '1:1', imageUrl: original } },
        { id: 'prop', parentId: 'group', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 0, y: 0 },
          data: { displayName: '道具', assetType: 'prop', aspectRatio: '1:1', imageUrl: original } },
      ] });
      const visualReview = new AgentAssetVisualReview('project-1', 'turn-1', 'vision');
      const run = async (callId: string, name: string, args: unknown, approve = true) => {
        const input = { projectId: 'project-1', scope: 'canvas' as const, selectedTurnModel: { supportsMultimodal: true } as ChatCatalogEntry,
          request: toolCall(callId, name, args, managedRequest), visualReview };
        await prepareExternalAgentToolRequest(input);
        return resolveExternalAgentToolApproval({ ...input, approve });
      };
      const record = (readId: string) => ({ groupId: 'group', batchIndex: 0, results: [{ nodeId: 'scene', passed: firstPass, reason: firstPass ? '构图符合分镜' : '遮挡场景主体', readId }] });
      expect(await run('plan', 'qa_asset_review_plan', { groupId: 'group' })).toMatchObject({ output: { images: [{ assetId: 'scene:image' }] } });
      expect(await run('denied', 'asset_read', { assetId: 'scene:image' }, false)).toMatchObject({ status: 'denied' });
      expect(await run('invented', 'qa_asset_review_record', record(crypto.randomUUID()))).toMatchObject({ status: 'error' });
      expect(await run('read', 'asset_read', { assetId: 'scene:image' })).toMatchObject({ status: 'approved' });
      const delivered = commandMocks.resolve.mock.lastCall![0].resolution;
      expect(delivered.image.data).toBe(original.split(',')[1]);
      const args = record(delivered.result.readId);
      const other = new AgentAssetVisualReview('project-1', 'another-turn', 'vision');
      await other.prepare('group');
      await expect(other.record(args)).rejects.toThrow('读取回执');
      expect(await run('save', 'qa_asset_review_record', args)).toMatchObject({ output: { status: 'needs-review',
        images: [{ assetId: 'prop:image', readId: delivered.result.readId }] } });
      expect(await run('save-prop', 'qa_asset_review_record', { groupId: 'group', batchIndex: 1,
        results: [{ nodeId: 'prop', passed: true, reason: '主体完整', readId: delivered.result.readId }] }))
        .toMatchObject({ output: { status: firstPass ? 'passed' : 'failed' } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['unknown', 'failed'])('preserves the %s home submission outcome and original job without resubmitting', async status => {
    const tool = getScopedAgentTools('home').find(tool => tool.name === 'home_generation_submit')!;
    const submit = vi.spyOn(tool, 'execute').mockResolvedValue({ status, taskId: 'pending', failure: { message: '上游未完成' } });
    const input = { projectId: 'home', scope: 'home' as const, request: {
      ...request(), runtime: 'opencode' as const, toolName: tool.name,
      arguments: { kind: 'image', model: 'selected', prompt: 'test', config: { size: null, aspectRatio: null, seconds: null } },
    } };
    await prepareExternalAgentToolRequest(input);
    const result = await resolveExternalAgentToolApproval({ ...input, approve: true });
    expect(result).toMatchObject({ status: 'error', output: { status, taskId: 'pending' }, error: '上游未完成' });
    expect(canvasAgentApprovalStore.get(result.approvalId)?.status).toBe(status);
    expect(submit).toHaveBeenCalledOnce();
  });

  it('rejects tools outside the selected whitelist before creating an approval, including normalized MCP commands', async () => {
    await expect(preview(request(), ['diagnostics'])).rejects.toThrow();
    expect(canvasAgentApprovalStore.listByRun('turn-1')).toEqual([]);
    const command: ExternalAgentToolRequestInput = { ...request(), toolName: 'node.delete', arguments: { nodeIds: ['node-1'] } };
    await expect(preview(command, [])).rejects.toThrow();
    expect(canvasAgentApprovalStore.listByRun('turn-1')).toEqual([]);
    expect(useCanvasStore.getState().nodes.map((node) => node.id)).toEqual(['node-1']);
  });

  it('executes registered MCP create/connect tools only after approval at the preview revision', async () => {
    const manifest = buildExternalCanvasMcpManifest(['canvas']);
    mockCanvasPersistence();
    const ids: string[] = [];
    for (const callId of ['create-source', 'create-target']) {
      const tool = assertExternalCanvasToolAllowed(manifest, 'node.create');
      const toolRequest = toolCall(callId, tool.name, {
        nodeType: 'imageNode', position: { x: ids.length * 600, y: 0 }, configuration: { prompt: callId },
      });
      const revision = useCanvasStore.getState().revision;
      await preview(toolRequest);
      expect(useCanvasStore.getState().revision).toBe(revision);
      expect(canvasAgentApprovalStore.get(createApprovalId('turn-1', 'canvas_command', callId)))
        .toMatchObject({ status: 'awaiting-approval', baseRevision: revision });
      const result = await decide(toolRequest, true);
      const output = result.output as CanvasCommandExecutionResult;
      expect(result.status).toBe('approved');
      expect(output).toMatchObject({ ok: true, revisionBefore: revision, revisionAfter: revision + 1 });
      if (!output.ok || !output.output.references.nodeId) throw new Error('Creation did not return a registered node reference.');
      ids.push(output.output.references.nodeId);
    }
    const edgeTool = assertExternalCanvasToolAllowed(manifest, 'edge.connect');
    const connect = toolCall('connect-created', edgeTool.name, { sourceNodeId: ids[0], targetNodeId: ids[1] });
    await preview(connect);
    expect(useCanvasStore.getState().edges).toEqual([]);
    const result = await decide(connect, true);
    expect(result).toMatchObject({ status: 'approved', output: { ok: true, revisionBefore: 2, revisionAfter: 3 } });
    expect(useCanvasStore.getState().edges).toEqual([expect.objectContaining({ source: ids[0], target: ids[1] })]);
    expect(commandMocks.resolve).toHaveBeenCalledTimes(3);
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
  });

  it('invalidates a stale revision without executing the registered command', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    useCanvasStore.setState({ revision: 1 });
    const result = await decide(toolRequest, true);
    expect(result.status).toBe('error');
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('conflicted');
    expect(useCanvasStore.getState()).toMatchObject({ revision: 1, nodes: [expect.objectContaining({ id: 'node-1' })], history: { past: [], future: [] } });
  });

  it('invalidates arguments changed after the preview without executing them', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    const changed = { ...toolRequest, arguments: { type: 'node.delete', input: { nodeIds: [] } } };
    expect(await decide(changed, true))
      .toMatchObject({ status: 'error', error: expect.stringContaining('arguments changed') });
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('conflicted');
    expect(useCanvasStore.getState().revision).toBe(0);
  });

  it('revokes stopped approvals and cannot recreate a pending card for them', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    cancelExternalAgentToolRequest({ projectId: 'project-1', request: toolRequest });
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('cancelled');
    const resumedPreview = await preview(toolRequest).catch(() => null);
    expect(resumedPreview).toBeNull();
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('cancelled');
    expect(await decide(toolRequest, true)).toMatchObject({ status: 'error' });
    expect(useCanvasStore.getState().revision).toBe(0);
    expect(canvasAgentBudgetLedger.get('project-1').reservations).toEqual({});
  });

  it('revokes approval preparations that finish after the turn was stopped', async () => {
    const toolRequest = request();
    const preparation = preview(toolRequest);
    cancelExternalAgentToolRequest({ projectId: 'project-1', request: toolRequest });
    expect(await preparation.catch(() => null)).toBeNull();
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('cancelled');
    expect(useCanvasStore.getState().revision).toBe(0);
  });

  it('does not interrupt an already executing write when pending cards expire', async () => {
    const toolRequest = request();
    vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
    vi.spyOn(useProjectStore.getState(), 'waitForProjectPersistence').mockImplementation(async () => {
      cancelExternalAgentToolRequest({ projectId: 'project-1', request: toolRequest });
    });
    await preview(toolRequest);
    expect(await decide(toolRequest, true)).toMatchObject({ status: 'approved' });
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('succeeded');
    expect(useCanvasStore.getState().nodes).toEqual([]);
  });

  it('settles the budget before native delivery and replays receipts without another edit or charge', async () => {
    const toolRequest = request();
    mockCanvasPersistence();
    await preview(toolRequest);
    pricePreparedApproval();
    commandMocks.resolve.mockRejectedValueOnce(new Error('native session closed'));
    await expect(decide(toolRequest, true)).rejects.toThrow(/native session closed/);
    const revision = useCanvasStore.getState().revision;
    expect(canvasAgentBudgetLedger.get('project-1')).toMatchObject({ spent: 5, reservations: {} });
    expect(await decide(toolRequest, true)).toMatchObject({ status: 'approved' });
    const duplicatePreview = await preview(toolRequest).catch(() => null);
    expect(duplicatePreview).toBeNull();
    expect(canvasAgentApprovalStore.listByRun('turn-1')).toEqual([expect.objectContaining({ id: approvalId, status: 'succeeded' })]);
    expect(useCanvasStore.getState()).toMatchObject({ nodes: [], revision });
    expect(canvasAgentBudgetLedger.get('project-1')).toMatchObject({ spent: 5, reservations: {} });
  });

  it('leaves a terminal ledger entry when budget rejection closes a tool call', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    pricePreparedApproval();
    canvasAgentBudgetLedger.setLimit('project-1', 0);
    expect(await decide(toolRequest, true))
      .toMatchObject({ status: 'error', error: expect.stringContaining('budget') });
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('failed');
    expect(canvasAgentBudgetLedger.get('project-1').reservations).toEqual({});
    expect(useCanvasStore.getState().revision).toBe(0);
  });

  it('creates the same persisted approval card used by the built-in Agent', async () => {
    const view = await preview(request());
    expect(view).toMatchObject({ id: 'call-1', toolName: 'canvas_command' });
    expect(canvasAgentApprovalStore.get(approvalId))
      .toMatchObject({ projectId: 'project-1', status: 'awaiting-approval' });
  });

  it('approves and executes a managed MCP node.create request with its independent tool name', async () => {
    const managedRequest = toolCall('call-1', 'node.create', {
      nodeType: 'tagNode', nodeId: 'managed-created', position: { x: 160, y: 80 },
    });
    mockCanvasPersistence();
    const view = await preview(managedRequest);
    expect(view.toolName).toBe('canvas_command');
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    const result = await decide(managedRequest, true);
    expect(result.status).toBe('approved');
    expect(useCanvasStore.getState().nodes).toHaveLength(2);
    expect(useCanvasStore.getState().nodes.some((node) => node.id === 'managed-created')).toBe(true);
    expect(commandMocks.resolve).toHaveBeenCalledWith(expect.objectContaining({
      callId: 'call-1', resolution: expect.objectContaining({ outcome: 'approved' }),
    }));
  });

  it('classifies deterministic tool workflows as persisted canvas writes', async () => {
    const toolRequest = toolCall('deterministic-tool-call', 'canvas_command', { type: 'node.tool.run', input: { nodeId: 'node-1', toolType: 'crop' } });
    await preview(toolRequest);
    expect(canvasAgentApprovalStore.get(createApprovalId('turn-1', 'canvas_command', toolRequest.callId)))
      .toMatchObject({ impact: { effect: 'canvas-write', externalSideEffect: false } });
  });

  it('describes result recovery as a canvas write without a new paid submission', async () => {
    const toolRequest = toolCall('recover-call-1', 'canvas_command', { type: 'generation.recover', input: { jobId: 'job-1', nodeIds: ['node-1'] } });
    const view = await preview(toolRequest);
    expect(view).toMatchObject({ impact: { effect: 'canvas-write', externalSideEffect: false } });
    expect(view.summary).toContain('不会提交生成 POST');
    expect(view.summary).toContain('不会产生新的生成费用');
  });

  it('returns a typed denial without changing canvas revision or history', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    const before = useCanvasStore.getState();
    const result = await decide(toolRequest, false);
    const after = useCanvasStore.getState();

    expect(result.status).toBe('denied');
    expect(after.revision).toBe(before.revision);
    expect(after.history).toEqual(before.history);
    expect(after.nodes).toEqual(before.nodes);
    expect(commandMocks.resolve).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      callId: 'call-1',
      resolution: expect.objectContaining({ outcome: 'denied', errorCode: 'user_denied' }),
    }));
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('rejected');
    const deniedPreview = await preview(toolRequest).catch(() => null);
    expect(deniedPreview).toBeNull();
    expect(canvasAgentApprovalStore.get(approvalId)?.status).toBe('rejected');
    expect(useCanvasStore.getState()).toMatchObject({ nodes: before.nodes, revision: before.revision, history: before.history });
  });

  it('returns a terminal error after application failure without changing canvas state', async () => {
    const toolRequest = toolCall('asset-call-1', 'asset_read', { assetId: 'node-1:image' });
    await preview(toolRequest);
    const { revision, history, nodes } = useCanvasStore.getState();
    const unchanged = structuredClone({ revision, history, nodes });

    const result = await decide(toolRequest, true);

    expect(result).toMatchObject({
      status: 'error',
      error: expect.stringMatching(/temporary resource/i),
    });
    expect(commandMocks.resolve).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 'session-1',
      callId: 'asset-call-1',
      resolution: expect.objectContaining({ outcome: 'error', errorCode: 'canvas_tool_failed' }),
    }));
    const after = useCanvasStore.getState();
    expect({ revision: after.revision, history: after.history, nodes: after.nodes }).toEqual(unchanged);

    commandMocks.resolve.mockRejectedValueOnce(new Error('native tool call already resolved'));
    await expect(decide(toolRequest, true)).rejects.toThrow(/already resolved/i);
    expect(useCanvasStore.getState()).toMatchObject(unchanged);
  });

  it.each([
    ['succeeded', 'succeeded', 'succeeded'],
    ['recoverable_wait', 'recoverable', 'accepted'],
    ['failed', 'failed', 'failed'],
  ] as const)('returns the approved generation task status %s to the managed tool without resubmission', async (status, outcome, receiptStatus) => {
    const canvas = useCanvasStore.getState();
    const source = canvas.addNode(CANVAS_NODE_TYPES.imageEdit, { x: 0, y: 0 }, {});
    const submit = vi.spyOn(canvasGenerationFacade, 'submit').mockImplementation(async () => {
      canvas.updateNodeData(source, { generationLastJobId: 'original-job', generationJobState: status,
        generationError: status === 'failed' ? '原任务未能生成图片' : undefined, imageUrl: status === 'succeeded' ? 'original.png' : undefined });
      return { status: 'accepted', acceptedNodeIds: [source], outcomes: [{ ok: true, nodeId: source, jobIds: ['original-job'], resultNodeIds: [source] }] };
    });
    const read = vi.spyOn(canvasGenerationFacade, 'getStatus');
    const req = toolCall('generation-run', 'generation.submit', { nodeIds: [source] }, managedRequest);
    await preview(req);
    const result = await decide(req, true);
    expect(submit).toHaveBeenCalledOnce();
    expect(read.mock.calls.some(([, , query]) => query.jobId === 'original-job' && query.nodeId === source)).toBe(true);
    expect(result.output).toMatchObject({ followThrough: { outcome,
      inputNodeIds: [source], resultNodeIds: status === 'succeeded' ? [source] : [], attempts: 1 } });
    expect(canvasAgentApprovalStore.getReceiptById(result.receiptId!)?.status).toBe(receiptStatus);
    if (status === 'failed') {
      expect(result.error).toBe('原任务未能生成图片');
      expect(await decide(req, true)).toMatchObject({ status: 'error', error: expect.stringContaining('需要生成新的审批') });
    } else expect((await decide(req, true)).output).toEqual(result.output);
    expect(submit).toHaveBeenCalledOnce();
  });

  it('throws when the terminal resolution cannot be delivered to the native session', async () => {
    const toolRequest = request();
    await preview(toolRequest);
    commandMocks.resolve.mockRejectedValueOnce(new Error('native session closed'));

    await expect(decide(toolRequest, false)).rejects.toThrow(/native session closed/i);
    expect(useCanvasStore.getState()).toMatchObject({ revision: 0, history: { past: [], future: [] } });
  });

  it('approves and executes prompting_vendor_card_get through the external MCP bridge', async () => {
    const manifest = buildExternalCanvasMcpManifest(['prompting']);
    const tool = assertExternalCanvasToolAllowed(manifest, 'prompting_vendor_card_get');
    const vendorRequest = toolCall('vendor-card-1', tool.name, { modelId: 'seedance' });
    const view = await preview(vendorRequest, ['prompting_vendor_card_get']);
    expect(view.impact.effect).toBe('read');
    const result = await decide(vendorRequest, true);
    expect(result).toMatchObject({ status: 'approved', output: { ok: true, matched: true, modelId: 'seedance', matchedCardId: 'seedance' } });
  });

  it('approves and executes qa_*, clip_* (with omitted optional fields), and kb_search through the external MCP bridge', async () => {
    const manifest = buildExternalCanvasMcpManifest(['qa', 'clip', 'kb-read']);
    for (const name of ['qa_inspect', 'qa_get_report', 'qa_propose_fix', 'clip_add_media', 'clip_add_clip', 'clip_export_to_canvas', 'kb_search'] as const) {
      expect(() => assertExternalCanvasToolAllowed(manifest, name)).not.toThrow();
    }

    const qaReq = toolCall('qa-inspect-1', 'qa_inspect', { scope: 'project' });
    const qaView = await preview(qaReq, ['qa_inspect', 'qa_get_report', 'qa_propose_fix']);
    expect(qaView.impact.effect).toBe('read');
    const qaRes = await decide(qaReq, true);
    expect(qaRes).toMatchObject({ status: 'approved', output: { scope: 'project', findings: [] } });

    const qaFixReq = toolCall('qa-propose-fix-1', 'qa_propose_fix', { findingId: 'nonexistent-finding' });
    const qaFixView = await preview(qaFixReq, ['qa_inspect', 'qa_get_report', 'qa_propose_fix']);
    expect(qaFixView.impact.effect).toBe('read');
    const qaFixRes = await decide(qaFixReq, true);
    expect(qaFixRes.status).toBe('approved');
    expect(qaFixRes.output).toEqual({ proposals: [], notFoundFindingIds: ['nonexistent-finding'] });

    const addMediaReq = toolCall('clip-media-1', 'clip_add_media', { url: 'https://example.com/mcp.mp4', title: 'MCP Clip' });
    await preview(addMediaReq, ['clip_add_media', 'clip_add_clip', 'clip_export_to_canvas']);
    const mediaRes = await decide(addMediaReq, true);
    expect(mediaRes.status).toBe('approved');
    const mediaId = (mediaRes.output as { mediaId: string }).mediaId;
    expect(mediaId).toBeTruthy();

    const addClipReq = toolCall('clip-place-1', 'clip_add_clip', { mediaId });
    await preview(addClipReq, ['clip_add_clip']);
    const clipRes = await decide(addClipReq, true);
    expect(clipRes.status).toBe('approved');

    const exportReq = toolCall('clip-export-1', 'clip_export_to_canvas', { title: 'MCP Export' });
    const exportView = await preview(exportReq, ['clip_export_to_canvas']);
    expect(exportView.impact.effect).toBe('read');
    const exportRes = await decide(exportReq, true);
    expect(exportRes).toMatchObject({ status: 'approved', output: { export: { title: 'MCP Export' } } });
  });

  it('honors executionMode for opencode runtime and executes media_detect_faces, bible_*, and stage_*', async () => {
    mockCanvasPersistence();

    const process = (request: ExternalAgentToolRequestInput, executionMode: 'manual' | 'auto') =>
      processExternalAgentToolRequest({ projectId: 'project-1', request, executionMode });
    const faceReq = toolCall('face-call-1', 'media_detect_faces', { source: 'data:image/png;base64,AQID' }, managedRequest);
    const faceProcessed = await process(faceReq, 'manual');
    expect(faceProcessed.result?.status).toBe('approved');
    expect(faceProcessed.result?.output).toMatchObject({
      imageWidth: 1024,
      faces: [expect.objectContaining({ id: 'face-1' })],
    });
    expect(commandMocks.detectFaces).toHaveBeenCalledWith(expect.objectContaining({ source: 'data:image/png;base64,AQID' }));

    const bibleManualReq = toolCall('bible-manual-1', 'bible_upsert', {
      kind: 'character', title: 'Aria', body: 'Silver-haired pilot',
    }, managedRequest);
    const manualProcessed = await process(bibleManualReq, 'manual');
    expect(manualProcessed.result).toBeUndefined();

    const bibleAutoReq = { ...bibleManualReq, callId: 'bible-auto-1' };
    const autoProcessed = await process(bibleAutoReq, 'auto');
    expect(autoProcessed.result?.status).toBe('approved');
    expect(autoProcessed.result?.output).toMatchObject({
      entry: expect.objectContaining({ kind: 'character', title: 'Aria' }),
    });

    const createdStage = stageCommands.create({ name: 'MCP Stage' });
    const stageQueryReq = toolCall('stage-query-1', 'stage_query', { nodeId: createdStage.nodeId }, managedRequest);
    const stageQueryProcessed = await process(stageQueryReq, 'manual');
    expect(stageQueryProcessed.result?.status).toBe('approved');
    expect(stageQueryProcessed.result?.output).toMatchObject({ nodeId: createdStage.nodeId });
  });
});
