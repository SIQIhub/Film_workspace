import { resolveExternalAgentToolCall, type ExternalAgentToolResolution } from '@/commands/externalAgent';
import { detectImageFacesNative } from '@/commands/faceDetect';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { buildCanvasAssetCatalog } from '@/features/canvas/application/canvasAssetCatalog';
import { imageUrlToDataUrl } from '@/features/canvas/application/imageData';
import { getAssetPortableSource, resolveAsset } from '@/features/assets/application/assetCatalog';
import { CANVAS_COMMAND_VERSION, type CanvasCommand } from '@/features/canvas/domain/canvasCommands';
import { useCanvasStore } from '@/stores/canvasStore';
import { closeCanvasHistoryGroup, withCanvasHistoryAgentTurn } from '@/stores/canvasHistory';
import { useProjectStore } from '@/stores/projectStore';
import { resolveAgentDefaults } from '@/stores/settingsStore';
import { configPatchParameters, executeAgentConfigPatch, getAgentGenerationNetworkRevision, getAgentProviderRevision } from './agentConfigPatch';
import { diagnosticsParameters, executeAgentDiagnostics } from './agentDiagnostics';
import {
  canvasAgentApprovalExecution,
  canvasAgentApprovalStore,
  createAgentRequestFingerprint,
  createApprovalId,
  createIdempotencyKey,
  findRecoverableGenerationSubmit,
  recoverUnknownGenerationSubmit,
  type AgentApprovalRecord,
} from './agentApproval';
import { canvasAgentBudgetLedger } from './agentBudget';
import { canvasAgentRollbackStore } from './agentCanvasRollback';
import { prepareCanvasAgentToolApproval, type AgentApprovalView } from './canvasAgentController';
import { redactSensitiveValue } from './agentRedaction';
import { followAcceptedGeneration } from '../infrastructure/canvasSdkGeneration';
import type { CanvasGenerationSubmitResult } from '@/features/canvas/application/canvasGenerationFacade';
import type { CanvasCommandExecutionResult } from '@/features/canvas/domain/canvasCommands';
import { isAgentImageReadTool, MAX_AGENT_MEDIA_FILE_BYTES } from './agentMediaResolver';
import type { ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import { createKnowledgeModelPort } from '@/features/knowledge/infrastructure/chatKnowledgeModel';
import type { AgentScope, ExternalAgentToolRequest } from '../domain/agentModel';
import { shouldAutomaticallyResolveAgentApproval, type CanvasAgentExecutionMode } from './agentAutoApprovalPolicy';
import { normalizeExternalAgentToolRequest, type ExternalAgentToolRequestInput } from './externalAgentToolRequest';
import { mediaDetectFacesParameters, vendorCardGetParameters } from './externalAgentToolManifest';
import { getReport, inspect, proposeFix } from '@/features/qa/application/canvasQaService';
import { externalQaInspect, qaGetReportParameters, externalQaProposeFix } from '@/features/qa/domain/types';
import { vendorCardDetails } from '@/features/prompting/vendorCards/summarizeVendorCardForSkill';
import { createKnowledgeAgentTools } from '@/features/knowledge/application/knowledgeAgentTools';
import { ensureKnowledgeService } from '@/features/knowledge/application/ensureKnowledgeService';
import { CLIP_AGENT_TOOL_NAMES, CLIP_EXTENDED_TOOL_NAMES } from '@/features/clip/application/oscClipEditingHost';
import { getScopedAgentTools, inspectScopedAgentTool } from '@/features/agents/application/scopedAgentTools';
import { type AgentAssetVisualReview, visualReviewPlanArgs, visualReviewRecordArgs } from './agentAssetVisualReview';

function activeToolProject(projectId: string, scope?: AgentScope): string | null {
  if (scope === 'home' || (scope === 'clip' && projectId === 'clip')) return projectId;
  return useProjectStore.getState().currentProjectId;
}

export interface ExternalAgentToolExecutionResult {
  approvalId: string;
  receiptId?: string;
  output?: unknown;
  error?: string;
  submissionUnknown?: boolean;
  status: 'approved' | 'denied' | 'error';
}

const preparingApprovals = new Map<string, Set<{ projectId: string; cancelled: boolean }>>();

/** Revoke pending authority without interrupting an operation that has already started. */
export function cancelExternalAgentToolRequest(input: {
  projectId: string;
  request: ExternalAgentToolRequestInput;
  scope?: AgentScope;
}): void {
  const request = normalizeExternalAgentToolRequest(input.request, input.scope);
  const approvalId = createApprovalId(request.turnId, request.toolName, request.callId);
  for (const pending of preparingApprovals.get(approvalId) ?? []) {
    if (pending.projectId === input.projectId) pending.cancelled = true;
  }
  const approval = canvasAgentApprovalStore.get(approvalId);
  if (!approval || approval.projectId !== input.projectId) return;
  if (['proposed', 'awaiting-approval', 'approved'].includes(approval.status)) {
    canvasAgentApprovalStore.update(approvalId, { status: 'cancelled' });
    canvasAgentBudgetLedger.release(input.projectId, approvalId);
  }
}

class ExternalAgentResolutionDeliveryError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original));
    this.name = 'ExternalAgentResolutionDeliveryError';
  }
}

