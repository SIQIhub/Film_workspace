import { useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Eye,
  FileSearch,
  LoaderCircle,
  Plus,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CanvasAgentToolEvent } from '@/features/canvas/agent/domain/agentModel';
import {
  agentToolCategory,
  agentToolCategoryLabel,
  friendlyAgentToolSummary,
  type AgentToolCategory,
} from '@/features/agents/domain/agentToolPresentation';
import { AgentFailureNotice } from './AgentFailureNotice';
import { readableAgentFailure } from './agentFailureText';

export type AgentToolStepStatus = CanvasAgentToolEvent['status'];

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return '[unavailable]';
  }
}

/** Concise identifier tag for a tool call (sub-command type for canvas_command, else toolName). */
export function resolveAgentToolTag(toolName: string, input?: unknown): string {
  if (toolName === 'canvas_command' && input && typeof input === 'object' && !Array.isArray(input)) {
    const commandType = (input as Record<string, unknown>).type;
    if (typeof commandType === 'string' && commandType.trim()) return commandType.trim();
  }
  return toolName;
}

/** Preserve both input and output/error when available so expanding a step shows the full call envelope. */
export function buildAgentToolStepRaw(input?: unknown, output?: unknown, error?: string): unknown {
  const hasInput = input !== undefined && input !== null;
  const hasOutput = output !== undefined && output !== null;
  const hasError = Boolean(error?.trim());
  if (hasInput && (hasOutput || hasError)) {
    return {
      input,
      ...(hasOutput ? { output } : {}),
      ...(hasError ? { error } : {}),
    };
  }
  if (hasOutput) return output;
  if (hasInput) return input;
  return hasError ? error : undefined;
}

/** Failure text a tool reported through `error` or a structured `{ error | issues | message }` output. */
export function agentToolFailureText(status: AgentToolStepStatus, error: string | undefined, output: unknown): string | null {
  if (status !== 'failed' && status !== 'warning' && status !== 'unknown') return null;
  if (error?.trim()) return error.trim();
  if (!output || typeof output !== 'object' || Array.isArray(output)) return null;
  const record = output as Record<string, unknown>;
  if ('error' in record) {
    const reported = record.error;
    if (typeof reported === 'string' && reported.trim()) return reported.trim();
    if (reported && typeof reported === 'object' && 'message' in reported
      && typeof (reported as { message?: unknown }).message === 'string'
      && ((reported as { message: string }).message).trim()) {
      return (reported as { message: string }).message.trim();
    }
  }
  if (Array.isArray(record.issues)) {
    const issues = record.issues.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    if (issues.length) return issues.join('；');
  }
  if (record.ok === false && typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return null;
}

function ActivityGlyphIcon({ category }: { category: AgentToolCategory }) {
  if (category === 'vision') return <Eye className="h-3 w-3" aria-hidden="true" />;
  if (category === 'read') return <FileSearch className="h-3 w-3" aria-hidden="true" />;
  if (category === 'create') return <Plus className="h-3 w-3" aria-hidden="true" />;
  if (category === 'operate') return <Wrench className="h-3 w-3" aria-hidden="true" />;
  return <Wrench className="h-3 w-3" aria-hidden="true" />;
}

/**
 * One tool call in the quiet step timeline: semantic glyph, friendly Chinese summary,
 * optional failure diagnostics. Raw JSON is hidden unless the step failed.
 */
export function AgentToolStep({
  title,
  toolName,
  status,
  raw,
  failure,
  compactFailure = false,
  durationMs,
  children,
}: {
  title: string;
  toolName?: string;
  status: AgentToolStepStatus;
  raw?: unknown;
  failure?: string | null;
  compactFailure?: boolean;
  durationMs?: number;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const caution = status === 'warning' || status === 'unknown';
  const pending = status === 'executing' || status === 'awaiting-approval';
  const category = agentToolCategory(toolName || title, raw);
  const categoryLabel = agentToolCategoryLabel(toolName || title, category);
  const summary = friendlyAgentToolSummary(
    toolName || title,
    failure || title,
    raw,
    pending,
  );
  const hasRaw = raw !== undefined && raw !== null;
  const showDiagnostics = Boolean(failure) && hasRaw;
  const expandable = showDiagnostics;

  return (
    <div className="agent-feed-enter min-w-0">
      <button
        type="button"
        className="agent-activity"
        data-agent-tone={category}
        data-live={pending || undefined}
        aria-expanded={expandable ? expanded : undefined}
        disabled={!expandable}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="agent-activity-glyph" aria-hidden="true">
          {status === 'executing' ? (
            <LoaderCircle className="h-3 w-3 animate-spin" />
          ) : status === 'awaiting-approval' ? (
            <ShieldCheck className="h-3 w-3" />
          ) : status === 'failed' || caution ? (
            <CircleAlert className="h-3 w-3" />
          ) : status === 'succeeded' ? (
            <CheckCircle2 className="h-3 w-3" />
          ) : (
            <ActivityGlyphIcon category={category} />
          )}
        </span>
        <span className="agent-activity-title">{categoryLabel}</span>
        <span className={`agent-activity-summary ${pending ? 'agent-shimmer' : ''}`}>{summary}</span>
        <span className="agent-activity-count">
          {t(`canvasAgent.toolStatus.${status}`)}
          {typeof durationMs === 'number' && durationMs >= 100 && status !== 'executing'
            ? ` · ${durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${Math.round(durationMs)}ms`}`
            : ''}
        </span>
        {expandable ? (
          <ChevronRight className={`agent-activity-chevron ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
        ) : null}
      </button>
      {expanded && expandable ? (
        <div className="agent-activity-body">
          <details className="agent-raw-details">
            <summary>查看诊断详情</summary>
            <pre className="agent-raw">{stringify(hasRaw ? raw : failure)}</pre>
          </details>
        </div>
      ) : null}
      {failure ? (
        <AgentFailureNotice
          summary={readableAgentFailure(failure, t)}
          detail={failure}
          compact={compactFailure}
          tone={caution ? 'warning' : 'danger'}
        />
      ) : null}
      {children ? <div className="agent-step-actions">{children}</div> : null}
    </div>
  );
}
