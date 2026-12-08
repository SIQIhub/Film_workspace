import { useMemo, useState, type ReactNode } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Circle,
  FileCode2,
  Film,
  LoaderCircle,
  PauseCircle,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { openClipWorkspacePanel } from '@/features/clip/clipEvents';
import {
  extractTurnDeliverableQaSummary,
  extractTurnSkillAndReferenceTrace,
  extractTurnTodoTasks,
  type TurnDeliverableQaSummary,
  type TurnTodoStatus,
  type TurnTodoTask,
} from '@/features/agents/domain/studioAssistantModel';
import type { AgentSessionMediaReferenceView } from '@/features/canvas/agent/domain/agentModel';
import type { CanvasAgentToolEvent } from '@/features/canvas/agent/domain/agentModel';
import { extractAgentReplyOptions } from '@/features/agents/domain/agentReplyOptions';
import { AgentMessage, AgentReasoning } from '../AgentThread';
import { AgentReferenceChip } from './AgentReferenceChip';
import { AgentReplyOptionCards } from './AgentReplyOptionCards';
import { collectReferencesFromToolEvents, type AgentReferenceChipData } from './parseToolResultReferences';
import { partitionAssistantMessageContent } from './splitAssistantDisplay';

export interface AgentTurnCardProps {
  userText?: string;
  userAttachments?: readonly AgentSessionMediaReferenceView[];
  assistantText?: string;
  assistantAttachments?: readonly AgentSessionMediaReferenceView[];
  assistantStreaming?: boolean;
  reasoningSummary?: string;
  reasoningDetail?: string;
  reasoningLive?: boolean;
  toolEvents?: readonly CanvasAgentToolEvent[];
  toolsOpen?: boolean;
  toolsRunning?: boolean;
  onToggleTools?: () => void;
  toolSteps?: ReactNode;
  skillIds?: readonly string[];
  linkedReferences?: readonly string[];
  todoTasks?: readonly TurnTodoTask[];
  qaSummary?: TurnDeliverableQaSummary | null;
  extraReferences?: readonly AgentReferenceChipData[];
  onLocateReference?: (nodeId: string) => void;
  onSelectFollowUp?: (prompt: string) => void;
  /** Skill / status / other turn-scoped chrome rendered between tools and answer. */
  midSlot?: ReactNode;
  footer?: ReactNode;
}

const TODO_STATUS_META: Record<TurnTodoStatus, { label: string; className: string }> = {
  pending: { label: 'pending', className: 'bg-[var(--hover)] text-text-subtle border-[var(--line)]' },
  in_progress: { label: 'in_progress', className: 'bg-[#00c1cd]/14 text-[#00c1cd] border-[#00c1cd]/40' },
  done: { label: 'done', className: 'bg-success/12 text-success border-success/35' },
  paused: { label: 'paused', className: 'bg-warning/14 text-warning border-warning/35' },
};

