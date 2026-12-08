import { Layers, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AgentContextUsage } from '@/features/canvas/agent/application/agentContextUsage';

export interface AgentContextSourcesSummary {
  messageCount?: number;
  attachmentCount?: number;
  referenceCount?: number;
  selectedNodeCount?: number;
  skillIds?: readonly string[];
  hasProjectBrief?: boolean;
}

export interface AgentContextSessionItem {
  id: string;
  title: string;
  updatedAt?: number;
}

export function compactAgentTokenCount(value: number): string {
  return value >= 1_000_000
    ? `${Number((value / 1_000_000).toFixed(2))}M`
    : value >= 1000
      ? `${Number((value / 1000).toFixed(1))}K`
      : String(Math.round(value));
}

export function formatAgentContextPercent(used: number, limit: number | null | undefined): string {
  if (!limit) return '—';
  const percent = (used / limit) * 100;
  return percent > 0 && percent < 0.1
    ? '<0.1%'
    : `${percent < 1 ? Number(percent.toFixed(1)) : Math.round(percent)}%`;
}

export interface AgentContextDetailsProps {
  usage?: AgentContextUsage;
  contextWindow?: number | null;
  draftTokens?: number;
  modelId?: string;
  sources?: AgentContextSourcesSummary;
  /** @deprecated Sessions belong in the header history popover, not the token panel. */
  sessions?: readonly AgentContextSessionItem[];
  activeSessionId?: string | null;
  sessionSwitchDisabled?: boolean;
  onSelectSession?: (sessionId: string) => void;
  onNewSession?: () => void;
}

