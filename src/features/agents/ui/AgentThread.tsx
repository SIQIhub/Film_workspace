import { useMemo, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Copy,
  LoaderCircle,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import type { AgentSessionMediaReferenceView } from '@/features/canvas/agent/domain/agentModel';
import {
  rewriteAgentNodeLinks,
  type AgentNodeLinkReference,
} from '@/features/agents/domain/agentToolPresentation';
import { AgentAttachmentCard } from './agent-ui/AgentAttachmentCard';
import { AgentFailureNotice } from './AgentFailureNotice';

/** Models often pack lists and headings into one line; leave code, URLs, and GFM tables untouched. */
export function normalizeCompactAgentMarkdown(value: string): string {
  const segments = value.split(/(```[\s\S]*?```|`[^`\n]+`|https?:\/\/\S+)/g);
  return segments.map((segment, index) => {
    if (index % 2 === 1) return segment;
    return segment.split('\n').map((line) => {
      // Pipe rows are GFM table syntax; rewriting them produces orphan `|` and broken layout.
      if (/^\s*\|/.test(line)) return line;
      return line
        .replace(/\*\*([^*\n]+)\*\*(?=[^\s：:，,。.!！?？;；])/g, '**$1**\n')
        .replace(/([^\n])\s+-\s+(?=[^\n])/g, '$1\n- ')
        // Horizontal rules only — never split markdown table separators (`|---|`).
        .replace(/([^\n|])---(?=\S)/g, '$1\n\n---\n')
        .replace(/：(?=(?:-|\d+\.|[A-Za-z][^\n]{0,20}:))/g, '：\n')
        .replace(/\s+-\s+(?=(?:节点|文件|比例|分辨率|状态|生成|资产|原始|解决|结果|Node|File|Ratio|Resolution|Status))/gi, '\n- ');
    }).join('\n');
  }).join('');
}

/** Localized action title for a registered Agent tool; unknown tools keep their stable name. */
export function agentToolTitle(t: TFunction, toolName: string): string {
  return t(`rework.agent.actions.${toolName}`, { defaultValue: toolName });
}

function AgentAttachmentList({ attachments }: { attachments: readonly AgentSessionMediaReferenceView[] }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-1 flex flex-wrap gap-2" aria-label={t('canvasAgent.attachments')}>
      {attachments.map((attachment) => (
        <li key={attachment.referenceId}>
          <AgentAttachmentCard
            name={attachment.title}
            previewSource={attachment.previewSource}
            assetId={attachment.assetId}
            nodeId={attachment.nodeId}
            origin={attachment.origin}
            missing={attachment.availability === 'missing'}
          />
        </li>
      ))}
    </ul>
  );
}

const REDACTED_LONG_VALUE = /^\[redacted-long-value:(\d+)\]$/;

/** User bubble right-aligned; assistant markdown full-width without a thick outer box. */
export function AgentMessage({
  role,
  text,
  attachments,
  streaming = false,
  nodeReferences,
  onLocateNode,
}: {
  role: 'user' | 'assistant';
  text: string;
  attachments?: readonly AgentSessionMediaReferenceView[];
  streaming?: boolean;
  nodeReferences?: readonly AgentNodeLinkReference[];
  onLocateNode?: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const redacted = REDACTED_LONG_VALUE.exec(text.trim());
  const displayText = redacted
    ? t('canvasAgent.redactedLongMessage', {
      defaultValue: '这段内容过长，界面已隐藏原始正文（{{chars}} 字符）。',
      chars: redacted[1],
    })
    : text;
  const linkedMarkdown = useMemo(
    () => (role === 'assistant' && !redacted ? rewriteAgentNodeLinks(displayText, nodeReferences) : displayText),
    [role, redacted, displayText, nodeReferences],
  );
  const copy = async () => {
    try { await navigator.clipboard.writeText(displayText); setCopyState('copied'); }
    catch { setCopyState('error'); }
  };
  if (role === 'user') {
    return (
      <div className="agent-feed-enter flex flex-col items-end gap-2">
        {displayText ? <div className="agent-user-bubble">{displayText}</div> : null}
        {attachments?.length ? <AgentAttachmentList attachments={attachments} /> : null}
      </div>
    );
  }
  return (
    <div className="agent-feed-enter group/message flex min-w-0 flex-col items-start gap-1.5">
      {(displayText || streaming) ? (
        <div className="agent-assistant-bubble">
          {displayText ? (
            redacted ? (
              <p className="text-[12.5px] leading-6 text-text-muted">{displayText}</p>
            ) : (
              <div className="agent-prose">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkBreaks]}
                  skipHtml
                  components={{
                    a: ({ href, children }) => {
                      const nodeMatch = href?.startsWith('#agent-node:')
                        ? decodeURIComponent(href.slice('#agent-node:'.length))
                        : null;
                      if (nodeMatch) {
                        return (
                          <button
                            type="button"
                            className="agent-message-node-link"
                            onClick={() => onLocateNode?.(nodeMatch)}
                          >
                            <span className="agent-message-node-link-kind">节点</span>
                            <span className="agent-message-node-link-title">{children}</span>
                          </button>
                        );
                      }
                      return (
                        <a href={href} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      );
                    },
                  }}
                >
                  {normalizeCompactAgentMarkdown(linkedMarkdown)}
                </ReactMarkdown>
              </div>
            )
          ) : null}
          {streaming ? <span className="agent-caret" role="status" aria-label={t('canvasAgent.streaming')} /> : null}
          {!streaming && displayText && !redacted ? (
            <div className="agent-message-actions">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text-subtle hover:bg-hover hover:text-text"
                aria-label={t('nodeToolbar.copyText')}
                onClick={() => void copy()}
              >
                <Copy size={13} />
                {t(copyState === 'copied' ? 'nodeToolbar.copied' : 'nodeToolbar.copy')}
              </button>
              {copyState === 'error' ? <span role="alert" className="text-xs text-danger">{t('nodeToolbar.copyFailed')}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {attachments?.length ? <AgentAttachmentList attachments={attachments} /> : null}
    </div>
  );
}

/** Reasoning row uses the same 20px activity glyph geometry as tool operations. */
export function AgentReasoning({ summary, detail, live = false }: { summary: string; detail?: string; live?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="agent-feed-enter min-w-0" data-testid="agent-reasoning-row">
      <button
        type="button"
        className="agent-activity"
        data-agent-tone="other"
        data-live={live || undefined}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="agent-activity-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor" className="h-3 w-3">
            <path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" />
          </svg>
        </span>
        <span className="agent-activity-title">思考过程</span>
        <span className={`agent-activity-summary ${live ? 'agent-shimmer' : ''}`}>{summary}</span>
        {detail ? <ChevronRight className={`agent-activity-chevron ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" /> : null}
      </button>
      {expanded && detail ? (
        <div className="agent-activity-body whitespace-pre-wrap text-xs leading-5 text-text-muted">{detail}</div>
      ) : null}
    </div>
  );
}

export type AgentNoticeTone = 'running' | 'completed' | 'cancelled' | 'error' | 'info';

/** Turn status, stop/cancel receipts and failures; failures are alerts with their recovery actions. */
export function AgentNotice({ tone, children, actions, detail }: { tone: AgentNoticeTone; children: ReactNode; actions?: ReactNode; detail?: string }) {
  if (tone === 'error' && typeof children === 'string') return <div className="min-w-0">
    <AgentFailureNotice summary={children} detail={detail ?? children} />
    {actions ? <div className="agent-step-actions">{actions}</div> : null}
  </div>;
  const icon = tone === 'error'
    ? <CircleAlert className="mt-[3px] shrink-0" aria-hidden="true" />
    : tone === 'cancelled'
      ? <CircleStop className="mt-[3px] shrink-0" aria-hidden="true" />
      : tone === 'completed'
        ? <CheckCircle2 className="mt-[3px] shrink-0 text-success" aria-hidden="true" />
        : tone === 'running'
          ? <LoaderCircle className="mt-[3px] shrink-0 animate-spin text-accent" aria-hidden="true" />
          : null;
  return (
    <div className="agent-feed-enter min-w-0" role={tone === 'error' ? 'alert' : 'status'}>
      <p className="agent-note" data-tone={tone === 'error' ? 'danger' : undefined}>
        {icon}
        <span className={`min-w-0 flex-1 wrap-break-word ${tone === 'running' ? 'agent-shimmer' : ''}`}>{children}</span>
      </p>
      {actions ? <div className="agent-step-actions">{actions}</div> : null}
    </div>
  );
}

export function AgentEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center px-8 py-6 text-center">
      <span className="mb-3 text-accent" aria-hidden="true">{icon}</span>
      <p className="text-sm font-medium text-text-dark">{title}</p>
      <p className="mt-2 max-w-sm text-xs leading-5 text-text-muted">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
