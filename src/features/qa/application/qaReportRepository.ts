import { z } from 'zod';
import { createWorkspaceDocument } from '@/features/workbench/application/workspaceDocument';
import type { QaReport } from '../domain/types';
import { QA_DIMENSIONS, QA_RULE_IDS, summarizeQaFindings } from '../domain/types';

const findingSchema = z.object({
  id: z.string().min(1),
  ruleId: z.enum(QA_RULE_IDS),
  dimension: z.enum(QA_DIMENSIONS),
  severity: z.enum(['error', 'warning', 'info']),
  message: z.string(),
  nodeId: z.string().optional(),
  rowId: z.string().optional(),
  shotNumber: z.number().optional(),
  evidence: z.record(z.string(), z.unknown()).optional(),
}).strict();

const reportSchema = z.object({
  id: z.string().min(1),
  createdAt: z.number().finite(),
  scope: z.enum(['project', 'nodes']),
  nodeIds: z.array(z.string()),
  dimensions: z.array(z.enum(QA_DIMENSIONS)),
  findings: z.array(findingSchema),
  summary: z.object({
    error: z.number().int().nonnegative(),
    warning: z.number().int().nonnegative(),
    info: z.number().int().nonnegative(),
    findingCount: z.number().int().nonnegative(),
  }).strict(),
}).strict();

const reportsSchema = z.array(reportSchema);

export const QA_REPORTS_STORAGE_KEY = 'storyboard-copilot:qa-reports:v1' as const;

const reportsDocument = createWorkspaceDocument(
  QA_REPORTS_STORAGE_KEY,
  () => reportsSchema.parse([]),
  (input) => reportsSchema.parse(input),
);

const memoryReports: QaReport[] = [];
let memoryHydratedFromDisk = false;

function normalizeReport(report: QaReport): QaReport {
  return {
    ...report,
    summary: report.summary.findingCount === report.findings.length
      ? report.summary
      : summarizeQaFindings(report.findings),
  };
}

export async function ensureQaReportStore(): Promise<void> {
  if (memoryHydratedFromDisk) return;
  try {
    await reportsDocument.initialize?.();
    memoryReports.splice(0, memoryReports.length, ...reportsDocument.load().map(normalizeReport));
  } catch {
    /* IndexedDB unavailable; keep in-memory reports only. */
  }
  memoryHydratedFromDisk = true;
}

export function listQaReports(): QaReport[] {
  return [...memoryReports];
}

export function upsertQaReport(report: QaReport): void {
  const normalized = normalizeReport(report);
  const index = memoryReports.findIndex((entry) => entry.id === normalized.id);
  if (index >= 0) memoryReports[index] = normalized;
  else memoryReports.unshift(normalized);
  if (memoryReports.length > 200) memoryReports.length = 200;
  try {
    reportsDocument.save([...memoryReports]);
    void reportsDocument.flush?.();
  } catch {
    /* memory-only when workspace document is not initialized (tests). */
  }
}

export function getQaReportById(reportId: string): QaReport | undefined {
  return memoryReports.find((report) => report.id === reportId);
}

export function findLatestQaReportForNode(nodeId: string): QaReport | undefined {
  return memoryReports.find((report) => report.nodeIds.includes(nodeId));
}

export function resetQaReportsForTests(reports: QaReport[] = []): void {
  memoryReports.splice(0, memoryReports.length, ...reports);
  memoryHydratedFromDisk = true;
}