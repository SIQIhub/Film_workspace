import { AgentQuestionCard } from './AgentQuestionCard';
import { requestUserInputSchema, type AgentQuestionBinding } from '@/features/canvas/agent/application/agentUserInput';
import { z } from 'zod';
import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiIconButton } from '@/components/ui';
import type { AgentImpactSummary } from '@/features/canvas/agent/application/agentApproval';
import {
  approvalCardTitle,
  approvalOperationTag,
  buildApprovalPreviewItems,
} from '@/features/agents/domain/agentToolPresentation';

export type AgentApprovalCardStatus = 'pending' | 'approving' | 'rejecting' | 'approved' | 'rejected' | 'failed' | 'expired';

/**
 * Structured approval card aligned with SQI-Design ApprovalCard + ApprovalPreviewItemView.
 * Shows Chinese action tags, optional reject reason, and high-contrast confirm buttons.
 */
export function AgentApprovalCard({
  toolName,
  questionBinding,
  summary,
  impact,
  args,
  status: rawStatus,
  expiresAt,
  disabled = false,
  approveDisabled = false,
  blockedReason,
  preview,
  notice,
  onDecide,
  onLocate,
}: {
  toolName: string;
  questionBinding?: AgentQuestionBinding;
  summary: string;
  impact: AgentImpactSummary;
  args: unknown;
  status: AgentApprovalCardStatus;
  expiresAt: number;
  disabled?: boolean;
  approveDisabled?: boolean;
  blockedReason?: string | null;
  preview?: ReactNode;
  notice?: ReactNode;
  onDecide: (approve: boolean, reason?: string) => void;
  onLocate?: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const [cardExpanded, setCardExpanded] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectReason, setShowRejectReason] = useState(false);
  const question = toolName === 'request_user_input' ? requestUserInputSchema.safeParse(args) : null;
  if (question?.success && questionBinding) {
    return (
      <AgentQuestionCard
        request={question.data}
        binding={questionBinding}
        status={rawStatus}
        disabled={disabled}
        expiresAt={expiresAt}
        onDecide={onDecide}
      />
    );
  }
  const status = rawStatus === 'pending' && expiresAt <= Date.now() ? 'expired' : rawStatus;
  const deciding = status === 'approving' || status === 'rejecting';
  const terminal = status === 'approved' || status === 'rejected' || status === 'failed' || status === 'expired';
  const title = approvalCardTitle(toolName);
  const projectName = z.object({ name: z.string() }).safeParse(args).data?.name ?? '';
  const localizedSummary = t(`ui.agent.approvalDescriptions.${toolName}`, {
    defaultValue: summary,
    name: projectName,
  });
  const statusText = t(`canvasAgent.approvalStatus.${status}`);
  const previewItems = buildApprovalPreviewItems(toolName, args);

  if (terminal && !cardExpanded) {
    return (
      <div className="agent-feed-enter min-w-0">
        <button type="button" className="agent-activity" data-agent-tone="operate" aria-expanded="false" onClick={() => setCardExpanded(true)}>
          <span className="agent-activity-glyph" aria-hidden="true"><ShieldCheck className="h-3 w-3" /></span>
          <span className="agent-activity-title">{title}</span>
          <span className="agent-activity-summary">{statusText}</span>
          <ChevronRight className="agent-activity-chevron" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <article className="canvas-agent-approval-card agent-feed-enter" data-tone={status === 'pending' ? 'attention' : undefined} aria-label={title}>
      <header className="flex items-start gap-2.5">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#00c1cd]/14 text-[#00c1cd]">
          {deciding ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-text-dark">{title}</h3>
            <span className="shrink-0 rounded-full border border-warning/35 bg-warning/12 px-2 py-0.5 text-[10.5px] font-medium text-warning">
              {status === 'pending' ? '等待你的确认' : statusText}
            </span>
          </div>
          {localizedSummary ? <p className="mt-1 text-xs leading-5 text-text-muted">{localizedSummary}</p> : null}
        </div>
        {terminal ? (
          <UiIconButton
            aria-label={t('canvasAgent.collapseApproval')}
            title={t('canvasAgent.collapseApproval')}
            aria-expanded="true"
            onClick={() => setCardExpanded(false)}
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </UiIconButton>
        ) : null}
      </header>

      {previewItems.length ? (
        <ul className="mt-3 space-y-1.5" aria-label="变更预览">
          {previewItems.map((item, index) => {
            const tag = approvalOperationTag(item.operation);
            const titleText = item.nodeTitle || item.summary;
            return (
              <li
                key={`${item.operation}-${item.nodeId ?? index}`}
                className="flex items-start gap-2 rounded-lg border border-[var(--line)] bg-elevated/70 px-2.5 py-2"
              >
                <span className={`canvas-agent-approval-operation canvas-agent-approval-operation-${item.operation}`}>
                  {tag}
                </span>
                <div className="min-w-0 flex-1">
                  {item.nodeId && onLocate ? (
                    <button
                      type="button"
                      className="truncate text-left text-xs font-medium text-text-dark hover:text-[#00c1cd]"
                      onClick={() => onLocate(item.nodeId!)}
                    >
                      《{titleText}》
                    </button>
                  ) : (
                    <p className="truncate text-xs font-medium text-text-dark">{titleText}</p>
                  )}
                  {item.operation === 'connect_nodes' && (item.nodeTitle || item.targetNodeTitle) ? (
                    <p className="mt-0.5 text-[11px] text-text-muted">
                      {item.nodeTitle || '源'} → {item.targetNodeTitle || '目标'}
                    </p>
                  ) : null}
                  {item.fields?.length ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {item.fields.map((field) => (
                        <span key={field} className="rounded-md bg-[var(--hover)] px-1.5 py-0.5 text-[10.5px] text-text-muted">
                          {field}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {item.details?.length ? (
                    <p className="mt-0.5 text-[11px] text-text-muted">{item.details.join(' · ')}</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      {preview}
      {notice}

      {status === 'pending' ? (
        <>
          {blockedReason ? <p className="mt-3 text-[11.5px] leading-5 text-warning">{blockedReason}</p> : null}
          <div className="mt-3">
            <button
              type="button"
              className="text-[11px] text-text-muted hover:text-text-dark"
              onClick={() => setShowRejectReason((value) => !value)}
            >
              {showRejectReason ? '收起拒绝理由' : '填写拒绝理由（可选）'}
            </button>
            {showRejectReason ? (
              <textarea
                className="mt-1.5 min-h-[64px] w-full resize-y rounded-lg border border-[var(--line)] bg-surface px-2.5 py-2 text-xs text-text-dark outline-none focus:border-[#00c1cd]/55"
                value={rejectReason}
                placeholder="可选：说明暂不执行的原因"
                onChange={(event) => setRejectReason(event.target.value)}
              />
            ) : null}
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <UiButton
              variant="secondary"
              disabled={disabled}
              className="min-h-9 gap-1 text-xs"
              aria-label={t('canvasAgent.reject')}
              onClick={() => onDecide(false, rejectReason.trim() || undefined)}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              暂不执行
            </UiButton>
            <UiButton
              variant="primary"
              disabled={disabled || approveDisabled}
              className="min-h-9 gap-1 bg-text-dark text-surface text-xs hover:opacity-90"
              aria-label={t('canvasAgent.approve')}
              onClick={() => onDecide(true)}
            >
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              同意执行
            </UiButton>
          </div>
          {impact.affectedNodeCount > 0 || impact.affectedEdgeCount > 0 ? (
            <p className="mt-2 text-[11px] text-text-subtle">
              {impact.affectedNodeCount > 0 ? t('canvasAgent.affectedNodes', { count: impact.affectedNodeCount }) : null}
              {impact.affectedNodeCount > 0 && impact.affectedEdgeCount > 0 ? ' · ' : null}
              {impact.affectedEdgeCount > 0 ? t('canvasAgent.affectedEdges', { count: impact.affectedEdgeCount }) : null}
            </p>
          ) : null}
        </>
      ) : null}
    </article>
  );
}
