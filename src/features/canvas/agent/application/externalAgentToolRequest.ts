import { CANVAS_REGISTERED_COMMAND_TYPES } from '@/features/canvas/application/canvasCommandRegistry';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { ALL_EXTERNAL_CANVAS_TOOL_KINDS, assetVisualReviewTools, buildExternalCanvasMcpManifest } from './externalAgentToolManifest';
import { getScopedAgentTools } from '@/features/agents/application/scopedAgentTools';
import type { AgentScope, ExternalAgentToolRequest } from '../domain/agentModel';

export type ExternalAgentToolRequestInput = Omit<ExternalAgentToolRequest, 'toolName'> & { toolName: string };

let publishedTools: Set<string> | undefined;

/** All external entrypoints share the same command-to-approval envelope. */
export function normalizeExternalAgentToolRequest(request: ExternalAgentToolRequestInput, scope?: AgentScope): ExternalAgentToolRequest {
  const commandType = CANVAS_REGISTERED_COMMAND_TYPES.find((type) => type === request.toolName);
  if (commandType) {
    return { ...request, toolName: 'canvas_command', arguments: {
      type: commandType, version: CANVAS_COMMAND_VERSION, input: request.arguments,
    } };
  }
  if (request.toolName === 'canvas_command') {
    const args = request.arguments;
    if (!args || typeof args !== 'object' || !('type' in args) || !CANVAS_REGISTERED_COMMAND_TYPES.some(type => type === args.type)
      || !('input' in args) || !args.input || typeof args.input !== 'object' || Array.isArray(args.input)) {
      throw new Error('Unknown tool or invalid canvas_command arguments.');
    }
    return { ...request, arguments: { type: args.type, version: CANVAS_COMMAND_VERSION, input: args.input } };
  }
  // The managed tool list is resolved against the active entry and turn by the application.
  if (scope === 'canvas' && request.runtime === 'opencode' && assetVisualReviewTools.some(tool => tool.name === request.toolName)) return request;
  if (scope && request.runtime === 'opencode' && getScopedAgentTools(scope).some(tool => tool.name === request.toolName)) return request;
  publishedTools ??= new Set(buildExternalCanvasMcpManifest(ALL_EXTERNAL_CANVAS_TOOL_KINDS.filter(kind => kind !== 'canvas')).tools.map(tool => tool.name));
  if (publishedTools.has(request.toolName)) return request;
  throw new Error(`External Agent requested unknown tool ${request.toolName}.`);
}
