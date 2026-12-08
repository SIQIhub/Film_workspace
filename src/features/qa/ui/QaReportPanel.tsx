import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, RefreshCw, ShieldCheck, Wrench, X } from 'lucide-react';
import { UiButton, UiIconButton } from '@/components/ui';
import { canvasNavigationFacade } from '@/features/canvas/application/canvasNavigationFacade';
import { AigcQualityGatePanel } from '@/features/review/AigcQualityGatePanel';
import { useCanvasStore } from '@/stores/canvasStore';
import type { QaFinding, QaFixProposal, QaFixProposalKind, QaReport, QaSeverity } from '../domain/types';
import { applyFix, canApplyFix, proposeFix } from '../application/canvasQaService';
import { runCanvasQaInspect } from '../application/runCanvasQaInspect';

type Props = {
  isOpen: boolean;
  onClose: () => void;
  initialReport?: QaReport | null;
  scopeNodeIds?: string[];
};

function severityTone(severity: QaSeverity): string {
  if (severity === 'error') return 'bg-danger';
  if (severity === 'warning') return 'bg-warning';
  return 'bg-accent';
}

function SeverityIcon({ severity }: { severity: QaSeverity }) {
  if (severity === 'error') return <AlertTriangle className="h-3.5 w-3.5 text-danger" />;
  if (severity === 'warning') return <AlertTriangle className="h-3.5 w-3.5 text-warning" />;
  return <Info className="h-3.5 w-3.5 text-accent" />;
}

export function QaReportPanel({ isOpen, onClose, initialReport, scopeNodeIds }: Props) {
  const [refreshed, setRefreshed] = useState<{ base: QaReport | null | undefined; value: QaReport } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<QaSeverity | ''>('');
  const canvasNodes = useCanvasStore((state) => (isOpen ? state.nodes : EMPTY_QA_NODES));

  const report = refreshed && refreshed.base === initialReport
    ? refreshed.value
    : (initialReport ?? null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await runCanvasQaInspect(scopeNodeIds);
      setRefreshed({ base: initialReport, value: next });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [initialReport, scopeNodeIds]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialReport === undefined && !report && !loading && !error) void refresh();
  }, [error, initialReport, isOpen, report, loading, refresh]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const findings = report?.findings ?? [];
    if (!severityFilter) return findings;
    return findings.filter((finding) => finding.severity === severityFilter);
  }, [report, severityFilter]);

  if (!isOpen) return null;

  const summary = report?.summary;
  const scopeText = report
    ? report.scope === 'nodes'
      ? `选中范围 (${report.nodeIds.length} 表)`
      : `整项目 (${report.nodeIds.length} 表)`
    : null;

  return (
    <aside
      className="agent-view-enter absolute bottom-3 left-[88px] top-14 z-30 flex w-[min(430px,calc(100%-104px))] flex-col overflow-hidden rounded-2xl border border-(--line-strong) bg-elevated shadow-(--shadow-float)"
      aria-label="质检报告"
    >
      <header className="flex min-h-14 items-center gap-3 border-b border-(--line) px-4">
        <ShieldCheck className="h-5 w-5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-text-dark">质检</h2>
          <p className="truncate text-[11px] text-text-muted">
            {summary
              ? `${scopeText ? `${scopeText} · ` : ''}${summary.findingCount} 条 · 错误 ${summary.error} · 警告 ${summary.warning}`
              : '分镜批量表连续性与设定一致性'}
          </p>
        </div>
        <UiIconButton variant="ghost" type="button" className="h-10 w-10 rounded-lg" onClick={() => void refresh()} aria-label="重新质检">
          <RefreshCw className={`h-4 w-4 ${loading ? 'motion-safe:animate-spin' : ''}`} />
        </UiIconButton>
        <UiIconButton variant="ghost" type="button" className="h-10 w-10 rounded-lg" onClick={onClose} aria-label="关闭">
          <X className="h-4 w-4" />
        </UiIconButton>
      </header>

      <div className="border-b border-(--line) px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {(['', 'error', 'warning', 'info'] as const).map((value) => (
              <UiButton
                key={value || 'all'}
                type="button"
                variant="secondary"
                size="sm"
                className={`h-8 rounded-lg text-xs ${severityFilter === value ? 'border-accent/45 bg-accent/10 text-accent' : ''}`}
                onClick={() => setSeverityFilter(value)}
              >
                {value === '' ? '全部' : value === 'error' ? '错误' : value === 'warning' ? '警告' : '信息'}
              </UiButton>
            ))}
          </div>
          <span className="text-[10.5px] text-text-subtle">只读本地规则 · 不自动付费重生成</span>
        </div>
      </div>

      <div className="ui-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-3" aria-live="polite">
        <AigcQualityGatePanel
          nodes={canvasNodes}
          qaReport={report}
          compact
        />
        {error ? (
          <div role="alert" className="mb-2 rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs text-danger">{error}</div>
        ) : null}
        {loading && !report ? (
          <div className="flex min-h-40 items-center justify-center gap-2 text-xs text-text-muted">
            <RefreshCw className="h-4 w-4 motion-safe:animate-spin" />
            正在质检…
          </div>
        ) : null}
        {!loading && report && filtered.length === 0 ? (
          <div className="flex min-h-44 flex-col items-center justify-center gap-2 text-xs text-text-muted">
            <CheckCircle2 className="h-8 w-8 text-success" />
            <p>当前范围未发现{severityFilter ? '该级别' : ''}问题</p>
          </div>
        ) : null}
        <div className="space-y-2">
          {filtered.map((finding) => (
            <FindingCard key={`${report?.id ?? 'report'}:${finding.id}`} finding={finding} report={report} />
          ))}
        </div>
      </div>
    </aside>
  );
}

