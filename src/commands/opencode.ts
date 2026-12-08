import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { ExternalAgentToolDefinition } from './externalAgent';
import { useSettingsStore } from '@/stores/settingsStore';

export const OPENCODE_SESSION_EVENT_NAME = 'opencode-session-event';

let turnQueue: Promise<void> | undefined;

export async function acquireOpenCodeTurn(signal?: AbortSignal, onWait?: () => void): Promise<() => void> {
  signal?.throwIfAborted();
  const previous = turnQueue;
  const slot = Promise.withResolvers<void>();
  turnQueue = slot.promise;
  const release = () => {
    if (turnQueue === slot.promise) turnQueue = undefined;
    slot.resolve();
  };
  if (!previous) return release;
  onWait?.();
  if (!signal) await previous;
  else {
    let cancel!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => { cancel = () => reject(signal.reason); });
    signal.addEventListener('abort', cancel, { once: true });
    try { await Promise.race([previous, cancelled]); }
    catch (error) { void previous.then(release); throw error; }
    finally { signal.removeEventListener('abort', cancel); }
  }
  return release;
}

export interface OpenCodeProviderModelSyncInput {
  id: string;
  modelId?: string;
  name?: string;
  contextLimit?: number;
  outputLimit?: number;
  reasoningEffort?: string;
}

export interface OpenCodeProviderSyncInput {
  id: string;
  name: string;
  package?: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  models: OpenCodeProviderModelSyncInput[];
}

export interface OpenCodeModelRefInput {
  providerId: string;
  id: string;
}

export interface OpenCodeFileAttachmentInput {
  uri: string;
  name?: string;
}

export interface OpenCodeAgentSummary {
  id: string;
  mode: string;
  hidden: boolean;
}

export interface OpenCodeSkillSummary {
  id: string;
  name: string;
}

export interface OpenCodeEngineStatus {
  running: boolean;
  baseUrl: string | null;
  version: string | null;
  agents: OpenCodeAgentSummary[];
  skills: OpenCodeSkillSummary[];
  mcpSessionId: string | null;
  error: string | null;
}

export interface OpenCodeSessionEventPayload {
  sessionId: string;
  event: string;
  data: unknown;
}

export interface OpenCodeGenerateTextResponse {
  text: string;
}

export async function opencodeEngineStatus(): Promise<OpenCodeEngineStatus> {
  if (!isTauri()) {
    return {
      running: false,
      baseUrl: null,
      version: null,
      agents: [],
      skills: [],
      mcpSessionId: null,
      error: 'OpenCode Sidecar requires Tauri desktop runtime.',
    };
  }
  return invoke<OpenCodeEngineStatus>('opencode_engine_status');
}

export async function opencodeEnsureStarted(input: {
  providers?: OpenCodeProviderSyncInput[];
  defaultModel?: string | null;
  tools?: ExternalAgentToolDefinition[];
  userMotionSkill?: boolean;
}): Promise<OpenCodeEngineStatus> {
  if (!isTauri()) {
    return opencodeEngineStatus();
  }
  return invoke<OpenCodeEngineStatus>('opencode_ensure_started', {
    network: useSettingsStore.getState().generationNetworkSettings,
    providers: input.providers ?? [],
    defaultModel: input.defaultModel ?? null,
    tools: input.tools ?? [],
    userMotionSkill: input.userMotionSkill,
  });
}

export async function opencodeCreateSession(input: {
  id?: string | null;
  title?: string | null;
  model?: OpenCodeModelRefInput | null;
}): Promise<{ id: string; [key: string]: unknown }> {
  return invoke<{ id: string; [key: string]: unknown }>('opencode_create_session', {
    id: input.id ?? null,
    title: input.title ?? null,
    model: input.model ?? null,
  });
}

export async function opencodeGetSessionMessages(sessionId: string): Promise<unknown[]> {
  if (!isTauri()) return [];
  return invoke<unknown[]>('opencode_get_session_messages', { sessionId });
}

export async function opencodeSendTurn(input: {
  turnId: string;
  sessionId: string;
  text: string;
  model?: OpenCodeModelRefInput | null;
  files?: OpenCodeFileAttachmentInput[];
  contextInstructions?: string | null;
}): Promise<unknown> {
  return invoke('opencode_send_turn', {
    turnId: input.turnId,
    sessionId: input.sessionId,
    text: input.text,
    model: input.model ?? null,
    files: input.files ?? [],
    contextInstructions: input.contextInstructions ?? null,
  });
}

export async function opencodeInterruptSession(sessionId: string, turnId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('opencode_interrupt_session', { sessionId, turnId });
}

export async function opencodeReplyPermission(input: {
  sessionId: string;
  requestId: string;
  decision: 'once' | 'always' | 'reject';
  message?: string | null;
}): Promise<void> {
  await invoke('opencode_reply_permission', {
    sessionId: input.sessionId,
    requestId: input.requestId,
    decision: input.decision,
    message: input.message ?? null,
  });
}

export async function opencodeReplyForm(input: {
  sessionId: string;
  formId: string;
  answer: unknown;
}): Promise<void> {
  await invoke('opencode_reply_form', {
    sessionId: input.sessionId,
    formId: input.formId,
    answer: input.answer,
  });
}

export async function opencodeGenerateText(input: {
  prompt: string;
  model: OpenCodeModelRefInput;
  parentTurnId?: string;
}): Promise<OpenCodeGenerateTextResponse> {
  return invoke<OpenCodeGenerateTextResponse>('opencode_generate_text', {
    ...input,
  });
}

export async function listenOpenCodeSessionEvents(
  handler: (payload: OpenCodeSessionEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) {
    return () => {};
  }
  return listen<OpenCodeSessionEventPayload>(OPENCODE_SESSION_EVENT_NAME, (event) => {
    handler(event.payload);
  });
}