async function deliverExternalToolResolution(
  request: ExternalAgentToolRequest,
  resolution: ExternalAgentToolResolution,
): Promise<void> {
  try {
    await resolveExternalAgentToolCall({
      sessionId: request.sessionId,
      callId: request.callId,
      resolution,
    });
  } catch (error) {
    throw new ExternalAgentResolutionDeliveryError(error);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

type ApprovalToolCall = Pick<ExternalAgentToolRequest, 'turnId' | 'callId' | 'toolName' | 'arguments'>
  & { runtime: ExternalAgentToolRequest['runtime'] | 'legacy-local' };

function commandFromArguments(value: unknown): CanvasCommand {
  if (!isRecord(value) || typeof value.type !== 'string' || !isRecord(value.input)) {
    throw new Error('External Agent canvas_command arguments are invalid.');
  }
  return {
    type: value.type,
    version: CANVAS_COMMAND_VERSION,
    input: value.input,
  } as CanvasCommand;
}

function toolSuccess(output: unknown): boolean {
  return !isRecord(output) || output.ok !== false;
}

async function persistCanvas(projectId: string): Promise<void> {
  const project = useProjectStore.getState();
  if (project.currentProjectId !== projectId) throw new Error('The active project changed before persistence.');
  const canvas = useCanvasStore.getState();
  project.saveCurrentProject(canvas.nodes, canvas.edges, canvas.currentViewport, canvas.history);
  await project.waitForProjectPersistence(projectId);
}

async function executeCanvasCommand(
  request: ApprovalToolCall,
  approval: AgentApprovalRecord,
  signal?: AbortSignal,
): Promise<unknown> {
  const command = commandFromArguments(request.arguments);
  const definition = canvasCommandRegistry.getDefinition(command.type);
  const turnId = JSON.stringify([approval.projectId, request.turnId]);
  const historyGroupId = definition.effect === 'graph' ? turnId : undefined;
  if (definition.effect !== 'graph' && approval.impact.effect !== 'read') {
    useCanvasStore.setState((state) => ({ history: closeCanvasHistoryGroup(state.history) }));
  }
  const graphWrite = approval.impact.effect === 'canvas-write'
    && (definition.effect === 'graph' || command.type === 'node.tool.run');
  const canvas = useCanvasStore.getState();
  const rollbackToken = graphWrite
    ? canvasAgentRollbackStore.begin(
        approval.projectId,
        approval.runId,
        canvas.revision,
        canvas.history.past.length,
      )
    : undefined;
  try {
    const result = await withCanvasHistoryAgentTurn(turnId, () =>
      canvasCommandRegistry.executeApproved(command, approval.baseRevision, 'agent', historyGroupId, { signal }));
    if ((request.runtime === 'opencode' || request.runtime === 'legacy-local') && command.type === 'generation.submit') {
      const submitted = result.ok ? result.output.value as CanvasGenerationSubmitResult : undefined;
      if (!submitted?.acceptedNodeIds.length) {
        const targets = command.input.nodeIds ?? [];
        const bound = useProjectStore.getState().currentProjectId === approval.projectId
          ? useCanvasStore.getState().nodes.filter(node => {
              if (!targets.includes(node.id) && node.data.generationAgentTurnId !== turnId) return false;
              const before = canvas.nodes.find(original => original.id === node.id);
              return node.data.generationJobId && node.data.generationJobId !== before?.data.generationJobId;
            }) : [];
        const rejected = submitted?.outcomes.filter(item => !item.ok) ?? [];
        const error = !result.ok ? result.error : {
          code: rejected.some(item => item.reason === 'failed') ? 'execution_failed' : 'invalid_command',
          message: rejected.map(item => item.message).join('\n') || '没有节点受理本次生成。',
        };
        return { ...result, ok: false, error, output: { references: {
          nodeIds: bound.map(node => node.id), jobIds: bound.map(node => node.data.generationJobId),
        } } };
      }
    }
    if (!result.ok) {
      if (rollbackToken) canvasAgentRollbackStore.discard(rollbackToken);
      return result;
    }
    if ((request.runtime === 'opencode' || request.runtime === 'legacy-local') && command.type === 'generation.status') {
      const jobId = result.output.references.jobId;
      const recovery = jobId && findRecoverableGenerationSubmit(canvasAgentApprovalStore, { projectId: approval.projectId,
        runId: approval.runId, nodeId: command.input.nodeId, jobId });
      if (jobId && recovery && useProjectStore.getState().currentProjectId === approval.projectId) {
        await recoverUnknownGenerationSubmit({ store: canvasAgentApprovalStore, receiptId: recovery.receiptId, projectId: approval.projectId,
          runId: approval.runId, target: { ...command.input, jobId }, executeStatus: async () => ({
            ...result, output: { ...result.output, references: { nodeId: command.input.nodeId, jobId } },
          }) });
      }
    }
    if (rollbackToken) {
      const history = useCanvasStore.getState().history;
      const historyDepthBefore = historyGroupId && history.past.at(-1)?.groupId === historyGroupId
        ? Math.max(0, history.past.length - 1)
        : undefined;
      canvasAgentRollbackStore.complete(rollbackToken, result.revisionAfter, historyDepthBefore);
    }
    if (approval.impact.effect === 'canvas-write' || command.type === 'director.record') {
      await persistCanvas(approval.projectId);
    }
    return rollbackToken ? { ...result, rollbackToken } : result;
  } catch (error) {
    if (rollbackToken) canvasAgentRollbackStore.discard(rollbackToken);
    throw error;
  }
}

async function executeMediaDetectFaces(argumentsValue: unknown): Promise<unknown> {
  return detectImageFacesNative(mediaDetectFacesParameters.parse(argumentsValue));
}

async function executeScopedTool(
  scope: AgentScope, request: ApprovalToolCall, approval: AgentApprovalRecord,
  signal?: AbortSignal, selectedTurnModel?: ChatCatalogEntry,
): Promise<unknown> {
  const parsed = inspectScopedAgentTool(scope, request.toolName, request.arguments ?? {});
  const output = await withCanvasHistoryAgentTurn(JSON.stringify([approval.projectId, approval.runId]), () =>
    parsed.tool.execute(parsed.input, { projectId: approval.projectId, runId: approval.runId,
      expectedRevision: approval.baseRevision, signal, selectedTurnModel,
      knowledgeModel: selectedTurnModel ? createKnowledgeModelPort(selectedTurnModel) : undefined }));
  if (scope === 'stage' && parsed.risk !== 'read' && !request.toolName.startsWith('kb_') && !request.toolName.startsWith('integration_')) {
    await persistCanvas(approval.projectId);
  }
  return output;
}

function currentConfigRevision(argumentsValue: unknown): string | null | undefined {
  if (!isRecord(argumentsValue)) return undefined;
  if (argumentsValue.settingsTarget === 'generation-network') {
    return getAgentGenerationNetworkRevision();
  }
  return typeof argumentsValue.providerId === 'string'
    ? getAgentProviderRevision(argumentsValue.providerId)
    : undefined;
}

function executeVendorCardGet(argumentsValue: unknown, requireMatch: boolean): unknown {
  const { modelId } = vendorCardGetParameters.parse(argumentsValue);
  const details = vendorCardDetails(modelId);
  return { ok: !requireMatch || Boolean(details.card), matched: Boolean(details.card), ...details };
}

async function executeKnowledgeReadOnly(toolName: 'kb_search' | 'kb_read', argumentsValue: unknown): Promise<unknown> {
  if (!isRecord(argumentsValue)) {
    throw new Error(`External Agent ${toolName} arguments are invalid.`);
  }
  const tool = createKnowledgeAgentTools(ensureKnowledgeService).find((candidate) => candidate.name === toolName);
  if (!tool || tool.mutates) {
    throw new Error(`External Agent knowledge tool ${toolName} is not read-only.`);
  }
  return redactSensitiveValue(await tool.handler(argumentsValue));
}

async function executeApprovedTool(
  request: ApprovalToolCall,
  approval: AgentApprovalRecord,
  signal?: AbortSignal, scope?: AgentScope, selectedTurnModel?: ChatCatalogEntry,
  receiveImage?: (image: NonNullable<ExternalAgentToolResolution['image']>) => void,
  attachedAssetIds?: ReadonlySet<string>,
  visualReview?: AgentAssetVisualReview,
): Promise<unknown> {
  if (scope && scope !== 'canvas' && request.toolName !== 'prompting_vendor_card_get' && !isAgentImageReadTool(request.toolName)) {
    return executeScopedTool(scope, request, approval, signal, selectedTurnModel);
  }
  switch (request.toolName) {
    case 'qa_asset_review_plan':
    case 'qa_asset_review_record': {
      if (request.runtime !== 'opencode' || scope !== 'canvas' || !selectedTurnModel?.supportsMultimodal || !visualReview) {
        throw new Error('请从当前画布的内置助手发起资产原图质检。');
      }
      signal?.throwIfAborted();
      return request.toolName === 'qa_asset_review_plan'
        ? visualReview.prepare(visualReviewPlanArgs.parse(request.arguments).groupId)
        : visualReview.record(visualReviewRecordArgs.parse(request.arguments), signal);
    }
    case 'canvas_command': return executeCanvasCommand(request, approval, signal);
    case 'diagnostics': return executeAgentDiagnostics(diagnosticsParameters.parse(request.arguments));
    case 'config_patch':
      if (approval.impact.effect === 'config-write') {
        useCanvasStore.setState((state) => ({ history: closeCanvasHistoryGroup(state.history) }));
      }
      return executeAgentConfigPatch(configPatchParameters.parse(request.arguments));
    case 'asset_read':
    case 'asset_view': {
      if (request.runtime !== 'opencode') {
        throw new Error('External image reads must use an explicitly attached, per-turn temporary resource.');
      }
      const allowedScope = request.toolName === 'asset_read' ? scope === 'canvas' : scope === 'home' || scope === 'stage';
      if (!allowedScope || !selectedTurnModel?.supportsMultimodal || !receiveImage) {
        throw new Error('请在原助手回合选择支持图片的模型。');
      }
      const checkAssetAuthority = () => {
        if (signal?.aborted || (scope !== 'home' && (activeToolProject(approval.projectId, scope) !== approval.projectId
            || canvasCommandRegistry.getRevision() !== approval.baseRevision))) {
          throw new Error('图片审批后项目或画布已变化，请重新批准。');
        }
      };
      checkAssetAuthority();
      const assetId = isRecord(request.arguments) ? request.arguments.assetId : undefined;
      if (typeof assetId !== 'string' || !assetId.trim()) throw new Error('请使用资产列表中的图片 ID。');
      const projectPrefix = 'project:' + approval.projectId + ':';
      const canvasId = scope === 'stage' && assetId.startsWith(projectPrefix) ? assetId.slice(projectPrefix.length) : assetId;
      const canvasAsset = scope === 'home' ? undefined : buildCanvasAssetCatalog(useCanvasStore.getState().nodes).find(asset => asset.id === canvasId);
      const libraryAsset = canvasAsset ? null : await resolveAsset(assetId);
      const libraryAllowed = scope === 'home' ? attachedAssetIds?.has(assetId)
        : libraryAsset?.projectId === approval.projectId || (scope === 'stage' && !libraryAsset?.projectId && attachedAssetIds?.has(assetId));
      const asset = canvasAsset ?? (libraryAsset && libraryAllowed ? {
        nodeId: libraryAsset.nodeId, title: libraryAsset.name, kind: libraryAsset.kind, url: libraryAsset.source,
      } : null);
      if (asset?.kind !== 'image') throw new Error('当前项目中找不到这张图片。');
      checkAssetAuthority();
      const source = await imageUrlToDataUrl(await getAssetPortableSource(asset.url));
      const match = /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,([A-Za-z0-9+/]+=*)$/i.exec(source);
      if (!match || match[2].length > Math.ceil(MAX_AGENT_MEDIA_FILE_BYTES / 3) * 4) {
        throw new Error('图片格式不受支持，或单张图片超过 10 MB。');
      }
      checkAssetAuthority();
      receiveImage({ mimeType: match[1].toLowerCase(), data: match[2] });
      return { assetId, nodeId: asset.nodeId, title: asset.title, kind: asset.kind,
        ...(request.toolName === 'asset_view' ? { name: asset.title } : {}) };
    }
    case 'media_detect_faces':
      return executeMediaDetectFaces(request.arguments);
    case 'prompting_vendor_card_get': return executeVendorCardGet(request.arguments, request.runtime === 'legacy-local');
    case 'qa_inspect': return inspect(externalQaInspect.parse(request.arguments));
    case 'qa_get_report': return getReport(qaGetReportParameters.parse(request.arguments));
    case 'qa_propose_fix': return proposeFix(externalQaProposeFix.parse(request.arguments));
    case 'kb_search':
    case 'kb_read':
      return executeKnowledgeReadOnly(request.toolName, request.arguments);
    case 'bible_list':
    case 'bible_upsert':
    case 'bible_delete':
    case 'bible_suggest_bindings':
      return executeScopedTool('canvas', request, approval, signal);
    case 'stage_query':
    case 'stage_command':
    case 'stage_direct':
      return executeScopedTool('stage', request, approval, signal, selectedTurnModel);
    default:
      if (request.runtime === 'opencode' && scope === 'canvas' && getScopedAgentTools(scope).some(tool => tool.name === request.toolName)) {
        return executeScopedTool(scope, request, approval, signal, selectedTurnModel);
      }
      if ([...CLIP_AGENT_TOOL_NAMES, ...CLIP_EXTENDED_TOOL_NAMES].some(name => name === request.toolName)) {
        return executeScopedTool('clip', request, approval, signal);
      }
      throw new Error(`Unsupported external Agent tool ${String(request.toolName)}.`);
  }
}

export async function prepareExternalAgentToolRequest(input: {
  projectId: string;
  request: ExternalAgentToolRequestInput;
  scope?: AgentScope;
  allowedToolNames?: readonly string[];
}): Promise<AgentApprovalView> {
  if (activeToolProject(input.projectId, input.scope) !== input.projectId) {
    throw new Error('The active project changed before external Agent approval.');
  }
  const request = normalizeExternalAgentToolRequest(input.request, input.scope);
  if (input.allowedToolNames !== undefined && !input.allowedToolNames.includes(request.toolName)) {
    throw new Error(`Tool ${request.toolName} is not allowed by the selected skill whitelist.`);
  }
  const approvalId = createApprovalId(request.turnId, request.toolName, request.callId);
  const preparation = { projectId: input.projectId, cancelled: false };
  const pending = preparingApprovals.get(approvalId) ?? new Set<typeof preparation>();
  pending.add(preparation);
  preparingApprovals.set(approvalId, pending);
  try {
    const prepared = await prepareCanvasAgentToolApproval({
      runId: request.turnId,
      projectId: input.projectId,
      callId: request.callId,
      toolName: request.toolName,
      arguments: request.arguments, scope: input.scope,
    });
    if (preparation.cancelled) {
      cancelExternalAgentToolRequest({ projectId: input.projectId, scope: input.scope, request });
      throw new Error('The external Agent turn stopped before approval was ready.');
    }
    if (activeToolProject(input.projectId, input.scope) !== input.projectId) {
      canvasAgentApprovalStore.update(approvalId, { status: 'conflicted' });
      throw new Error('The active project changed before external Agent approval.');
    }
    if (prepared.record.projectId !== input.projectId || prepared.record.status !== 'awaiting-approval') {
      throw new Error('The external Agent approval is already terminal.');
    }
    return prepared.view;
  } finally {
    pending.delete(preparation);
    if (pending.size === 0) preparingApprovals.delete(approvalId);
  }
}

/**
 * Same risk policy as the SDK: paid/destructive operations never auto-approve in auto mode.
 * When `request.runtime === 'opencode'`, honors the active `executionMode`
 * (`'manual' | 'auto' | 'full'`) via `shouldAutomaticallyResolveAgentApproval`
 * instead of forcing manual approval on read-only / auto-approved tools.
 */
export async function processExternalAgentToolRequest(input: {
  projectId: string;
  request: ExternalAgentToolRequestInput;
  scope?: AgentScope;
  executionMode?: CanvasAgentExecutionMode;
  allowedToolNames?: readonly string[];
  signal?: AbortSignal;
}): Promise<{ approval: AgentApprovalView; result?: ExternalAgentToolExecutionResult }> {
  const request = normalizeExternalAgentToolRequest(input.request, input.scope);
  const effectiveMode: CanvasAgentExecutionMode = input.executionMode
    ?? (request.runtime === 'opencode'
      ? resolveAgentDefaults({}).executionMode
      : 'manual');
  const approval = await prepareExternalAgentToolRequest({ ...input, request });
  const record = canvasAgentApprovalStore.get(createApprovalId(request.turnId, request.toolName, request.callId));
  const automatic = Boolean(
    record && (
      request.runtime === 'opencode'
        ? shouldAutomaticallyResolveAgentApproval({ record }, effectiveMode)
        : input.executionMode !== undefined && shouldAutomaticallyResolveAgentApproval({ record }, input.executionMode)
    ),
  );
  return automatic
    ? { approval, result: await resolveExternalAgentToolApproval({ ...input, request, approve: true }) }
    : { approval };
}

export async function resolveExternalAgentToolApproval(input: {
  projectId: string;
  request: ExternalAgentToolRequestInput;
  scope?: AgentScope;
  approve: boolean;
  selectedTurnModel?: ChatCatalogEntry;
  visualReview?: AgentAssetVisualReview;
  attachedAssetIds?: ReadonlySet<string>;
  signal?: AbortSignal;
}): Promise<ExternalAgentToolExecutionResult> {
  const request = normalizeExternalAgentToolRequest(input.request, input.scope);
  return executeAgentToolApproval({ ...input, request }, resolution => deliverExternalToolResolution(request, resolution));
}

interface ToolApprovalInput {
  projectId: string;
  request: ApprovalToolCall;
  scope?: AgentScope;
  approve: boolean;
  selectedTurnModel?: ChatCatalogEntry;
  visualReview?: AgentAssetVisualReview;
  attachedAssetIds?: ReadonlySet<string>;
  signal?: AbortSignal;
}

/** The saved approval uses its original argument fingerprint and has no live engine to receive a reply. */
export function executeSavedAgentToolApproval(input: Omit<ToolApprovalInput, 'request' | 'approve'> & {
  request: Omit<ApprovalToolCall, 'runtime'>;
}): Promise<ExternalAgentToolExecutionResult> {
  return executeAgentToolApproval({ ...input, approve: true, request: { ...input.request, runtime: 'legacy-local' } });
}

async function executeAgentToolApproval(input: ToolApprovalInput, deliver?: (resolution: ExternalAgentToolResolution) => Promise<void>): Promise<ExternalAgentToolExecutionResult> {
  const approvalId = createApprovalId(input.request.turnId, input.request.toolName, input.request.callId);
  let approval: AgentApprovalRecord | undefined;
  try {
    approval = canvasAgentApprovalStore.get(approvalId);
    if (!approval || approval.projectId !== input.projectId) {
      throw new Error('The external Agent approval no longer exists.');
    }
    const fingerprint = await createAgentRequestFingerprint(input.request.toolName, input.request.arguments);
    if (fingerprint !== approval.requestFingerprint) {
      canvasAgentApprovalStore.update(approval.id, { status: 'conflicted' });
      throw new Error('External Agent tool arguments changed after approval preview.');
    }
    if (activeToolProject(input.projectId, input.scope) !== input.projectId) {
      canvasAgentApprovalStore.update(approval.id, { status: 'conflicted' });
      throw new Error('The active project changed before external Agent tool resolution.');
    }
    const approvedRequest = approval;

    if (!input.approve) {
      canvasAgentApprovalExecution.decide(approval.id, false);
      canvasAgentBudgetLedger.release(input.projectId, approval.id);
      const resolution: ExternalAgentToolResolution = {
        outcome: 'denied',
        errorCode: 'user_denied',
        message: 'The user denied this Canvas operation.',
        revision: canvasCommandRegistry.getRevision(),
      };
      await deliver?.(resolution);
      return { approvalId, status: 'denied' };
    }

    if (approval.status === 'awaiting-approval' || approval.status === 'approved') {
      const budget = canvasAgentBudgetLedger.reserve(approval);
      if (!budget.allowed) {
        throw new Error(`Agent budget is insufficient; ${budget.remaining ?? 0} credits remain.`);
      }
      canvasAgentApprovalExecution.decide(approval.id, true);
    }
    const currentRevision = input.request.toolName === 'stage_command' ? useCanvasStore.getState().revision : canvasCommandRegistry.getRevision();
    const command = input.request.toolName === 'canvas_command' ? commandFromArguments(input.request.arguments) : undefined;
    const homeSubmit = input.request.toolName === 'home_generation_submit';
    let image: ExternalAgentToolResolution['image'];
    const execution = await canvasAgentApprovalExecution.executeOnce({
      approvalId: approval.id,
      runId: approval.runId,
      projectId: approval.projectId,
      toolName: input.request.toolName,
      callId: input.request.callId,
      requestFingerprint: fingerprint,
      activeProjectId: activeToolProject(input.projectId, input.scope),
      // Saved configuration changes bind to the configuration revision independently of canvas edits.
      currentRevision: input.request.runtime === 'legacy-local' && input.request.toolName === 'config_patch' ? undefined : currentRevision,
      currentConfigRevision: input.request.toolName === 'config_patch'
        ? currentConfigRevision(input.request.arguments)
        : undefined,
      safeRecovery: command?.type === 'generation.submit'
        ? { kind: 'generation-status', nodeIds: command.input.nodeIds ?? [], jobIds: [] }
        : undefined,
      execute: () => executeApprovedTool(input.request, approvedRequest, input.signal, input.scope,
        input.selectedTurnModel, value => { image = value; }, input.attachedAssetIds, input.visualReview),
      isSuccess: output => toolSuccess(output) && (!homeSubmit || (isRecord(output)
        && ['running', 'recoverable_wait', 'materializing', 'succeeded'].includes(String(output.status)))),
      isConflict: (output) => isRecord(output) && output.ok === false && (
        (isRecord(output.error) && output.error.code === 'revision_conflict')
        || (input.request.runtime === 'legacy-local' && input.request.toolName === 'config_patch' && (Array.isArray(output.issues) ? output.issues : [output.error])
          .some(issue => typeof issue === 'string' && /变化|版本|revision|重新(?:生成|预览)/i.test(issue)))),
      isAccepted: output => command?.type === 'generation.submit'
        || (homeSubmit && isRecord(output) && output.status !== 'succeeded'),
      isUnknownOutcome: output => isRecord(output) && (
        (homeSubmit && output.status === 'unknown')
        || (command?.type === 'generation.submit' && output.ok === false && isRecord(output.error)
          && output.error.code === 'execution_failed')),
    });
    let output = redactSensitiveValue(execution.output);
    let { status } = execution.receipt;
    if ((input.request.runtime === 'opencode' || input.request.runtime === 'legacy-local')
        && command?.type === 'generation.submit' && !execution.replayed && status === 'accepted') {
      const submit = execution.output as CanvasCommandExecutionResult;
      if (submit.ok) {
        const { outcomes } = submit.output.value as CanvasGenerationSubmitResult;
        const accepted = outcomes.filter(outcome => outcome.ok);
        const targets = accepted.flatMap(item => item.resultNodeIds.map(nodeId => {
          const node = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
          const current = node?.data.generationJobId || node?.data.generationLastJobId;
          // A submitted job stays bound to its own ID if the user starts other work on that node.
          const jobId = item.jobIds.find(job => job === current) ?? item.jobIds[0];
          return { nodeId, jobId };
        }));
        if (targets.length) {
          const followThrough = await followAcceptedGeneration({
            context: { projectId: approval.projectId, runId: approval.runId, signal: input.signal },
            callId: input.request.callId, inputNodeIds: accepted.map(item => item.nodeId), targets,
            execute: async (query, revision) => {
              if (useProjectStore.getState().currentProjectId !== approvedRequest.projectId) {
                return { ok: false, commandType: query.type, revisionBefore: revision, revisionAfter: revision,
                  error: { code: 'conflict', message: '项目已切换，原任务可在原项目查询。' } };
              }
              return canvasCommandRegistry.executeApproved(query, revision, 'agent', undefined, { signal: input.signal });
            },
          });
          status = followThrough.outcome === 'recoverable' ? 'accepted' : followThrough.outcome;
          output = redactSensitiveValue({ ...submit, followThrough });
        }
        canvasAgentApprovalStore.putReceipt({ ...execution.receipt, status, output, updatedAt: Date.now() });
        canvasAgentApprovalStore.update(approval.id, { status: status === 'failed' ? 'failed' : 'succeeded', receiptId: execution.receipt.id });
      }
    }
    const readReceipt = status === 'succeeded' && deliver && image && input.request.toolName === 'asset_read'
      && isRecord(output) && typeof output.assetId === 'string' && typeof output.nodeId === 'string'
      ? await input.visualReview?.prepareImageReceipt(output.assetId, output.nodeId, `data:${image.mimeType};base64,${image.data}`) : undefined;
    const imageExpired = isAgentImageReadTool(input.request.toolName) && input.request.runtime === 'opencode'
      && (!image || input.signal?.aborted || (input.scope !== 'home' && (activeToolProject(approval.projectId, input.scope) !== approval.projectId
        || canvasCommandRegistry.getRevision() !== approval.baseRevision)));
    const succeeded = (status === 'succeeded' || status === 'accepted') && !imageExpired;
    const failure = isRecord(output) ? output.error ?? output.failure ?? (status === 'failed' ? output.followThrough : undefined) : undefined;
    const failureMessage = isRecord(failure) && typeof failure.message === 'string'
      ? failure.message : status === 'unknown' ? '提交结果未知，请查询原任务。'
        : imageExpired ? '原图片读取授权已失效，请重新批准。' : '操作失败。';
    if (succeeded || status === 'unknown' || (isRecord(output) && output.followThrough)) canvasAgentBudgetLedger.commit(input.projectId, approval.id);
    else canvasAgentBudgetLedger.release(input.projectId, approval.id);
    const resolution: ExternalAgentToolResolution = {
      outcome: succeeded ? 'approved' : 'error',
      result: succeeded && readReceipt && isRecord(output) ? { ...output, readId: readReceipt.readId } : output,
      image: succeeded ? image : undefined,
      errorCode: succeeded ? undefined : execution.receipt.errorCode ?? (status === 'unknown' ? 'submission_unknown' : 'canvas_tool_failed'),
      message: succeeded ? undefined : failureMessage,
      revision: canvasCommandRegistry.getRevision(),
      receiptId: execution.receipt.id,
    };
    await deliver?.(resolution);
    if (succeeded) readReceipt?.delivered();
    return {
      approvalId,
      receiptId: execution.receipt.id,
      output,
      submissionUnknown: status === 'unknown',
      error: succeeded ? undefined : failureMessage,
      status: succeeded ? 'approved' : 'error',
    };
  } catch (error) {
    if (error instanceof ExternalAgentResolutionDeliveryError) {
      if (error.original instanceof Error) throw error.original;
      throw new Error(String(error.original));
    }
    if (input.request.runtime === 'legacy-local' && !canvasAgentApprovalStore.getReceipt(
      createIdempotencyKey(input.request.turnId, input.request.toolName, input.request.callId))) {
      if (approval) canvasAgentBudgetLedger.release(input.projectId, approval.id);
      throw error;
    }
    if (approval) {
      const current = canvasAgentApprovalStore.get(approval.id);
      if (current && ['succeeded', 'unknown'].includes(current.status)) {
        canvasAgentBudgetLedger.commit(input.projectId, approval.id);
      } else if (current?.status !== 'executing') {
        canvasAgentBudgetLedger.release(input.projectId, approval.id);
      }
      if (current && ['proposed', 'awaiting-approval', 'approved'].includes(current.status)) {
        canvasAgentApprovalStore.update(approval.id, { status: 'failed' });
      }
    }
    const rawMessage = error instanceof Error ? error.message : String(error);
    const redactedMessage = redactSensitiveValue(rawMessage);
    const message = typeof redactedMessage === 'string'
      ? redactedMessage
      : 'The Canvas operation failed.';
    await deliver?.({ outcome: 'error', errorCode: 'canvas_tool_failed', message, revision: canvasCommandRegistry.getRevision() });
    return { approvalId, status: 'error', error: message };
  }
}
