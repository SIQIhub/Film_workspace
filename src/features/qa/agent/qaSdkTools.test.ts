import { beforeEach, describe, expect, it } from 'vitest';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { createStoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import {
  canvasAgentApprovalExecution,
  canvasAgentApprovalStore,
  createAgentRequestFingerprint,
  createApprovalId,
  createApprovalRecord,
} from '@/features/canvas/agent/application/agentApproval';
import { prepareCanvasAgentToolApproval } from '@/features/canvas/agent/application/canvasAgentController';
import { assertExternalCanvasToolAllowed, buildExternalCanvasMcpManifest } from '@/features/canvas/agent/application/externalAgentToolManifest';
import { useCanvasStore } from '@/stores/canvasStore';
import { inspect } from '../application/canvasQaService';
import { resetQaReportsForTests } from '../application/qaReportRepository';
import { createQaSdkTools } from './qaSdkTools';

describe('qaSdkTools & MCP parity', () => {
  beforeEach(() => {
    resetQaReportsForTests();
    useCanvasStore.getState().setCanvasData([], []);
  });

  it('registers qa_propose_fix with needsApproval=true on both SDK and MCP manifests', () => {
    const tools = createQaSdkTools({
      projectId: 'proj-qa',
      runId: 'run-qa',
    });
    expect(tools.map((item) => item.name)).toEqual(['qa_inspect', 'qa_get_report', 'qa_propose_fix']);

    const mcpManifest = buildExternalCanvasMcpManifest(['qa']);
    expect(mcpManifest.tools.map((item) => item.name)).toEqual(['qa_inspect', 'qa_get_report', 'qa_propose_fix']);
    const mcpPropose = assertExternalCanvasToolAllowed(mcpManifest, 'qa_propose_fix');
    expect(mcpPropose.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(mcpPropose.description).toMatch(/Requires application approval/i);
  });

  it('executes qa_propose_fix through approval receipt gate, enforces skill whitelist, and validates arguments', async () => {
    const row = createStoryboardRow(1, {
      id: 'shot-sdk-1',
      shotSize: '近景',
      plotDescription: '侦探在雨夜街角抬头',
      imageGenerationPrompt: '',
    });
    const node = {
      id: 'table-sdk',
      type: CANVAS_NODE_TYPES.batchTable,
      position: { x: 0, y: 0 },
      data: {
        batchTable: {
          operation: 'creative' as const,
          concurrency: 1,
          contentKind: 'storyboard' as const,
          rows: [{ id: 'shot-sdk-1', enabled: true, inputNodeIds: [], prompt: '' }],
          storyboardRows: [row],
        },
      },
    };
    useCanvasStore.getState().setCanvasData([node], []);

    const report = await inspect({ scope: 'nodes', nodeIds: ['table-sdk'] }, { id: () => 'rep-sdk', now: () => 100 });
    const finding = report.findings.find((item) => item.ruleId === 'prompt-quality.image-generation-prompt')!;
    expect(finding).toBeDefined();

    await expect(
      prepareCanvasAgentToolApproval({
        runId: 'run-invalid',
        projectId: 'proj-qa',
        callId: 'call-empty',
        toolName: 'qa_propose_fix',
        arguments: {},
        persist: false,
      }),
    ).rejects.toThrow(/findingId/);

    const validApproval = await prepareCanvasAgentToolApproval({
      runId: 'run-valid',
      projectId: 'proj-qa',
      callId: 'call-1',
      toolName: 'qa_propose_fix',
      arguments: { findingId: finding.id },
      persist: false,
    });
    expect(validApproval.record.impact.effect).toBe('read');
    expect(validApproval.record.impact.externalSideEffect).toBe(false);

    const disallowedTools = createQaSdkTools(
      { projectId: 'proj-qa', runId: 'run-denied' },
      ['qa_inspect'],
    );
    const disallowedPropose = disallowedTools.find((item) => item.name === 'qa_propose_fix')!;
    const deniedOut = await (disallowedPropose as unknown as {
      invoke: (ctx: unknown, args: string, details: unknown) => Promise<unknown>;
    }).invoke({}, JSON.stringify({ findingId: finding.id }), { toolCall: { callId: 'call-denied' } });
    expect(deniedOut).toMatchObject({ ok: false, error: expect.stringMatching(/not allowed/) });

    const allowedTools = createQaSdkTools({
      projectId: 'proj-qa',
      runId: 'run-exec',
      getActiveProjectId: () => 'proj-qa',
    });
    const proposeTool = allowedTools.find((item) => item.name === 'qa_propose_fix')!;
    const input = { findingId: finding.id, reportId: 'rep-sdk' };
    const callId = 'call-propose-ok';
    const approvalId = createApprovalId('run-exec', 'qa_propose_fix', callId);
    const fingerprint = await createAgentRequestFingerprint('qa_propose_fix', input);
    canvasAgentApprovalStore.put(createApprovalRecord({
      id: approvalId,
      runId: 'run-exec',
      projectId: 'proj-qa',
      interruptionId: callId,
      toolName: 'qa_propose_fix',
      arguments: input,
      requestFingerprint: fingerprint,
      impact: validApproval.record.impact,
      baseRevision: 0,
      ttlMs: 60_000,
    }));
    canvasAgentApprovalExecution.decide(approvalId, true);

    const output = await (proposeTool as unknown as {
      invoke: (ctx: unknown, args: string, details: unknown) => Promise<unknown>;
    }).invoke({}, JSON.stringify(input), { toolCall: { callId } });

    expect(output).toMatchObject({
      ok: true,
      notFoundFindingIds: [],
      proposals: [
        expect.objectContaining({
          findingId: finding.id,
          kind: 'prompt-edit',
          requiresApproval: true,
          triggersPaidGeneration: false,
        }),
      ],
      execution: { replayed: false },
    });

    // Canvas row prompt remains untouched until a separate canvas_command is approved.
    const tableAfter = (useCanvasStore.getState().nodes[0].data.batchTable as { storyboardRows: Array<{ imageGenerationPrompt: string }> });
    expect(tableAfter.storyboardRows[0].imageGenerationPrompt).toBe('');
  });
});