function ContextSourcesSection({
  sources,
  measuredImages = 0,
}: {
  sources?: AgentContextSourcesSummary;
  measuredImages?: number;
}) {
  const { t } = useTranslation();
  if (!sources) return null;
  const attachmentCount = Math.max(sources.attachmentCount ?? 0, measuredImages);
  const pills = [
    sources.messageCount && sources.messageCount > 0
      ? t('canvasAgent.context.sourceMessages', { count: sources.messageCount })
      : null,
    attachmentCount > 0
      ? t('canvasAgent.context.sourceAttachments', { count: attachmentCount })
      : null,
    sources.referenceCount && sources.referenceCount > 0
      ? t('canvasAgent.context.sourceReferences', { count: sources.referenceCount })
      : null,
    sources.selectedNodeCount && sources.selectedNodeCount > 0
      ? t('canvasAgent.context.sourceSelectedNodes', { count: sources.selectedNodeCount })
      : null,
    sources.hasProjectBrief ? t('canvasAgent.context.sourceBrief') : null,
  ].filter((item): item is string => Boolean(item));
  const skills = (sources.skillIds ?? []).filter(Boolean);

  if (!pills.length && !skills.length) return null;

  return (
    <div className="mt-3 border-t border-[var(--line)] pt-3" data-testid="agent-context-sources">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-text-dark">
        <Layers className="h-3.5 w-3.5 text-text-subtle" aria-hidden="true" />
        <span>{t('canvasAgent.context.sourcesTitle')}</span>
      </div>
      {pills.length ? (
        <div className="flex flex-wrap gap-1.5">
          {pills.map((label) => (
            <span
              key={label}
              className="inline-flex items-center rounded-md border border-[var(--line)] bg-[var(--hover)] px-2 py-0.5 text-[11px] text-text-muted"
            >
              {label}
            </span>
          ))}
        </div>
      ) : null}
      {skills.length ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-text-muted">
          <Sparkles className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          <span>{t('canvasAgent.context.sourceSkills')}:</span>
          {skills.map((skillId) => (
            <code
              key={skillId}
              className="rounded bg-accent/10 px-1.5 py-0.5 font-mono text-[10.5px] text-accent"
            >
              {skillId}
            </code>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type ContextPhase = 'ok' | 'watch' | 'compress';

function resolveContextPhase(ratio: number, compactLine: number): ContextPhase {
  if (ratio >= compactLine) return 'compress';
  if (ratio >= 0.72) return 'watch';
  return 'ok';
}

function phaseBadge(phase: ContextPhase): { label: string; className: string } {
  if (phase === 'compress') {
    return { label: '即将压缩', className: 'border-danger/40 bg-danger/12 text-danger' };
  }
  if (phase === 'watch') {
    return { label: '接近压缩', className: 'border-warning/40 bg-warning/12 text-warning' };
  }
  return { label: '上下文充足', className: 'border-success/35 bg-success/12 text-success' };
}

/** Compact 18×18 conic ring with optional 80% compaction marker for composer pills. */
export function AgentContextRing({
  usedTokens,
  contextWindow,
  compactRatio = 0.8,
}: {
  usedTokens: number;
  contextWindow?: number | null;
  compactRatio?: number;
}) {
  const ratio = contextWindow ? Math.min(1, Math.max(0, usedTokens / contextWindow)) : 0;
  const marker = compactRatio > 0 && compactRatio < 1 ? compactRatio : 0.8;
  const phase = resolveContextPhase(ratio, marker);
  const color =
    phase === 'compress'
      ? 'rgb(var(--danger-rgb, 220 38 38))'
      : phase === 'watch'
        ? 'rgb(var(--warning-rgb, 217 119 6))'
        : 'rgb(0 193 205)';
  return (
    <span
      className="agent-context-ring-visual"
      style={{
        ['--agent-context-progress' as string]: `${ratio * 100}%`,
        ['--agent-context-marker-angle' as string]: `${marker * 360}deg`,
        ['--agent-context-ring-color' as string]: color,
      }}
      aria-hidden="true"
    >
      {contextWindow ? <span className="agent-context-ring-marker" /> : null}
    </span>
  );
}

export function AgentContextDetails({
  usage,
  contextWindow,
  draftTokens = 0,
  modelId,
  sources,
}: AgentContextDetailsProps) {
  const { t } = useTranslation();
  const current = usage && (!modelId || usage.modelId === modelId) ? usage : undefined;
  const compactLine = 0.8;

  if (!current) {
    return (
      <div className="agent-context-panel px-1 py-2 text-xs leading-6 text-text-muted" data-phase="ok">
        <p className="text-[11px] font-medium text-text-dark">下一次请求 · 上下文窗口占用</p>
        <p className="mt-1">{t('canvasAgent.context.empty')}</p>
        {draftTokens > 0 ? (
          <p className="tabular-nums">{t('canvasAgent.context.draft', { tokens: compactAgentTokenCount(draftTokens) })}</p>
        ) : null}
        <ContextSourcesSection sources={sources} />
      </div>
    );
  }

  const limit = contextWindow && contextWindow > 0 ? contextWindow : undefined;
  const usedRatio = limit ? Math.min(1, Math.max(0, current.usedTokens / limit)) : 0;
  const remaining = limit ? Math.max(0, limit - current.usedTokens) : undefined;
  const phase = limit ? resolveContextPhase(usedRatio, compactLine) : undefined;
  const badge = phase ? phaseBadge(phase) : undefined;
  const buckets = [
    { key: 'system', label: '系统提示（含画布摘要）', tokens: current.breakdown.system },
    { key: 'tools', label: '工具 schema', tokens: current.breakdown.tools },
    { key: 'conversation', label: '会话消息（含工具结果）', tokens: current.breakdown.conversation + current.breakdown.media },
    ...(remaining === undefined ? [] : [{ key: 'unused', label: '未使用', tokens: remaining }]),
  ].filter((item) => item.tokens > 0 || item.key === 'unused');

  return (
    <div className="agent-context-panel" data-phase={phase} data-testid="agent-context-details">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium text-text-muted">下一次请求 · 上下文窗口占用</p>
          <div className="mt-1.5 flex items-center gap-2">
            <AgentContextRing usedTokens={current.usedTokens} contextWindow={limit} />
            <strong className="text-sm font-semibold tabular-nums text-text-dark">
              {current.basis === 'estimated' ? '~' : ''}
              {compactAgentTokenCount(current.usedTokens)} / {limit ? compactAgentTokenCount(limit) : '—'}
            </strong>
          </div>
          {remaining !== undefined ? <p className="mt-1 text-[11px] text-text-muted">
            剩余 {compactAgentTokenCount(remaining)} token
          </p> : null}
        </div>
        {badge ? <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${badge.className}`}>
          {badge.label}
        </span> : null}
      </div>

      {limit ? (
        <div className="agent-context-progress mt-3" aria-hidden="true">
          <span className="agent-context-progress-fill" style={{ width: `${usedRatio * 100}%` }} />
          <span className="agent-context-progress-marker" style={{ left: `${compactLine * 100}%` }} />
        </div>
      ) : null}

      <ul className="mt-3 space-y-1.5">
        {buckets.map((bucket) => (
          <li key={bucket.key} className="flex items-center gap-2 text-xs">
            <span className={`agent-context-dot is-${bucket.key}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 text-text-muted">{bucket.label}</span>
            <span className="tabular-nums text-text-dark">~{compactAgentTokenCount(bucket.tokens)}</span>
          </li>
        ))}
      </ul>

      {phase && phase !== 'ok' ? (
        <p className="mt-2.5 rounded-md bg-warning/10 px-2 py-1.5 text-[11px] leading-4 text-warning" role="status">
          {t('canvasAgent.context.nearLimit')}
        </p>
      ) : null}

      <p className="mt-3 text-[11px] leading-5 text-text-muted">
        {t(current.basis === 'provider' ? 'canvasAgent.context.providerNote' : 'canvasAgent.context.estimateNote')}
      </p>
      {draftTokens > 0 ? (
        <p className="mt-1 text-[11px] tabular-nums text-text-muted">
          {t('canvasAgent.context.draft', { tokens: compactAgentTokenCount(draftTokens) })}
        </p>
      ) : null}

      <ContextSourcesSection sources={sources} measuredImages={current.images} />
    </div>
  );
}