function TodoStatusIcon({ status }: { status: TurnTodoStatus }) {
  if (status === 'done') return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />;
  if (status === 'in_progress') return <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-[#00c1cd]" aria-hidden="true" />;
  if (status === 'paused') return <PauseCircle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />;
  return <Circle className="h-3.5 w-3.5 shrink-0 text-text-subtle" aria-hidden="true" />;
}

export function AgentTurnCard({
  userText,
  userAttachments,
  assistantText,
  assistantAttachments,
  assistantStreaming,
  reasoningSummary,
  reasoningDetail,
  reasoningLive,
  toolEvents,
  toolsOpen,
  toolsRunning,
  onToggleTools,
  toolSteps,
  skillIds,
  linkedReferences,
  todoTasks,
  qaSummary,
  extraReferences,
  onLocateReference,
  onSelectFollowUp,
  midSlot,
  footer,
}: AgentTurnCardProps) {
  const { t } = useTranslation();
  const [uncontrolledToolsOpen, setUncontrolledToolsOpen] = useState(false);

  const isToolsControlled = toolsOpen !== undefined && Boolean(onToggleTools);
  const effectiveToolsOpen = isToolsControlled ? Boolean(toolsOpen) : uncontrolledToolsOpen;
  const toggleTools = isToolsControlled
    ? onToggleTools!
    : () => setUncontrolledToolsOpen((current) => !current);

  const partitioned = useMemo(
    () => partitionAssistantMessageContent(assistantText ?? ''),
    [assistantText],
  );

  const skillAndRefTrace = useMemo(
    () =>
      extractTurnSkillAndReferenceTrace({
        skillIds,
        linkedReferences,
        toolEvents,
      }),
    [skillIds, linkedReferences, toolEvents],
  );

  const resolvedTodoTasks = useMemo(
    () =>
      extractTurnTodoTasks({
        toolEvents,
        assistantText: partitioned.answer,
        userText,
        explicitTasks: todoTasks,
      }),
    [toolEvents, partitioned.answer, userText, todoTasks],
  );

  const resolvedQaSummary = useMemo(
    () =>
      extractTurnDeliverableQaSummary({
        toolEvents,
        assistantText: partitioned.answer,
        explicitQa: qaSummary,
      }),
    [toolEvents, partitioned.answer, qaSummary],
  );

  const references = useMemo(() => {
    const fromTools = toolEvents?.length ? collectReferencesFromToolEvents(toolEvents) : [];
    const merged = [...(extraReferences ?? []), ...fromTools];
    const byKey = new Map<string, AgentReferenceChipData>();
    for (const ref of merged) {
      if (!ref.nodeId && !ref.assetId) continue;
      const key = `${ref.nodeId ?? ''}:${ref.assetId ?? ''}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, ref);
      } else {
        byKey.set(key, {
          ...existing,
          title: existing.title || ref.title,
          thumbUrl: existing.thumbUrl ?? ref.thumbUrl,
        });
      }
    }
    return [...byKey.values()];
  }, [toolEvents, extraReferences]);

  const combinedReasoningDetail = [reasoningDetail || reasoningSummary, partitioned.leakedReasoning]
    .filter(Boolean)
    .join('\n\n') || undefined;
  const reasoningPreviewSource = (reasoningSummary || combinedReasoningDetail || '').replace(/\s+/g, ' ').trim();
  const reasoningPreview = reasoningPreviewSource
    ? (reasoningPreviewSource.length > 96 ? `${reasoningPreviewSource.slice(0, 96).trimEnd()}…` : reasoningPreviewSource)
    : undefined;

  const toolCount = toolEvents?.length ?? 0;
  const replyOptions = useMemo(
    () => (assistantStreaming ? null : extractAgentReplyOptions(partitioned.answer)),
    [assistantStreaming, partitioned.answer],
  );
  const assistantDisplayText = replyOptions?.body ?? partitioned.answer;
  const nodeLinkReferences = useMemo(
    () =>
      references
        .filter((ref): ref is AgentReferenceChipData & { nodeId: string } => Boolean(ref.nodeId))
        .map((ref) => ({
          nodeId: ref.nodeId,
          title: ref.title,
          kind: undefined,
          thumbUrl: ref.thumbUrl,
        })),
    [references],
  );

  return (
    <article className="agent-turn-card agent-feed-enter min-w-0">
      {userText || userAttachments?.length ? (
        <div className="min-w-0">
          <AgentMessage role="user" text={userText ?? ''} attachments={userAttachments} />
        </div>
      ) : null}

      {reasoningPreview ? (
        <AgentReasoning summary={reasoningPreview} detail={combinedReasoningDetail} live={reasoningLive} />
      ) : null}

      {skillAndRefTrace.skillIds.length > 0 || skillAndRefTrace.referenceFiles.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-testid="agent-skill-ref-badges"
          aria-label="已激活技能与关联参考文件"
        >
          {skillAndRefTrace.skillIds.map((id) => (
            <span
              key={`skill:${id}`}
              className="inline-flex items-center gap-1 rounded-full border border-[#7c5cff]/35 bg-[#7c5cff]/10 px-2 py-0.5 text-[11px] font-medium text-text-dark"
              title={`skills/${id}`}
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[#7c5cff]" aria-hidden="true" />
              <span className="truncate font-mono">skills/{id}</span>
            </span>
          ))}
          {skillAndRefTrace.referenceFiles.map((filePath) => (
            <span
              key={`ref:${filePath}`}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--hover)] px-2 py-0.5 text-[11px] text-text-muted"
              title={filePath}
            >
              <FileCode2 className="h-3 w-3 shrink-0 text-[#00c1cd]" aria-hidden="true" />
              <span className="max-w-48 truncate font-mono">{filePath}</span>
            </span>
          ))}
        </div>
      ) : null}

      {toolSteps ? (
        <div className="min-w-0" data-testid="agent-tool-group">
          {toolCount > 0 ? (
            <button
              type="button"
              className="agent-activity"
              data-agent-tone="operate"
              data-live={toolsRunning || undefined}
              aria-expanded={effectiveToolsOpen || toolsRunning}
              onClick={toggleTools}
            >
              <span className="agent-activity-glyph" aria-hidden="true">
                <Wrench className="h-3 w-3" />
              </span>
              <span className="agent-activity-title">操作记录</span>
              <span className={`agent-activity-summary ${toolsRunning ? 'agent-shimmer' : ''}`}>
                {toolsRunning ? '正在执行…' : `已调用 ${toolCount} 个工具`}
              </span>
              <span className="agent-activity-count">{toolCount} 步</span>
              <ChevronRight
                className={`agent-activity-chevron transition-transform ${effectiveToolsOpen || toolsRunning ? 'rotate-90' : ''}`}
                aria-hidden="true"
              />
            </button>
          ) : null}
          {(toolsRunning || effectiveToolsOpen || toolCount === 0) ? (
            <div className="agent-activity-body">{toolSteps}</div>
          ) : null}
        </div>
      ) : null}

      {resolvedTodoTasks.length > 0 ? (
        <section
          className="rounded-xl border border-[var(--line)] bg-elevated/75 p-2.5"
          data-testid="agent-todo-progress-card"
          aria-label="阶段任务进度清单"
        >
          <header className="mb-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-text-dark">
              <BookOpen className="h-3.5 w-3.5 text-[#00c1cd]" aria-hidden="true" />
              <span>创作流水线进度 (todo_list)</span>
            </span>
            <span className="tabular-nums text-text-subtle">
              {resolvedTodoTasks.filter((s) => s.status === 'done').length}/{resolvedTodoTasks.length}
            </span>
          </header>
          <ol className="space-y-1.5">
            {resolvedTodoTasks.map((task) => {
              const badge = TODO_STATUS_META[task.status];
              return (
                <li
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-surface/70 px-2.5 py-1.5 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <TodoStatusIcon status={task.status} />
                    <span className="shrink-0 font-mono text-[10.5px] font-semibold text-[#00c1cd]">
                      {task.stepCode}
                    </span>
                    <span className={`truncate ${task.status === 'done' ? 'text-text-muted' : 'text-text-dark'}`}>
                      {task.title}
                    </span>
                  </span>
                  <span className={`shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${badge.className}`}>
                    {badge.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {midSlot}

      {references.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('canvasAgent.references', { defaultValue: 'References' })}>
          {references.map((ref) => (
            <li key={`${ref.nodeId ?? ''}:${ref.assetId ?? ''}`}>
              <AgentReferenceChip {...ref} onLocate={ref.nodeId ? onLocateReference : undefined} />
            </li>
          ))}
        </ul>
      ) : null}

      {assistantDisplayText || assistantStreaming ? (
        <AgentMessage
          role="assistant"
          text={assistantDisplayText}
          attachments={assistantAttachments}
          streaming={assistantStreaming}
          nodeReferences={nodeLinkReferences}
          onLocateNode={onLocateReference}
        />
      ) : null}

      {replyOptions?.options.length && onSelectFollowUp ? (
        <AgentReplyOptionCards
          options={replyOptions.options}
          onSelect={(option) => onSelectFollowUp(option.text)}
        />
      ) : null}

      {resolvedQaSummary ? (
        <section
          className="rounded-xl border border-[var(--line)] bg-elevated/80 p-3 text-xs"
          data-testid="agent-deliverable-qa-card"
          aria-label="质检结果与交付建议"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-text-dark">
              <ShieldCheck className="h-4 w-4 text-[#00c1cd]" aria-hidden="true" />
              <span>质检结果</span>
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                resolvedQaSummary.passed
                  ? 'border-success/40 bg-success/12 text-success'
                  : 'border-warning/40 bg-warning/12 text-warning'
              }`}
              data-testid="agent-qa-score-badge"
            >
              {resolvedQaSummary.verdictLabel}
            </span>
          </div>

          {resolvedQaSummary.issues.length > 0 ? (
            <div className="mt-2">
              <div className="mb-1 text-[11px] font-medium text-text-muted">问题项</div>
              <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] leading-5 text-text-dark">
                {resolvedQaSummary.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {resolvedQaSummary.timelineClipRefs.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {resolvedQaSummary.timelineClipRefs.map((clip) => (
                <button
                  key={clip.clipId}
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border border-[#00c1cd]/40 bg-[#00c1cd]/10 px-2 py-0.5 text-[11px] text-[#00c1cd] hover:bg-[#00c1cd]/20"
                  onClick={() => openClipWorkspacePanel()}
                >
                  <Film className="h-3 w-3" aria-hidden="true" />
                  <span>定位时间线 · {clip.label}</span>
                </button>
              ))}
            </div>
          ) : null}

          {resolvedQaSummary.nextSteps.length > 0 ? (
            <div className="mt-2.5 border-t border-[var(--line)] pt-2">
              <div className="mb-1.5 text-[11px] font-medium text-text-muted">接下来</div>
              <ol className="space-y-1">
                {resolvedQaSummary.nextSteps.map((step) => (
                  <li key={step.index}>
                    {onSelectFollowUp ? (
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11.5px] text-text-dark transition-colors hover:bg-[var(--hover)]"
                        onClick={() => onSelectFollowUp(step.text)}
                      >
                        <span
                          className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                            step.recommended ? 'bg-[#00c1cd] text-black' : 'bg-[var(--hover)] text-text-muted'
                          }`}
                        >
                          {step.index}
                        </span>
                        <span className="min-w-0 flex-1 truncate">{step.text}</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 px-1 py-0.5 text-[11.5px] text-text-dark">
                        <span
                          className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                            step.recommended ? 'bg-[#00c1cd] text-black' : 'bg-[var(--hover)] text-text-muted'
                          }`}
                        >
                          {step.index}
                        </span>
                        <span className="min-w-0 flex-1">{step.text}</span>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </section>
      ) : null}

      {footer ? <div>{footer}</div> : null}
    </article>
  );
}
