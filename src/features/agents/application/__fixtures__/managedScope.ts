import { vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as core from '@tauri-apps/api/core';
import * as engine from '@/commands/opencode';
import * as external from '@/commands/externalAgent';
import * as events from '@/features/canvas/agent/application/externalAgentEventAdapter';
import { listBundledDiskSkillsSync } from '@/commands/skillsFs';
import * as projects from '@/commands/projectState';
import * as web from '@/commands/webProjectState';
import type { ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import { useCanvasStore, type CanvasState } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof core>(), isTauri: vi.fn(), invoke: vi.fn(),
}));

type Send = Parameters<typeof engine.opencodeSendTurn>[0];
type Tool = (id: string, name: string, args: unknown) => Promise<external.ExternalAgentToolResolution>;

type ModelFields = Pick<ChatCatalogEntry, 'id' | 'providerId' | 'providerLabel' | 'modelId' | 'modelLabel'>
  & Partial<Pick<ChatCatalogEntry, 'supportsStreaming' | 'supportsMultimodal' | 'supportsReasoningSummary' | 'agentProtocol'>>;

export function managedModelFixture(fields: ModelFields): ChatCatalogEntry {
  return {
    supportsTools: true, supportsReasoningSummary: false, supportsToolSearch: false, usable: true,
    supportsStreaming: false, supportsMultimodal: false, agentProtocol: 'openai-chat-completions',
    ...fields,
  };
}

type CanvasFixtureInputs = Pick<CanvasState, 'dragHistorySnapshot' | 'activeDirectorStudioNodeId'>;

export function resetManagedCanvas(inputs: Partial<CanvasFixtureInputs> = {}): void {
  useCanvasStore.setState({ nodes: [], edges: [], revision: 0, history: { past: [], future: [] }, ...inputs });
}

export function stubManagedProjectSave(projectId: string): void {
  useProjectStore.setState({ currentProjectId: projectId, saveCurrentProject: vi.fn(), waitForProjectPersistence: vi.fn(async () => {}) });
}

export function managedBridgeFixture(status: Partial<engine.OpenCodeEngineStatus> = {}) {
  let handler: Parameters<typeof events.listenNormalizedExternalAgentEvents>[0] | undefined;
  let sessionListener: Parameters<typeof engine.listenOpenCodeSessionEvents>[0] | undefined;
  vi.spyOn(core, 'isTauri').mockReturnValue(true);
  const invoke = vi.spyOn(core, 'invoke');
  const mcpSessionId = status.mcpSessionId ?? 'scoped-mcp';
  const start = vi.spyOn(engine, 'opencodeEnsureStarted').mockResolvedValue({
    running: true, agents: [], skills: [], baseUrl: null, version: '2.4.3', error: null, ...status, mcpSessionId,
  });
  const createSession = vi.spyOn(engine, 'opencodeCreateSession').mockImplementation(async input => ({ id: 'native-' + input.id }));
  const interrupt = vi.spyOn(engine, 'opencodeInterruptSession').mockResolvedValue();
  vi.spyOn(engine, 'opencodeGetSessionMessages').mockResolvedValue([]);
  const send = vi.spyOn(engine, 'opencodeSendTurn').mockResolvedValue(undefined);
  const replies = vi.spyOn(external, 'resolveExternalAgentToolCall').mockResolvedValue();
  vi.spyOn(engine, 'listenOpenCodeSessionEvents').mockImplementation(async callback => {
    sessionListener = callback;
    return () => { sessionListener = undefined; };
  });
  vi.spyOn(events, 'listenNormalizedExternalAgentEvents').mockImplementation(async listener => {
    handler = listener;
    return () => { handler = undefined; };
  });
  return { start, createSession, interrupt, send, replies, invoke,
    hasToolListener: () => Boolean(handler),
    emitSession: (event: engine.OpenCodeSessionEventPayload) => sessionListener?.(event),
    emitNativeTool(turnId: string, toolCall: external.ExternalAgentToolCall) {
      handler?.(events.normalizeExternalAgentEvent({ runtime: 'opencode', schemaVersion: 1, sessionId: mcpSessionId,
        kind: 'toolRequested', turnId, message: null, data: null, toolCall }));
    },
    emitExternal: (event: Parameters<NonNullable<typeof handler>>[0]) => handler?.(event),
  };
}

export function managedScopeFixture() {
  const bridge = managedBridgeFixture();
  const interrupts = new Map<string, (reason: Error) => void>();
  const pending = new Map<string, (value: external.ExternalAgentToolResolution) => void>();
  const send = vi.fn<(request: Send, tool: Tool) => Promise<string>>().mockRejectedValue(new Error('Unscripted native turn'));
  bridge.invoke.mockImplementation(async (command, args) => {
    const skills = listBundledDiskSkillsSync(true);
    if (command === 'skills_fs_list') return skills;
    if (command === 'skills_fs_read_file' && args && 'skillId' in args) {
      const skill = skills.find(entry => entry.skillId === args.skillId);
      const file = args.relativePath;
      if (skill && typeof file === 'string' && file.split('/').every(segment => /^[\w.-]+$/.test(segment) && segment !== '..')) {
        const content = await readFile(path.join('src-tauri/resources/opencode/skills', skill.skillId, file), 'utf8');
        return { path: file, content, binary: false };
      }
    }
    throw new Error('Unexpected native command: ' + command);
  });
  vi.spyOn(projects, 'listProjectSummaries').mockImplementation(web.listWebProjectSummaries);
  vi.spyOn(projects, 'getProjectRecord').mockImplementation(web.getWebProjectRecord);
  vi.spyOn(projects, 'upsertProjectRecord').mockImplementation(web.upsertWebProjectRecord);
  const replyForm = vi.spyOn(engine, 'opencodeReplyForm').mockResolvedValue();
  bridge.interrupt.mockImplementation(async sessionId => {
    interrupts.get(sessionId)?.(new Error('Native turn interrupted'));
  });
  bridge.replies.mockImplementation(async ({ callId, resolution }) => {
    const resolve = pending.get(callId);
    if (!resolve) throw new Error('Unknown tool receipt: ' + callId);
    pending.delete(callId);
    resolve(resolution);
  });
  bridge.send.mockImplementation(async request => {
    const tool: Tool = (id, name, args) => new Promise((resolve, reject) => {
      if (!bridge.hasToolListener() || pending.has(id)) { reject(new Error('Missing subscription or duplicate call: ' + id)); return; }
      pending.set(id, resolve);
      bridge.emitNativeTool(request.turnId, { callId: id, name, input: args, requiresApproval: false });
    });
    const stopped = new Promise<never>((_resolve, reject) => interrupts.set(request.sessionId, reject));
    try { return { parts: [{ type: 'text', text: await Promise.race([stopped, send(request, tool)]) }] }; }
    finally { interrupts.delete(request.sessionId); }
  });
  return { ...bridge, send, replyForm };
}
