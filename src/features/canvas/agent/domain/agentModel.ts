import type { ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import type { KnowledgeModelPort } from '@/features/knowledge/domain/organize';
import type { AgentProviderContinuation } from '../application/agentProviderContinuation';
export const CANVAS_AGENT_RUNTIME_VERSION = 1 as const;
export const CANVAS_AGENT_DEFINITION_VERSION = 1 as const;
export const EXTERNAL_AGENT_EVENT_VERSION = 1 as const;
export type AgentScope = 'home' | 'canvas' | 'stage' | 'clip';

export type CanvasAgentRuntimeId = 'builtin' | 'codex' | 'claude';
export type ExternalAgentRuntimeId = Exclude<CanvasAgentRuntimeId, 'builtin'>;
export type ManagedOrExternalRuntimeId = ExternalAgentRuntimeId | 'opencode';

export type ExternalAgentAvailability =
  | 'ready'
  | 'not-installed'
  | 'login-required'
  | 'incompatible'
  | 'unavailable';

export interface ExternalAgentRuntimeDiagnostic {
  runtime: ExternalAgentRuntimeId;
  availability: ExternalAgentAvailability;
  version?: string;
  executableLabel?: string;
  detail?: string;
}

export interface ExternalAgentSessionReference {
  runtime: ExternalAgentRuntimeId;
  sessionId: string;
  threadId?: string;
}

export interface ExternalAgentToolRequest {
  version: typeof EXTERNAL_AGENT_EVENT_VERSION;
  runtime: ManagedOrExternalRuntimeId;
  sessionId: string;
  turnId: string;
  callId: string;
  toolName: string;
  arguments: unknown;
}

export type ExternalAgentEventV1 =
  | { version: 1; kind: 'session'; runtime: ManagedOrExternalRuntimeId; sessionId: string; threadId?: string }
  | { version: 1; kind: 'turn_started'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string }
  | { version: 1; kind: 'message_delta'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; delta: string }
  | { version: 1; kind: 'reasoning_summary_delta'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; delta: string }
  | { version: 1; kind: 'plan'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId?: string; delta: string; data?: unknown }
  | { version: 1; kind: 'progress'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId?: string; message?: string; data?: unknown }
  | { version: 1; kind: 'diagnostic'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId?: string; message?: string; data?: unknown }
  | { version: 1; kind: 'tool_requested'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; request: ExternalAgentToolRequest }
  | { version: 1; kind: 'tool_started'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; callId: string; toolName: string; input?: unknown }
  | { version: 1; kind: 'tool_completed'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; callId: string; toolName: string; output?: unknown }
  | { version: 1; kind: 'tool_failed'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; callId: string; toolName: string; error: string }
  | { version: 1; kind: 'completed'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId: string; finalText?: string }
  | { version: 1; kind: 'cancelled'; runtime: ManagedOrExternalRuntimeId; sessionId: string; turnId?: string }
  | { version: 1; kind: 'error'; runtime: ManagedOrExternalRuntimeId; sessionId?: string; turnId?: string; code: string; message: string };

export type AgentModelProtocol =
  | 'openai-responses'
  | 'openai-chat-completions'
  | 'anthropic-messages'
  | 'google-gemini';

export interface AgentModelCapabilities {
  protocol: AgentModelProtocol;
  tools: boolean;
  stream: boolean;
  vision: boolean;
  reasoningSummary: boolean;
  toolSearch: boolean;
}

export interface AgentModelReference {
  /** Local usage attribution only; never sent as a provider field. */
  contextSessionId?: string;
  catalogId: string;
  providerId: string;
  modelId: string;
  label: string;
  usable: boolean;
  notReadyReason?: string;
  capabilities: AgentModelCapabilities;
}

export type AgentMediaOrigin = 'canvas-asset' | 'upload';

/**
 * Transient media prepared for one Agent turn. `source` must never be persisted;
 * session history stores only the stable identifiers and bounded metadata below.
 */
export interface AgentTurnMediaInput {
  assetId: string;
  nodeId?: string;
  title: string;
  origin: AgentMediaOrigin;
  mimeType?: string;
  source: string;
}

export interface AgentSessionMediaReference {
  referenceId: string;
  runId: string;
  assetId: string;
  nodeId?: string;
  title: string;
  origin: AgentMediaOrigin;
  mimeType?: string;
  createdAt: number;
}

export type AgentSessionMediaAvailability = 'available' | 'missing';

export interface AgentSessionMediaReferenceView extends AgentSessionMediaReference {
  availability: AgentSessionMediaAvailability;
  /** Transient presentation source only. Never persist this view in session metadata or checkpoints. */
  previewSource?: string;
}

export type AgentModelContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; imageUrl: string; detail?: string };

export type AgentModelInputItem =
  | {
      type: 'message';
      role: 'system' | 'user' | 'assistant';
      content: AgentModelContentPart[];
      responseGroup?: string;
      continuation?: AgentProviderContinuation;
    }
  | {
      type: 'function_call';
      callId: string;
      name: string;
      namespace?: string;
      arguments: string;
      responseGroup?: string;
      continuation?: AgentProviderContinuation;
    }
  | {
      type: 'function_call_result';
      callId: string;
      name: string;
      namespace?: string;
      output: string;
      content?: AgentModelContentPart[];
    };

