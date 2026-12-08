import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Clock3,
  GraduationCap,
  Link2,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  PanelRight,
  PictureInPicture2,
  Plus,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiIconButton } from '@/components/ui';
import { FourPointStarIcon } from '@/features/agents/ui/StudioStarterViewport';
import type { AgentModelIssue } from '@/features/agents/ui/useAgentTurnSelection';
import type { CanvasAgentExecutionMode } from '../application/agentAutoApprovalPolicy';
import { openQaReportPanel } from '@/features/qa/qaEvents';
import { openSettingsDialog } from '@/features/settings/settingsEvents';
import { openSkillCenterDialog } from '@/features/skills/ui/openSkillCenter';
import type { CanvasAgentDockMode, CanvasAgentView } from './agentPanelStore';

interface Props {
  selectedEntry?: { providerLabel: string; modelLabel: string } | null;
  /** Why the built-in runtime has no runnable model; named instead of a generic "no model". */
  modelIssue?: AgentModelIssue | null;
  requestedModelLabel?: string;
  runtimeLabel?: string;
  scopeBadge?: string;
  historyEnabled?: boolean;
  sessions?: ReadonlyArray<{ id: string; title: string; updatedAt: number }>;
  activeSessionId?: string | null;
  sessionSwitchDisabled?: boolean;
  onLoadSession?: (sessionId: string) => void;
  executionMode?: CanvasAgentExecutionMode;
  onExecutionModeChange?: (mode: CanvasAgentExecutionMode) => void;
  dockMode?: CanvasAgentDockMode;
  onToggleDockMode?: () => void;
  activeView: CanvasAgentView;
  taskCount: number;
  isRunning: boolean;
  isReady?: boolean;
  activityText?: string | null;
  showCompletedTools: boolean;
  onToggleCompletedTools: () => void;
  onNewConversation: () => void;
  onViewChange: (view: CanvasAgentView) => void;
  onOpenExternalConnection: () => void;
  onClose: () => void;
  closeRef: RefObject<HTMLButtonElement | null>;
}

function HeaderAction({
  label,
  active = false,
  disabled = false,
  badge = 0,
  onClick,
  children,
  buttonRef,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  badge?: number;
  onClick: () => void;
  children: ReactNode;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <UiIconButton
      ref={buttonRef}
      size="lg"
      active={active}
      disabled={disabled}
      className="relative h-8 w-8"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
      {badge > 0 ? (
        <span className="absolute right-0.5 top-0.5 min-w-3.5 rounded-full bg-warning/15 px-0.5 text-[9px] font-semibold leading-3.5 text-warning">
          {Math.min(99, badge)}
        </span>
      ) : null}
    </UiIconButton>
  );
}