const PROPOSAL_KIND_LABELS: Record<QaFixProposalKind, string> = {
  'prompt-edit': '提示词修订',
  'add-binding': '补充资产绑定',
  bridge: '过渡桥接',
  trim: '时长修剪',
};

function FindingCard({ finding, report }: { finding: QaFinding; report: QaReport | null }) {
  const [proposal, setProposal] = useState<QaFixProposal | null>(null);
  const [proposing, setProposing] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyFeedback, setApplyFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const focusNode = () => {
    if (finding.nodeId && canvasNavigationFacade.isAvailable()) {
      void canvasNavigationFacade.focusNodeIds([finding.nodeId], { select: true, padding: 0.3 });
    }
  };

  const handleProposeFix = async () => {
    setProposing(true);
    setProposalError(null);
    setApplyFeedback(null);
    try {
      const result = await proposeFix(
        { findingId: finding.id, reportId: report?.id },
        { reports: report ? [report] : undefined },
      );
      const next = result.proposals[0] ?? null;
      if (!next) {
        setProposalError('未找到对应质检条目的修复提案。');
      } else {
        setProposal(next);
      }
    } catch (cause) {
      setProposalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setProposing(false);
    }
  };

  const handleApplySafeFix = async () => {
    if (!proposal) return;
    setApplying(true);
    setApplyFeedback(null);
    try {
      const res = await applyFix(proposal);
      setApplyFeedback(res.ok
        ? { ok: true, text: '已写入分镜表文本/参数（未触发付费生成）' }
        : { ok: false, text: res.error ?? '写入失败' });
    } catch (cause) {
      setApplyFeedback({ ok: false, text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setApplying(false);
    }
  };

  return (
    <article className="overflow-hidden rounded-xl border border-(--line) bg-surface">
      <div className="grid grid-cols-[5px_minmax(0,1fr)] gap-2.5 p-3">
        <span className={`h-full min-h-9 rounded-full ${severityTone(finding.severity)}`} />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-medium text-text-dark">
            <SeverityIcon severity={finding.severity} />
            <span className="truncate">{finding.message}</span>
          </div>
          <p className="mt-1 text-[10px] text-text-muted">
            {finding.dimension}
            {finding.shotNumber != null ? ` · 镜头 ${finding.shotNumber}` : ''}
            {finding.ruleId ? ` · ${finding.ruleId}` : ''}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {finding.nodeId ? (
              <UiButton type="button" variant="ghost" size="sm" className="h-8 px-2 text-[11px]" onClick={focusNode}>
                定位节点
              </UiButton>
            ) : null}
            <UiButton
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1 px-2.5 text-[11px]"
              disabled={proposing}
              onClick={() => void handleProposeFix()}
            >
              <Wrench className="h-3 w-3" />
              提出修复
            </UiButton>
          </div>
          {proposalError ? (
            <p role="alert" className="mt-2 rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
              {proposalError}
            </p>
          ) : null}
          {proposal ? (
            <div className="mt-2.5 space-y-1.5 rounded-lg border border-(--line) bg-elevated/70 p-2.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                  {PROPOSAL_KIND_LABELS[proposal.kind]}
                </span>
                <span className="text-[10px] text-text-subtle">需确认执行 · 不触发付费重生成</span>
              </div>
              <p className="font-medium text-text-dark">{proposal.title}</p>
              <p className="text-text-muted">{proposal.summary}</p>
              {proposal.proposedText ? (
                <div className="rounded border border-(--line) bg-surface px-2 py-1.5 text-[10.5px] text-text-dark break-words">
                  {proposal.proposedText}
                </div>
              ) : null}
              {proposal.trimHint ? (
                <p className="text-[10.5px] text-text-dark">
                  时长建议：上一镜 {proposal.trimHint.previousDurationSeconds}s · 当前 {proposal.trimHint.currentDurationSeconds}s → 建议 {proposal.trimHint.recommendedDurationSeconds}s
                </p>
              ) : null}
              {proposal.bridgeHint?.recommendedBridgeShotSize ? (
                <p className="text-[10.5px] text-text-dark">
                  建议桥接景别：{proposal.bridgeHint.previousShotSize} → {proposal.bridgeHint.recommendedBridgeShotSize} → {proposal.bridgeHint.nextShotSize}
                </p>
              ) : null}
              {proposal.bindingCandidates?.length ? (
                <ul className="space-y-1 text-[10.5px] text-text-dark">
                  {proposal.bindingCandidates.map((candidate) => (
                    <li key={`${candidate.nodeId ?? candidate.bibleEntryId ?? candidate.label}`} className="truncate">
                      · [{candidate.role}] {candidate.label}（{candidate.reason}）
                    </li>
                  ))}
                </ul>
              ) : null}
              {canApplyFix(proposal) ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <UiButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-7 px-2.5 text-[10.5px]"
                    disabled={applying}
                    onClick={() => void handleApplySafeFix()}
                  >
                    应用文本修改
                  </UiButton>
                </div>
              ) : null}
              {applyFeedback ? (
                <p className={`text-[10.5px] ${applyFeedback.ok ? 'text-success' : 'text-danger'}`}>
                  {applyFeedback.text}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  );
}

const EMPTY_QA_NODES: never[] = [];