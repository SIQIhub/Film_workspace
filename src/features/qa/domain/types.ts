import { z } from 'zod';

export const QA_DIMENSIONS = [
  'continuity',
  'asset-consistency',
  'prompt-quality',
  'bible-alignment',
] as const;

export const qaInspectParameters = z.object({
  scope: z.enum(['project', 'nodes']),
  nodeIds: z.array(z.string()).optional(),
  dimensions: z.array(z.enum(QA_DIMENSIONS)).optional(),
}).strict();

export const qaGetReportParameters = z.object({
  reportId: z.string().optional(),
  nodeId: z.string().optional(),
}).strict();

export const qaProposeFixParameters = z.object({
  findingId: z.string().optional(),
  findingIds: z.array(z.string()).max(50).optional(),
  reportId: z.string().optional(),
}).strict();

export const externalQaInspect = qaInspectParameters.extend({
  nodeIds: z.array(z.string()).max(50).optional(),
  dimensions: z.array(z.enum(QA_DIMENSIONS)).max(8).optional(),
});
const findingId = z.string().trim().min(1);
export const externalQaProposeFix = qaProposeFixParameters.extend({
  findingId: findingId.optional(), findingIds: z.array(findingId).max(50).optional(), reportId: findingId.optional(),
});

export type QaDimension = (typeof QA_DIMENSIONS)[number];

export const QA_RULE_IDS = [
  'continuity.adjacent-shot-size',
  'continuity.adjacent-duration',
  'continuity.adjacent-plot-handoff',
  'prompt-quality.image-generation-prompt',
  'bible-alignment.plot-keywords',
  'asset-consistency.character-bindings',
] as const;

export type QaRuleId = (typeof QA_RULE_IDS)[number];

export type QaSeverity = 'error' | 'warning' | 'info';

export interface QaFinding {
  id: string;
  ruleId: QaRuleId;
  dimension: QaDimension;
  severity: QaSeverity;
  message: string;
  nodeId?: string;
  rowId?: string;
  shotNumber?: number;
  evidence?: Record<string, unknown>;
}

export interface QaReportSummary {
  error: number;
  warning: number;
  info: number;
  findingCount: number;
}

export interface QaReport {
  id: string;
  createdAt: number;
  scope: QaInspectScope;
  nodeIds: string[];
  dimensions: QaDimension[];
  findings: QaFinding[];
  summary: QaReportSummary;
}

export type QaInspectScope = 'project' | 'nodes';

export interface QaInspectInput {
  scope: QaInspectScope;
  nodeIds?: string[];
  dimensions?: QaDimension[];
}

export interface QaGetReportInput {
  reportId?: string;
  nodeId?: string;
}

export const QA_FIX_PROPOSAL_KINDS = [
  'prompt-edit',
  'add-binding',
  'bridge',
  'trim',
] as const;

export type QaFixProposalKind = (typeof QA_FIX_PROPOSAL_KINDS)[number];

export interface QaSuggestedBindingCandidate {
  role: 'character' | 'environment' | 'prop' | 'style';
  nodeId?: string;
  bibleEntryId?: string;
  label: string;
  reason: string;
}

export interface QaBibleAlignmentCandidate {
  entryId: string;
  kind: 'world' | 'character' | 'scene' | 'prop' | 'other';
  title: string;
  tags: string[];
}

export interface QaRowPatchPreview {
  nodeId: string;
  rowId: string;
  shotNumber?: number;
  fields: {
    plotDescription?: string;
    imageGenerationPrompt?: string;
    videoMotionPrompt?: string;
    shotSize?: string;
    durationSeconds?: number;
  };
}

export interface QaFixProposal {
  id: string;
  findingId: string;
  reportId?: string;
  ruleId: QaRuleId;
  dimension: QaDimension;
  kind: QaFixProposalKind;
  title: string;
  summary: string;
  rationale: string;
  target: {
    nodeId?: string;
    rowId?: string;
    shotNumber?: number;
  };
  requiresApproval: true;
  triggersPaidGeneration: false;
  proposedText?: string;
  rowPatch?: QaRowPatchPreview;
  bindingCandidates?: QaSuggestedBindingCandidate[];
  bibleCandidates?: QaBibleAlignmentCandidate[];
  bridgeHint?: {
    previousShotSize?: string;
    nextShotSize?: string;
    recommendedBridgeShotSize?: string;
    continuityHandoff?: string;
    suggestedBridgePrompt: string;
  };
  trimHint?: {
    previousDurationSeconds: number;
    currentDurationSeconds: number;
    recommendedDurationSeconds: number;
  };
  followUpToolHint?: {
    toolName: 'canvas_command';
    commandType: 'storyboard.table.update' | 'edge.connect';
    note: string;
  };
}

export interface QaProposeFixInput {
  findingId?: string;
  findingIds?: string[];
  reportId?: string;
}

export interface QaProposeFixResult {
  proposals: QaFixProposal[];
  notFoundFindingIds: string[];
}

export interface QaApplyFixResult {
  ok: boolean;
  applied: boolean;
  nodeId?: string;
  rowId?: string;
  revisionAfter?: number;
  error?: string;
}

export function summarizeQaFindings(findings: readonly QaFinding[]): QaReportSummary {
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const finding of findings) {
    if (finding.severity === 'error') error += 1;
    else if (finding.severity === 'warning') warning += 1;
    else info += 1;
  }
  return { error, warning, info, findingCount: findings.length };
}