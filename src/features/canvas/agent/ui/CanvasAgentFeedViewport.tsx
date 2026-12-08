import { useMemo, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { CheckCheck, ChevronRight, Plus, ShieldCheck, Wrench, XCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton } from '@/components/ui';
import { StudioStarterViewport, type StarterIntentSelection } from '@/features/agents/ui/StudioStarterViewport';
import { AgentTurnCard } from '@/features/agents/ui/agent-ui/AgentTurnCard';
import { groupAgentFeedIntoTurns } from '@/features/agents/ui/agent-ui/groupAgentFeedTurns';
import { collectReferencesFromToolEvents, type AgentReferenceChipData } from '@/features/agents/ui/agent-ui/parseToolResultReferences';
import { buildCanvasAssetCatalog } from '@/features/canvas/application/canvasAssetCatalog';
import type { AgentSessionMediaReferenceView } from '../domain/agentModel';
import type { CanvasAgentToolEvent } from '../domain/agentModel';
import { canvasAgentBudgetLedger } from '../application/agentBudget';
import type { AgentPlanDraft } from '../application/agentPlan';
import { AgentFeedCard } from './AgentFeedCard';
import { GenerationTasksPanel } from './GenerationTasksPanel';
import type { AgentFeedItem } from './agentPanelStore';

type ToolGroupItem = {
  id: string;
  kind: 'tool-group';
  tools: Array<Extract<AgentFeedItem, { kind: 'tool' }>>;
};

export function projectAgentFeedForDisplay(
  feed: AgentFeedItem[],
  isRunning: boolean,
  showCompletedTools: boolean,
): Array<AgentFeedItem | ToolGroupItem> {
  let activeTurnStart = feed.length;
  if (isRunning) {
    for (let index = feed.length - 1; index >= 0; index -= 1) {
      const item = feed[index];
      if (item.kind === 'message' && item.role === 'user') {
        activeTurnStart = index;
        break;
      }
    }
  }
  const output: Array<AgentFeedItem | ToolGroupItem> = [];
  let completedTools: ToolGroupItem['tools'] = [];
  const flushTools = () => {
    if (showCompletedTools && completedTools.length) {
      output.push({
        id: `tool-group:${completedTools[0].id}:${completedTools.length}`,
        kind: 'tool-group',
        tools: completedTools,
      });
    }
    completedTools = [];
  };
  for (const [index, item] of feed.entries()) {
    if (item.kind === 'message' && item.role === 'user') flushTools();
    const isLiveTool = isRunning && index >= activeTurnStart;
    const isLocatableGenerationReceipt = item.kind === 'tool'
      && Boolean(item.generationInputNodeIds?.length || item.generationResultNodeIds?.length);
    if (item.kind === 'tool' && item.status === 'succeeded' && !isLiveTool && !isLocatableGenerationReceipt) {
      completedTools.push(item);
      continue;
    }
    output.push(item);
  }
  flushTools();
  return output;
}

function hydrateAttachmentsWithCanvasCatalog(
  attachments: readonly AgentSessionMediaReferenceView[] | undefined,
  imageAssetsById: ReadonlyMap<string, { previewUrl?: string | null; url: string }>,
  imageAssetsByNodeId: ReadonlyMap<string, { previewUrl?: string | null; url: string }>,
  hasCanvasNodes: boolean,
): AgentSessionMediaReferenceView[] | undefined {
  if (!attachments?.length) return undefined;
  return attachments.map((attachment) => {
    const validPreview = attachment.previewSource && !attachment.previewSource.startsWith('[redacted')
      ? attachment.previewSource
      : undefined;
    if (validPreview) return { ...attachment, previewSource: validPreview };
    const matched = imageAssetsById.get(attachment.assetId)
      ?? (attachment.nodeId ? imageAssetsByNodeId.get(attachment.nodeId) : undefined);
    if (matched) {
      return {
        ...attachment,
        availability: 'available',
        previewSource: matched.previewUrl || matched.url,
      };
    }
    if (attachment.origin === 'canvas-asset' && hasCanvasNodes) {
      return { ...attachment, availability: 'missing' };
    }
    return attachment;
  });
}

type Props = {
  projectId: string;
  activeView: 'conversation' | 'history' | 'tasks';
  nodes: ComponentProps<typeof GenerationTasksPanel>['nodes'];
  displayedFeed: AgentFeedItem[];
  sessions: Array<{ id: string; title: string; updatedAt: number }>;
  isRunning: boolean;
  showCompletedTools: boolean;
  pendingCount: number;
  hasPendingPlan: boolean;
  showNewItems: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  onStartConversation: () => void;
  onLoadSession: (sessionId: string) => void;
  onApproval: (item: Extract<AgentFeedItem, { kind: 'approval' }>, approve: boolean) => void;
  onBatchApproval: (items: Array<Extract<AgentFeedItem, { kind: 'approval' }>>, approve: boolean) => void;
  onLocate: (nodeIds: string[]) => void;
  onRestoreDraft: (message: string) => void;
  onDiagnose: (message: string) => void;
  onPlanChange: (item: Extract<AgentFeedItem, { kind: 'plan' }>, plan: AgentPlanDraft) => void;
  onPlanConfirm: (item: Extract<AgentFeedItem, { kind: 'plan' }>) => void;
  onPlanCancel: (item: Extract<AgentFeedItem, { kind: 'plan' }>) => void;
  onRollback: (item: Extract<AgentFeedItem, { kind: 'tool' }>) => void;
  onWithdrawTurn?: (item: Extract<AgentFeedItem, { kind: 'status' }>) => void;
  onStarterIntentSelect?: (selection: StarterIntentSelection) => void;
  onJumpToLatest: () => void;
};

type ApprovalItem = Extract<AgentFeedItem, { kind: 'approval' }>;

function approvalCommandType(item: ApprovalItem): string {
  const args = item.arguments;
  return args && typeof args === 'object' && 'type' in args && typeof args.type === 'string' ? args.type : '';
}

/**
 * UI projection only: same run + tool + command type become one card; each approval is still resolved
 * individually. Paid/external work stays one card per approval so cost and budget checks remain visible.
 */
function groupPendingApprovals(items: readonly ApprovalItem[]): ApprovalItem[][] {
  const groups = new Map<string, ApprovalItem[]>();
  for (const item of items) {
    const key = item.impact.externalSideEffect || item.toolName === 'request_user_input'
      ? item.id
      : `${item.runtimeId ?? 'builtin'}\u0000${item.runId}\u0000${item.toolName}\u0000${approvalCommandType(item)}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

export function CanvasAgentFeedViewport({
  projectId,
  activeView,
  nodes,
  displayedFeed,
  sessions,
  isRunning,
  showCompletedTools,
  pendingCount,
  hasPendingPlan,
  showNewItems,
  scrollRef,
  onScroll,
  onStartConversation,
  onLoadSession,
  onApproval,
  onBatchApproval,
  onLocate,
  onRestoreDraft,
  onDiagnose,
  onPlanChange,
  onPlanConfirm,
  onPlanCancel,
  onRollback,
  onWithdrawTurn,
  onStarterIntentSelect,
  onJumpToLatest,
}: Props) {
  const { t } = useTranslation();

  const { imageAssetsById, imageAssetsByNodeId, nodeTitlesById } = useMemo(() => {
    const byId = new Map<string, { title: string; nodeId: string; previewUrl?: string | null; url: string }>();
    const byNodeId = new Map<string, { title: string; nodeId: string; previewUrl?: string | null; url: string }>();
    const titles = new Map<string, string>();
    for (const node of nodes) {
      const displayName = typeof node.data?.displayName === 'string' ? node.data.displayName.trim() : '';
      if (displayName) titles.set(node.id, displayName);
    }
    for (const asset of buildCanvasAssetCatalog(nodes)) {
      if (asset.kind !== 'image') continue;
      byId.set(asset.id, asset);
      if (!byNodeId.has(asset.nodeId)) byNodeId.set(asset.nodeId, asset);
    }
    return { imageAssetsById: byId, imageAssetsByNodeId: byNodeId, nodeTitlesById: titles };
  }, [nodes]);

  const pendingApprovals = displayedFeed.filter(
    (item): item is ApprovalItem => (
      item.kind === 'approval' && item.status === 'pending' && item.expiresAt > Date.now()
    ),
  );
  const actionableApprovals = pendingApprovals.filter((item) => item.toolName !== 'request_user_input');
  const onlyQuestions = pendingApprovals.length > 0 && actionableApprovals.length === 0;
  const approvalGroups = groupPendingApprovals(pendingApprovals);
  const regularFeed = pendingApprovals.length
    ? displayedFeed.filter((item) => item.kind !== 'approval' || item.status !== 'pending' || item.expiresAt <= Date.now())
    : displayedFeed;

  // Group full regularFeed first so completed tool outputs always contribute reference chips
  // even when showCompletedTools=false hides completed tool step rows.
  const fullTurns = groupAgentFeedIntoTurns(regularFeed);
  let lastUserTurnIndex = -1;
  if (isRunning) {
    for (let index = fullTurns.length - 1; index >= 0; index -= 1) {
      const entry = fullTurns[index];
      if (entry.kind === 'turn' && entry.user) {
        lastUserTurnIndex = index;
        break;
      }
    }
  }

  const renderFeedCard = (item: AgentFeedItem, key = item.id): ReactNode => {
    const hydratedItem = item.kind === 'message' && item.attachments?.length
      ? {
          ...item,
          attachments: hydrateAttachmentsWithCanvasCatalog(
            item.attachments,
            imageAssetsById,
            imageAssetsByNodeId,
            nodes.length > 0,
          ),
        }
      : item;
    return (
      <AgentFeedCard
        key={key}
        item={hydratedItem}
        onApproval={onApproval}
        onLocate={onLocate}
        onRestoreDraft={onRestoreDraft}
        onDiagnose={onDiagnose}
        onPlanChange={onPlanChange}
        onPlanConfirm={onPlanConfirm}
        onPlanCancel={onPlanCancel}
        budgetDecision={hydratedItem.kind === 'approval'
          ? canvasAgentBudgetLedger.evaluate(projectId, hydratedItem.impact)
          : undefined}
        onBudgetLimitChange={(limit) => { canvasAgentBudgetLedger.setLimit(projectId, limit); }}
        onRollback={onRollback}
        onWithdrawTurn={onWithdrawTurn}
        decisionsLocked={isRunning}
      />
    );
  };

  const renderToolGroup = (item: ToolGroupItem) => (
    <details key={item.id} className="agent-feed-enter min-w-0 text-xs text-text-muted">
      <summary className="agent-step cursor-pointer list-none marker:content-none">
        <span className="agent-step__icon"><Wrench aria-hidden="true" /></span>
        <span className="agent-step__detail">{t('canvasAgent.completedToolCount', { count: item.tools.length })}</span>
        <ChevronRight className="agent-step__chevron" aria-hidden="true" />
      </summary>
      <div className="agent-step-body flex flex-col gap-0.5">
        {item.tools.map((tool) => renderFeedCard(tool))}
      </div>
    </details>
  );

  const enrichReferences = (events: readonly CanvasAgentToolEvent[], explicitNodeIds: readonly string[]): AgentReferenceChipData[] => {
    const rawRefs = collectReferencesFromToolEvents(events);
    for (const nodeId of explicitNodeIds) {
      if (nodeId && !rawRefs.some((ref) => ref.nodeId === nodeId)) {
        rawRefs.push({ nodeId, title: nodeId.slice(0, 12) });
      }
    }
    return rawRefs.slice(0, 12).map((ref) => {
      if (ref.assetId) {
        const asset = imageAssetsById.get(ref.assetId);
        if (asset) {
          return {
            ...ref,
            nodeId: ref.nodeId ?? asset.nodeId,
            title: asset.title || ref.title,
            thumbUrl: ref.thumbUrl ?? (asset.previewUrl || asset.url),
          };
        }
      }
      if (ref.nodeId) {
        const nodeAsset = imageAssetsByNodeId.get(ref.nodeId);
        const nodeTitle = nodeTitlesById.get(ref.nodeId);
        return {
          ...ref,
          title: nodeTitle || nodeAsset?.title || ref.title,
          thumbUrl: ref.thumbUrl ?? (nodeAsset ? (nodeAsset.previewUrl || nodeAsset.url) : undefined),
        };
      }
      return ref;
    });
  };

  return (
    <div
      ref={scrollRef}
      className={`ui-scrollbar relative min-h-0 flex-1 ${
        activeView === 'tasks' ? 'overflow-hidden' : 'overflow-y-auto p-3'
      }`}
      onScroll={onScroll}
    >
      {activeView === 'tasks' ? (
        <div key={activeView} className="agent-view-enter flex h-full min-h-0 flex-col">
          <GenerationTasksPanel nodes={nodes} />
        </div>
      ) : (
        <div key={activeView} className="agent-view-enter">
          {activeView === 'history' ? (
            <div className="space-y-2">
              <UiButton
                variant="secondary"
                disabled={isRunning || pendingCount > 0 || hasPendingPlan}
                className="min-h-11 w-full justify-start gap-2 text-xs"
                onClick={onStartConversation}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {t('canvasAgent.newConversation')}
              </UiButton>
              {sessions.length ? sessions.map((session) => (
                <UiButton
                  variant="ghost"
                  key={session.id}
                  type="button"
                  disabled={isRunning || pendingCount > 0 || hasPendingPlan}
                  className="h-auto w-full flex-col items-stretch rounded-[5px] border border-[var(--line)] px-3 py-2.5 text-left hover:border-[var(--line-strong)]"
                  onClick={() => onLoadSession(session.id)}
                >
                  <div className="truncate text-xs text-text-dark">{session.title}</div>
                  <div className="mt-1 text-[10px] text-text-muted">
                    {new Date(session.updatedAt).toLocaleString()}
                  </div>
                </UiButton>
              )) : (
                <div className="px-3 py-8 text-center text-xs text-text-muted">
                  {t('canvasAgent.noHistory')}
                </div>
              )}
            </div>
          ) : displayedFeed.length ? (
            <div className="agent-thread flex flex-col gap-3">
              {fullTurns.map((entry, turnIndex) => {
                if (entry.kind === 'item') {
                  const item = entry.item;
                  if (item.kind === 'tool-group') return renderToolGroup(item);
                  return renderFeedCard(item as AgentFeedItem);
                }

                const isLiveTurn = isRunning && (
                  lastUserTurnIndex >= 0 ? turnIndex >= lastUserTurnIndex : turnIndex === fullTurns.length - 1
                );
                const turnToolItems = entry.body.filter(
                  (candidate): candidate is Extract<AgentFeedItem, { kind: 'tool' }> => candidate.kind === 'tool',
                );
                const turnToolEvents: CanvasAgentToolEvent[] = turnToolItems.map((tool) => ({
                  toolName: tool.toolName,
                  callId: tool.id,
                  status: tool.status,
                  input: tool.input,
                  output: tool.output,
                  error: tool.error,
                }));
                const explicitTurnNodeIds = turnToolItems.flatMap((tool) => [
                  ...(tool.nodeIds ?? []),
                  ...(tool.generationInputNodeIds ?? []),
                  ...(tool.generationResultNodeIds ?? []),
                ]);
                const enrichedReferences = enrichReferences(turnToolEvents, explicitTurnNodeIds);

                const allTurnToolNodes = turnToolItems.map((tool) => renderFeedCard(tool));
                const turnSkillIds = entry.skills.flatMap((s) => s.skillIds);
                const skillNodes = showCompletedTools ? entry.skills.map((item) => renderFeedCard(item)) : [];
                const visibleStatuses = entry.statuses.filter((statusItem) => !(
                  statusItem.status === 'running'
                  && Boolean(entry.assistant?.text)
                  && statusItem.text === t('canvasAgent.thinking')
                ));
                const statusNodes = visibleStatuses.map((item) => renderFeedCard(item));

                const reasoningText = entry.reasoning.map((item) => item.detail || item.summary).filter(Boolean).join('\n\n');
                const reasoningSummary = entry.reasoning[0]?.summary
                  || (reasoningText ? reasoningText.slice(0, 96) : undefined);

                return (
                  <AgentTurnCard
                    key={entry.id}
                    userText={entry.user?.text}
                    userAttachments={hydrateAttachmentsWithCanvasCatalog(
                      entry.user?.attachments,
                      imageAssetsById,
                      imageAssetsByNodeId,
                      nodes.length > 0,
                    )}
                    assistantText={entry.assistant?.text}
                    assistantAttachments={hydrateAttachmentsWithCanvasCatalog(
                      entry.assistant?.attachments,
                      imageAssetsById,
                      imageAssetsByNodeId,
                      nodes.length > 0,
                    )}
                    assistantStreaming={entry.assistant?.streaming}
                    reasoningSummary={reasoningSummary}
                    reasoningDetail={reasoningText || undefined}
                    reasoningLive={isRunning && !entry.assistant}
                    toolEvents={turnToolEvents}
                    toolsRunning={isLiveTurn}
                    toolsOpen={showCompletedTools ? true : undefined}
                    skillIds={turnSkillIds}
                    extraReferences={enrichedReferences}
                    onLocateReference={(nodeId) => onLocate([nodeId])}
                    onSelectFollowUp={onRestoreDraft}
                    toolSteps={allTurnToolNodes.length ? <div className="flex flex-col gap-1">{allTurnToolNodes}</div> : undefined}
                    midSlot={skillNodes.length ? <div className="flex flex-col gap-1">{skillNodes}</div> : undefined}
                    footer={statusNodes.length ? <div className="flex flex-col gap-1.5">{statusNodes}</div> : undefined}
                  />
                );
              })}
              {pendingApprovals.length ? (
                <section className={onlyQuestions ? 'agent-feed-enter' : 'agent-feed-enter rounded-xl bg-warning/[0.05] p-1'} aria-label={t(onlyQuestions ? 'canvasAgent.question.title' : 'canvasAgent.approvalQueueTitle')}>
                  {!onlyQuestions ? <header className="flex items-center gap-2 px-2 py-1">
                    <p className="agent-card__eyebrow text-warning">
                      <ShieldCheck aria-hidden="true" />
                      <span>{t('canvasAgent.approvalQueueTitle')}</span>
                    </p>
                    <span className="ml-auto text-[11px] text-text-subtle">{t('canvasAgent.approvalQueueCount', { count: actionableApprovals.length })}</span>
                  </header> : null}
                  <div className={onlyQuestions ? 'flex flex-col gap-1.5' : 'ui-scrollbar flex max-h-[min(46vh,420px)] flex-col gap-1.5 overflow-y-auto'}>
                    {approvalGroups.map((group) => group.length === 1 ? (
                      <AgentFeedCard
                        key={group[0].id}
                        item={group[0]}
                        onApproval={onApproval}
                        onLocate={onLocate}
                        onRestoreDraft={onRestoreDraft}
                        onDiagnose={onDiagnose}
                        onPlanChange={onPlanChange}
                        onPlanConfirm={onPlanConfirm}
                        onPlanCancel={onPlanCancel}
                        budgetDecision={canvasAgentBudgetLedger.evaluate(projectId, group[0].impact)}
                        onBudgetLimitChange={(limit) => { canvasAgentBudgetLedger.setLimit(projectId, limit); }}
                        onRollback={onRollback}
                        decisionsLocked={isRunning}
                      />
                    ) : (
                      <article key={group[0].id} className="agent-card" aria-label={t('canvasAgent.mergedApprovalTitle', { count: group.length })}>
                        <div className="flex items-center gap-2">
                          <h3 className="agent-card__title mt-0 min-w-0 flex-1">{group[0].summary}</h3>
                          <span className="rounded-full bg-warning/15 px-1.5 text-[10px] text-warning">×{group.length}</span>
                        </div>
                        <p className="agent-card__body">{t('canvasAgent.mergedApprovalHint', { count: group.length })}</p>
                        <ol className="ui-scrollbar mt-2 max-h-40 list-decimal space-y-1 overflow-y-auto pl-5 text-[11.5px] leading-4 text-text-muted">
                          {group.map((item) => <li key={item.id} className="wrap-break-word">{item.impact.summary || item.summary}</li>)}
                        </ol>
                        <div className="agent-card__actions">
                          <UiButton variant="secondary" disabled={isRunning} className="min-h-9 text-xs" onClick={() => onBatchApproval(group, false)}>
                            {t('canvasAgent.rejectGroup', { count: group.length })}
                          </UiButton>
                          <UiButton variant="primary" disabled={isRunning} className="min-h-9 text-xs" onClick={() => onBatchApproval(group, true)}>
                            {t('canvasAgent.approveGroup', { count: group.length })}
                          </UiButton>
                        </div>
                      </article>
                    ))}
                  </div>
                  {actionableApprovals.length > 1 ? <footer className="sticky bottom-0 mt-1.5 grid grid-cols-2 gap-2 rounded-[14px] bg-elevated p-2 shadow-[var(--shadow-pop)]">
                    <UiButton
                      variant="primary"
                      disabled={isRunning}
                      className="min-h-11 gap-1.5 text-xs"
                      onClick={() => onBatchApproval(actionableApprovals, true)}
                    >
                      <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('canvasAgent.approveAll')}
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      disabled={isRunning}
                      className="min-h-11 gap-1.5 text-xs"
                      onClick={() => onBatchApproval(actionableApprovals, false)}
                    >
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('canvasAgent.rejectAll')}
                    </UiButton>
                  </footer> : null}
                </section>
              ) : null}
            </div>
          ) : (
            <StudioStarterViewport
              scope="canvas"
              subtitle={t('canvasAgent.emptyDescription')}
              onSelectIntent={(selection) => {
                if (onStarterIntentSelect) onStarterIntentSelect(selection);
                else onRestoreDraft(selection.prompt);
              }}
            />
          )}
        </div>
      )}

      {activeView !== 'tasks' && showNewItems ? (
        <UiButton
          variant="secondary"
          className="sticky bottom-2 left-1/2 z-10 mx-auto flex min-h-11 -translate-x-1/2 rounded-full text-xs shadow-[var(--shadow-pop)] sm:min-h-10"
          onClick={onJumpToLatest}
        >
          {t('canvasAgent.newItems')}
        </UiButton>
      ) : null}
    </div>
  );
}