export interface AgentModelToolDefinition {
  name: string;
  namespace?: string;
  namespaceDescription?: string;
  description: string;
  parameters: Record<string, unknown>;
  strict: boolean;
  deferLoading?: boolean;
}

export interface AgentModelToolPolicy {
  mode: 'local-pruned' | 'responses-tool-search';
  deferredToolNames: string[];
  deferredNamespaces: string[];
}

export interface AgentModelTurnRequest {
  model: AgentModelReference;
  systemInstructions?: string;
  input: AgentModelInputItem[];
  tools: AgentModelToolDefinition[];
  toolPolicy?: AgentModelToolPolicy;
  toolChoice?: 'auto' | 'required' | 'none' | string;
  parallelToolCalls?: boolean;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
}

export interface AgentModelToolCall {
  callId: string;
  name: string;
  namespace?: string;
  arguments: string;
}

export interface AgentModelUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
}

export interface AgentModelTurnResponse {
  responseId: string;
  requestId?: string;
  text?: string;
  reasoningSummary?: string;
  continuation?: AgentProviderContinuation;
  toolCalls: AgentModelToolCall[];
  finishReason?: string;
  usage: AgentModelUsage;
  providerSummary?: Record<string, unknown>;
}

export type AgentModelStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_summary_delta'; delta: string }
  | { type: 'completed'; response: AgentModelTurnResponse };

export interface AgentModelTransport {
  getResponse(request: AgentModelTurnRequest, signal?: AbortSignal): Promise<AgentModelTurnResponse>;
  getStreamedResponse(
    request: AgentModelTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<AgentModelStreamEvent>;
}

export type AgentMessageContentPart =
  | { type: 'input_text'; text: string }
  | { type: 'output_text'; text: string }
  | { type: 'text'; text: string }
  | { type: 'refusal'; refusal: string }
  | { type: 'input_image'; image: unknown; detail?: string }
  | { type: 'image'; image: string; detail?: string }
  | { type: 'input_file'; file?: unknown }
  | { type: 'audio'; audio?: unknown };

export interface AgentMessageInputItem {
  id?: string;
  type?: 'message';
  role: 'user' | 'assistant' | 'system' | 'developer';
  status?: 'in_progress' | 'completed' | 'incomplete';
  content: string | AgentMessageContentPart[];
  providerData?: Record<string, unknown>;
}

export interface AgentFunctionCallItem {
  id?: string;
  type: 'function_call';
  callId: string;
  name: string;
  namespace?: string;
  arguments: string;
  status?: 'in_progress' | 'completed';
  providerData?: Record<string, unknown>;
}

export interface AgentFunctionCallResultItem {
  id?: string;
  type: 'function_call_result';
  callId: string;
  name: string;
  namespace?: string;
  status?: 'completed' | 'incomplete';
  output: any;
  providerData?: Record<string, unknown>;
}

export interface AgentReasoningItem {
  id?: string;
  type: 'reasoning';
  content: Array<{ type: 'input_text' | 'text'; text: string }>;
  providerData?: Record<string, unknown>;
}

export type AgentInputItem =
  | AgentMessageInputItem
  | AgentFunctionCallItem
  | AgentFunctionCallResultItem
  | AgentReasoningItem;

export interface SessionHistoryRewriteArgs {
  mutations: Array<{
    type: 'replace_function_call';
    callId: string;
    replacement: AgentFunctionCallItem;
  }>;
}

export type SessionHistoryTransaction =
  | { type: 'append_items'; items: AgentInputItem[] }
  | { type: 'replace_suffix'; expectedSuffix: AgentInputItem[]; replacement: AgentInputItem[] };

export interface SessionHistoryTransactionArgs {
  operationId: string;
  transaction: SessionHistoryTransaction;
}

export interface AgentSession {
  getSessionId(): Promise<string>;
  getItems(limit?: number): Promise<AgentInputItem[]>;
  addItems(items: AgentInputItem[]): Promise<void>;
  popItem(): Promise<AgentInputItem | undefined>;
  clearSession(): Promise<void>;
}

export interface SessionHistoryRewriteAwareSession extends AgentSession {
  applyHistoryMutations(args: SessionHistoryRewriteArgs): Promise<void>;
}

export interface SessionHistoryTransactionAwareSession extends AgentSession {
  applyHistoryTransaction(args: SessionHistoryTransactionArgs): Promise<void>;
}

export interface CanvasAgentToolEvent {
  toolName: string;
  callId?: string;
  status: 'awaiting-approval' | 'executing' | 'succeeded' | 'failed' | 'warning' | 'unknown';
  input?: unknown;
  output?: unknown;
  error?: string;
}

export interface CanvasAgentContext {
  projectId: string;
  runId: string;
  signal?: AbortSignal;
  /** Undefined preserves scope policy; an empty list denies all tools. */
  allowedToolNames?: readonly string[];
  selectedTurnModel?: ChatCatalogEntry;
  knowledgeModel?: KnowledgeModelPort;
  onToolEvent?: (event: CanvasAgentToolEvent) => void;
  getCanvasRevision?: () => number;
  getActiveProjectId?: () => string | null;
  persistCanvasCheckpoint?: () => Promise<void>;
  generationFollowThrough?: {
    maxAttempts?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
    wait?: (delayMs: number) => Promise<void>;
  };
}

export interface AgentModelRetryNotice { attempt: number; maxRetries?: number; status?: number }
