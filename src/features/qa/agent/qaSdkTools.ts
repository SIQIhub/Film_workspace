import { tool } from '@/features/agents/application/scopedAgentToolDefinition';
import type { CanvasAgentContext, CanvasAgentToolEvent } from '@/features/canvas/agent/domain/agentModel';
import {
  canvasAgentApprovalExecution,
  createAgentRequestFingerprint,
  createApprovalId,
} from '@/features/canvas/agent/application/agentApproval';
import { redactSensitiveValue } from '@/features/canvas/agent/application/agentRedaction';
import { qaInspectParameters, qaGetReportParameters, qaProposeFixParameters } from '../domain/types';
import { getReport, inspect, proposeFix } from '../application/canvasQaService';

function toolEvent(context: CanvasAgentContext, event: CanvasAgentToolEvent): void {
  context.onToolEvent?.({
    ...event,
    input: event.input === undefined ? undefined : redactSensitiveValue(event.input),
    output: event.output === undefined ? undefined : redactSensitiveValue(event.output),
    error: event.error === undefined ? undefined : redactSensitiveValue(event.error),
  });
}

function requiredToolCallId(details: { toolCall?: { callId?: string } } | undefined): string {
  const callId = details?.toolCall?.callId;
  if (!callId) throw new Error('Agent 工具调用缺少稳定 callId，已拒绝执行。');
  return callId;
}

export function createQaSdkTools(context: CanvasAgentContext, allowedToolNames?: readonly string[]) {
  const rejectDisallowedTool = (name: string): string | undefined => {
    if ((allowedToolNames === undefined || allowedToolNames.includes(name))
      && (context.allowedToolNames === undefined || context.allowedToolNames.includes(name))) return undefined;
    const error = `Tool ${name} is not allowed by the selected skill whitelist.`;
    toolEvent(context, { toolName: name, status: 'failed', error });
    return error;
  };

  const qaInspectTool = tool({
    name: 'qa_inspect',
    description: 'Run lightweight storyboard and canvas QA heuristics (continuity, prompts, bible alignment, asset bindings). Read-only; never submits paid generation.',
    parameters: qaInspectParameters,
    needsApproval: false,
    execute: async (input, _runContext, details) => {
      const denied = rejectDisallowedTool('qa_inspect');
      if (denied) return { ok: false, error: denied };
      const callId = details?.toolCall?.callId ?? `qa-inspect-${Date.now()}`;
      toolEvent(context, { toolName: 'qa_inspect', callId, status: 'executing', input });
      try {
        const report = await inspect(input);
        const toolOutput = {
          ok: true,
          report,
        };
        toolEvent(context, { toolName: 'qa_inspect', callId, status: 'succeeded', output: toolOutput });
        return toolOutput;
      } catch (error) {
        const message = redactSensitiveValue(error instanceof Error ? error.message : String(error));
        toolEvent(context, { toolName: 'qa_inspect', callId, status: 'failed', error: message });
        return { ok: false, error: message };
      }
    },
  });

  const qaGetReportTool = tool({
    name: 'qa_get_report',
    description: 'Fetch a stored QA report by reportId or the latest report for a batch-table or canvas nodeId.',
    parameters: qaGetReportParameters,
    needsApproval: false,
    execute: async (input, _runContext, details) => {
      const denied = rejectDisallowedTool('qa_get_report');
      if (denied) return { ok: false, error: denied };
      const callId = details?.toolCall?.callId ?? `qa-get-report-${Date.now()}`;
      toolEvent(context, { toolName: 'qa_get_report', callId, status: 'executing', input });
      try {
        const report = await getReport(input);
        const toolOutput = {
          ok: Boolean(report),
          report,
        };
        toolEvent(context, { toolName: 'qa_get_report', callId, status: 'succeeded', output: toolOutput });
        return toolOutput;
      } catch (error) {
        const message = redactSensitiveValue(error instanceof Error ? error.message : String(error));
        toolEvent(context, { toolName: 'qa_get_report', callId, status: 'failed', error: message });
        return { ok: false, error: message };
      }
    },
  });

  const qaProposeFixTool = tool({
    name: 'qa_propose_fix',
    description: 'Generate structured fix proposals (prompt edit, reference/asset binding, bridge shot, duration trim) for QA finding(s). Read-only proposal; applying changes requires separate approval via canvas_command and never auto-submits paid generation.',
    parameters: qaProposeFixParameters,
    needsApproval: true,
    execute: async (input, _runContext, details) => {
      const denied = rejectDisallowedTool('qa_propose_fix');
      if (denied) return { ok: false, error: denied };
      const callId = requiredToolCallId(details);
      const approvalId = createApprovalId(context.runId, 'qa_propose_fix', callId);
      const requestFingerprint = await createAgentRequestFingerprint('qa_propose_fix', input);
      toolEvent(context, { toolName: 'qa_propose_fix', callId, status: 'executing', input });
      try {
        const execution = await canvasAgentApprovalExecution.executeOnce({
          approvalId,
          runId: context.runId,
          projectId: context.projectId,
          toolName: 'qa_propose_fix',
          callId,
          requestFingerprint,
          activeProjectId: context.getActiveProjectId?.(),
          execute: async () => proposeFix(input),
        });
        const result = execution.output;
        const toolOutput = {
          ok: true,
          ...result,
          execution: { receiptId: execution.receipt.id, replayed: execution.replayed },
        };
        toolEvent(context, { toolName: 'qa_propose_fix', callId, status: 'succeeded', output: toolOutput });
        return toolOutput;
      } catch (error) {
        const message = redactSensitiveValue(error instanceof Error ? error.message : String(error));
        toolEvent(context, { toolName: 'qa_propose_fix', callId, status: 'failed', error: message });
        return { ok: false, error: message };
      }
    },
  });

  return [qaInspectTool, qaGetReportTool, qaProposeFixTool];
}