export function CanvasAgentHeader({
  selectedEntry,
  modelIssue = null,
  requestedModelLabel = '',
  runtimeLabel,
  scopeBadge = '画布',
  historyEnabled = true,
  sessions = [],
  activeSessionId = null,
  sessionSwitchDisabled = false,
  onLoadSession,
  executionMode,
  onExecutionModeChange,
  dockMode = 'docked',
  onToggleDockMode,
  activeView,
  taskCount,
  isRunning,
  isReady = Boolean(selectedEntry),
  activityText,
  showCompletedTools,
  onToggleCompletedTools,
  onNewConversation,
  onViewChange,
  onOpenExternalConnection,
  onClose,
  closeRef,
}: Props) {
  const { t } = useTranslation();
  const connectionStatus = isRunning
    ? activityText || t('canvasAgent.statusThinking')
    : runtimeLabel
      ? `${runtimeLabel} · ${t(isReady ? 'canvasAgent.statusReady' : 'canvasAgent.runtime.status.unavailable')}`
      : isReady
        ? selectedEntry ? `${selectedEntry.providerLabel} / ${selectedEntry.modelLabel}` : t('canvasAgent.statusReady')
        : modelIssue
          ? t(`rework.agent.selection.issue.${modelIssue}`, { model: requestedModelLabel })
          : t('canvasAgent.noModel');

  const [openPopover, setOpenPopover] = useState<'history' | 'settings' | null>(null);
  const clusterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openPopover) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !clusterRef.current?.contains(event.target)) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [openPopover]);

  return (
    <header className="shrink-0 border-b border-[var(--line)] bg-elevated" data-testid="studio-assistant-header">
      <div className="flex min-h-[56px] items-center gap-2 px-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#00c1cd]/14 text-[#00c1cd]">
          <FourPointStarIcon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[14px] font-semibold text-text-dark">{t('canvasAgent.title')}</span>
            <span className="shrink-0 rounded-full border border-[#00c1cd]/35 bg-[#00c1cd]/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#00c1cd]">
              {scopeBadge}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-text-muted">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isRunning ? 'bg-warning' : isReady ? 'bg-success' : 'bg-text-muted/45'}`} />
            <span className="truncate">{connectionStatus}</span>
          </div>
        </div>

        <div ref={clusterRef} className="relative flex items-center gap-0.5">
          <HeaderAction label={t('canvasAgent.newConversation')} onClick={onNewConversation}>
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
          </HeaderAction>

          <HeaderAction
            label={t('canvasAgent.history')}
            active={openPopover === 'history' || activeView === 'history'}
            disabled={!historyEnabled}
            onClick={() => {
              if (onLoadSession) {
                setOpenPopover((prev) => (prev === 'history' ? null : 'history'));
              } else {
                onViewChange(activeView === 'history' ? 'conversation' : 'history');
              }
            }}
          >
            <Clock3 className="h-4 w-4" aria-hidden="true" />
          </HeaderAction>

          <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-[var(--line-strong)]" />

          <HeaderAction
            label={t('canvasAgent.moreActions')}
            active={openPopover === 'settings'}
            onClick={() => setOpenPopover((prev) => (prev === 'settings' ? null : 'settings'))}
          >
            <Settings2 className="h-4 w-4" aria-hidden="true" />
          </HeaderAction>

          {onToggleDockMode ? (
            <HeaderAction
              label={dockMode === 'floating' ? '停靠到右侧栏' : '切换为独立浮动窗口'}
              active={dockMode === 'floating'}
              onClick={onToggleDockMode}
            >
              {dockMode === 'floating' ? (
                <PanelRight className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PictureInPicture2 className="h-4 w-4" aria-hidden="true" />
              )}
            </HeaderAction>
          ) : null}

          <HeaderAction buttonRef={closeRef} label={t('common.close')} onClick={onClose}>
            <Minus className="h-4 w-4" aria-hidden="true" />
          </HeaderAction>

          {openPopover === 'history' ? (
            <div
              role="dialog"
              aria-label="历史记录"
              className="ui-menu absolute right-0 top-[calc(100%+6px)] z-50 w-64 p-1.5"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenPopover(null);
                }
              }}
            >
              <div className="flex items-center justify-between border-b border-[var(--line)] px-2 pb-1.5 pt-1">
                <span className="text-xs font-semibold text-text-dark">历史记录</span>
                <button
                  type="button"
                  disabled={sessionSwitchDisabled}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#00c1cd] hover:bg-[var(--hover)] disabled:opacity-45"
                  onClick={() => {
                    onNewConversation();
                    setOpenPopover(null);
                  }}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  新建会话
                </button>
              </div>
              <div className="ui-scrollbar mt-1 max-h-60 space-y-0.5 overflow-y-auto">
                {sessions.length > 0 ? (
                  sessions.map((session) => (
                    <button
                      key={session.id}
                      type="button"
                      disabled={sessionSwitchDisabled}
                      className={`flex w-full flex-col rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--hover)] disabled:opacity-45 ${
                        session.id === activeSessionId ? 'bg-[#00c1cd]/10 text-text-dark' : 'text-text-muted'
                      }`}
                      onClick={() => {
                        onLoadSession?.(session.id);
                        setOpenPopover(null);
                      }}
                    >
                      <span className="truncate text-xs font-medium text-text-dark">{session.title}</span>
                      <span className="mt-0.5 text-[10px] text-text-subtle">
                        {new Date(session.updatedAt).toLocaleString()}
                      </span>
                    </button>
                  ))
                ) : (
                  <div className="px-2.5 py-5 text-center text-[11px] text-text-muted">
                    {t('canvasAgent.noHistory')}
                  </div>
                )}
              </div>
              <div className="mt-1 border-t border-[var(--line)] pt-1">
                <button
                  type="button"
                  className="ui-menu__item min-h-8 w-full justify-center rounded-md text-[11px] text-text-muted"
                  onClick={() => {
                    onViewChange('history');
                    setOpenPopover(null);
                  }}
                >
                  查看全部历史列表
                </button>
              </div>
            </div>
          ) : null}

          {openPopover === 'settings' ? (
            <div
              role="menu"
              aria-label={t('canvasAgent.moreActions')}
              className="ui-menu absolute right-0 top-[calc(100%+6px)] z-50 w-60 p-1.5"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenPopover(null);
                }
              }}
            >
              {executionMode && onExecutionModeChange ? (
                <div className="mb-1 border-b border-[var(--line)] px-2 pb-2 pt-1">
                  <div className="mb-1.5 text-[10.5px] font-medium text-text-subtle">执行自主度</div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--hover)] p-0.5">
                    {(['manual', 'auto', 'full'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                          executionMode === mode
                            ? 'bg-[#00c1cd]/18 text-[#00c1cd]'
                            : 'text-text-muted hover:text-text-dark'
                        }`}
                        onClick={() => {
                          onExecutionModeChange(mode);
                          setOpenPopover(null);
                        }}
                      >
                        {mode === 'manual' ? '手动审批' : mode === 'auto' ? '自动读写' : '全自动'}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  openSettingsDialog({ category: 'providersChat' });
                  setOpenPopover(null);
                }}
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
              >
                <SlidersHorizontal className="h-4 w-4 text-text-muted" aria-hidden="true" />
                模型与渠道设置
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showCompletedTools}
                onClick={() => {
                  onToggleCompletedTools();
                  setOpenPopover(null);
                }}
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
              >
                <Wrench className="h-4 w-4 text-text-muted" aria-hidden="true" />
                {showCompletedTools ? t('canvasAgent.hideCompletedTools') : t('canvasAgent.showCompletedTools')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  openQaReportPanel();
                  setOpenPopover(null);
                }}
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
              >
                <ShieldCheck className="h-4 w-4 text-text-muted" aria-hidden="true" />
                0.68 质检门禁面板
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  openSkillCenterDialog();
                  setOpenPopover(null);
                }}
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
              >
                <GraduationCap className="h-4 w-4 text-text-muted" aria-hidden="true" />
                技能中心
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onOpenExternalConnection();
                  setOpenPopover(null);
                }}
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
              >
                <Link2 className="h-4 w-4 text-text-muted" aria-hidden="true" />
                {t('canvasAgent.externalConnection')}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <nav className="flex items-center gap-1 px-3 pb-2" aria-label={t('canvasAgent.navigation')}>
        {([
          ['conversation', t('canvasAgent.conversation'), MessageSquare],
          ['history', t('canvasAgent.history'), Clock3],
          ['tasks', t('canvasAgent.tasks'), ListChecks],
        ] as const).map(([view, label, Icon]) => (
          <UiButton
            variant="ghost"
            key={view}
            type="button"
            aria-current={activeView === view ? 'page' : undefined}
            disabled={view === 'history' && !historyEnabled}
            title={view === 'history' && !historyEnabled ? t('canvasAgent.runtime.historyBuiltinOnly') : undefined}
            onClick={() => onViewChange(view)}
            className={`min-h-8 min-w-0 flex-1 gap-1.5 rounded-md px-2 text-xs ${
              activeView === view ? 'bg-accent/12 text-accent hover:bg-accent/15 hover:text-accent' : ''
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{label}</span>
            {view === 'tasks' && taskCount > 0 && (
              <span className="rounded-full bg-warning/15 px-1 text-[10px] font-semibold leading-4 text-warning">
                {Math.min(taskCount, 99)}
              </span>
            )}
          </UiButton>
        ))}
        <UiButton
          variant="ghost"
          type="button"
          aria-label="质检"
          title="质检"
          onClick={() => openQaReportPanel()}
          className="min-h-8 shrink-0 gap-1 rounded-md px-2 text-xs text-text-muted hover:text-[#00c1cd]"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>质检</span>
        </UiButton>
      </nav>
    </header>
  );
}
