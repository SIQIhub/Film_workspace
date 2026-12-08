import {
  AgentContextDetails,
  formatAgentContextPercent,
  type AgentContextSessionItem,
  type AgentContextSourcesSummary,
} from '@/features/agents/ui/AgentContextDetails';
import {
  applyClipComposerDraft,
  EMPTY_CLIP_BRIDGE_COMPOSER_STATE,
  formatClipTimecodeShort,
  getComposerModesForScope,
  switchClipComposerScene,
  type ClipBridgeComposerState,
  type StudioComposerModeId,
} from '@/features/agents/domain/studioAssistantModel';
import { FourPointStarIcon } from '@/features/agents/ui/StudioStarterViewport';
import {
  getLatestEditorFocus,
  MINIMAX_EDITING_SCENES,
  subscribeClipComposerDraft,
  subscribeEditorFocus,
  type OscEditorFocusPayload,
} from '@/features/clip/domain/openreelEngineBridge';
import type { AgentContextUsage } from '../application/agentContextUsage';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  Clapperboard,
  Clock,
  Film,
  Gauge,
  ImageIcon,
  LayoutGrid,
  Plus,
  Settings2,
  Sparkles,
  Type,
  Video,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton } from '@/components/ui';
import {
  AgentComposer,
  AgentComposerPopover,
  AgentComposerTool,
  AgentModeOptions,
  AgentModelOptions,
  AgentModelPill,
  type AgentModelOption,
} from '@/features/agents/ui/AgentComposer';
import type { AgentComposerAssist } from '@/features/agents/ui/useAgentComposerAssist';
import type { AgentModelIssue, AgentSelectionSource } from '@/features/agents/ui/useAgentTurnSelection';
import type { CanvasAgentExecutionMode } from '../application/agentAutoApprovalPolicy';
import type { AgentTurnMediaInput } from '../domain/agentModel';

type ComposerMenu = 'models' | 'mode' | 'context' | 'composer-mode' | 'clip-scene' | null;

interface Props {
  /** Usable, tool-capable chat models offered for this turn. */
  textModels: AgentModelOption[];
  imageModels: AgentModelOption[];
  videoModels: AgentModelOption[];
  /** The model the next built-in turn really uses; null when the resolved choice cannot run. */
  selectedTextModel: (AgentModelOption & { supportsMultimodal?: boolean }) | null;
  requestedTextModel?: AgentModelOption | null;
  modelIssue?: AgentModelIssue | null;
  modelSource?: AgentSelectionSource;
  builtinRequiresDesktop?: boolean;
  externalRuntime?: { label: string; ready: boolean };
  selectedImageModelId: string | null;
  selectedVideoModelId: string | null;
  executionMode: CanvasAgentExecutionMode;
  draft: string;
  attachments?: AgentTurnMediaInput[];
  maxAttachments?: number;
  hasMissingAttachments?: boolean;
  isRunning: boolean;
  hasPendingApproval: boolean;
  hasPendingPlan: boolean;
  contextEstimateTokens: number;
  contextUsage?: AgentContextUsage;
  contextDraftTokens?: number;
  contextWindow?: number | null;
  contextSources?: AgentContextSourcesSummary;
  sessions?: readonly AgentContextSessionItem[];
  activeSessionId?: string | null;
  sessionSwitchDisabled?: boolean;
  onSelectSession?: (sessionId: string) => void;
  onNewConversation?: () => void;
  onTextModelChange: (id: string) => void;
  onImageModelChange: (id: string) => void;
  onVideoModelChange: (id: string) => void;
  onExecutionModeChange: (mode: CanvasAgentExecutionMode) => void;
  onDraftChange: (value: string) => void;
  onAttach: () => void;
  onAttachFiles?: (files: File[]) => Promise<void>;
  onRemoveAttachment: (assetId: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onSettings: () => void;
  /** Shared `/` skills and `@` mentions; the owner keeps the textarea ref so it can read the caret. */
  assist?: AgentComposerAssist;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Controlled Clip Studio bridge state & Studio composer mode (falls back to internal event listeners when omitted). */
  clipBridgeState?: ClipBridgeComposerState;
  onClipBridgeChange?: (next: ClipBridgeComposerState) => void;
  editorFocus?: OscEditorFocusPayload | null;
  composerModeId?: StudioComposerModeId | null;
  onComposerModeChange?: (modeId: StudioComposerModeId | null) => void;
}

type ContextEstimateTranslator = (
  key: string,
  values: { used: string; limit?: string },
) => string;

export function formatCanvasAgentContextEstimate(
  translate: ContextEstimateTranslator,
  usedTokens: number,
  contextWindow?: number | null,
): string {
  const used = usedTokens.toLocaleString();
  return contextWindow
    ? translate('canvasAgent.contextEstimate', {
        used,
        limit: contextWindow.toLocaleString(),
      })
    : translate('canvasAgent.contextEstimateUnknownLimit', { used });
}

function ContextRing({ percent }: { percent: number | null }) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={radius} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      {percent !== null ? (
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - percent / 100)}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  );
}

export function CanvasAgentComposer({
  textModels,
  imageModels,
  videoModels,
  selectedTextModel,
  requestedTextModel = null,
  modelIssue = null,
  modelSource = 'default',
  builtinRequiresDesktop,
  externalRuntime,
  selectedImageModelId,
  selectedVideoModelId,
  executionMode,
  draft,
  attachments = [],
  maxAttachments = 8,
  hasMissingAttachments = false,
  isRunning,
  hasPendingApproval,
  hasPendingPlan,
  contextEstimateTokens,
  contextUsage,
  contextDraftTokens,
  contextWindow,
  contextSources,
  sessions: _sessions,
  activeSessionId: _activeSessionId,
  sessionSwitchDisabled: _sessionSwitchDisabled = false,
  onSelectSession: _onSelectSession,
  onNewConversation: _onNewConversation,
  onTextModelChange,
  onImageModelChange,
  onVideoModelChange,
  onExecutionModeChange,
  onDraftChange,
  onAttach,
  onAttachFiles,
  onRemoveAttachment,
  onSend,
  onCancel,
  onSettings,
  assist,
  textareaRef,
  clipBridgeState: controlledBridge,
  onClipBridgeChange,
  editorFocus: controlledEditorFocus,
  composerModeId: controlledComposerMode,
  onComposerModeChange,
}: Props) {
  const { t } = useTranslation();
  const modelScrollRef = useRef<HTMLDivElement | null>(null);
  const textModelsRef = useRef<HTMLDivElement | null>(null);
  const imageModelsRef = useRef<HTMLDivElement | null>(null);
  const videoModelsRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [openMenu, setOpenMenu] = useState<ComposerMenu>(null);

  const [internalBridge, setInternalBridge] = useState<ClipBridgeComposerState>(EMPTY_CLIP_BRIDGE_COMPOSER_STATE);
  const [internalEditorFocus, setInternalEditorFocus] = useState<OscEditorFocusPayload | null>(() => getLatestEditorFocus());
  const [internalComposerMode, setInternalComposerMode] = useState<StudioComposerModeId | null>(null);

  const bridgeState = controlledBridge ?? internalBridge;
  const setBridgeState = (updater: ClipBridgeComposerState | ((prev: ClipBridgeComposerState) => ClipBridgeComposerState)) => {
    const next = typeof updater === 'function' ? updater(bridgeState) : updater;
    if (onClipBridgeChange) onClipBridgeChange(next);
    else setInternalBridge(next);
  };

  const editorFocus = controlledEditorFocus !== undefined ? controlledEditorFocus : internalEditorFocus;
  const composerModeId = controlledComposerMode !== undefined ? controlledComposerMode : internalComposerMode;
  const setComposerModeId = (next: StudioComposerModeId | null) => {
    if (onComposerModeChange) onComposerModeChange(next);
    else setInternalComposerMode(next);
  };

  useEffect(() => {
    if (controlledBridge !== undefined) return;
    return subscribeClipComposerDraft((payload) => {
      setInternalBridge((prev) => applyClipComposerDraft(prev, payload));
      requestAnimationFrame(() => textareaRef.current?.focus());
    });
  }, [controlledBridge, textareaRef]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onCommitDraft = (event: Event) => {
      const detail = (event as CustomEvent<{ tabAcceptText?: string; skillHint?: string }>).detail;
      if (!detail) return;
      if (detail.tabAcceptText) {
        onDraftChange(detail.tabAcceptText);
      }
      requestAnimationFrame(() => textareaRef.current?.focus());
    };
    window.addEventListener('osc:commit-clip-composer-draft', onCommitDraft);
    return () => window.removeEventListener('osc:commit-clip-composer-draft', onCommitDraft);
  }, [onDraftChange, textareaRef]);

  useEffect(() => {
    if (controlledEditorFocus !== undefined) return;
    return subscribeEditorFocus((focus) => setInternalEditorFocus(focus));
  }, [controlledEditorFocus]);

  const canAttach = attachments.length < maxAttachments;
  const blockedByVision = !externalRuntime && attachments.length > 0 && Boolean(selectedTextModel) && !selectedTextModel?.supportsMultimodal;
  const contextPercent = contextWindow
    ? Math.min(100, Math.round((contextEstimateTokens / contextWindow) * 100))
    : null;
  useEffect(() => { setOpenMenu(null); }, [externalRuntime?.label]);

  const closeMenu = () => {
    setOpenMenu(null);
    requestAnimationFrame(() => menuTriggerRef.current?.focus());
  };

  const toggleMenu = (menu: Exclude<ComposerMenu, null>, trigger: HTMLButtonElement) => {
    menuTriggerRef.current = trigger;
    setOpenMenu((current) => (current === menu ? null : menu));
  };

  const jumpToModelGroup = (target: HTMLDivElement | null) => {
    if (!target || !modelScrollRef.current) return;
    modelScrollRef.current.scrollTo({ top: target.offsetTop - 54, behavior: 'smooth' });
    requestAnimationFrame(() => target.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true }));
  };

  const hasCreationSlots = bridgeState.creationSlots.length > 0;
  const desktopHint = builtinRequiresDesktop && !hasCreationSlots ? t('canvasAgent.runtime.builtinRequiresDesktop') : null;

  if (!selectedTextModel && !externalRuntime && !textModels.length && !hasCreationSlots) {
    return (
      <footer className="agent-composer shrink-0 p-3.5 pt-2">
        {modelIssue && modelIssue !== 'unset' ? (
          <p className="mb-2 flex items-start gap-1.5 px-1 text-[11px] leading-5 text-warning" role="status">
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t(`rework.agent.selection.issue.${modelIssue}`, { model: requestedTextModel?.modelLabel ?? '' })}
          </p>
        ) : null}
        {desktopHint ? <p role="status" className="px-1 text-xs text-text-muted">{desktopHint}</p> : <UiButton variant="primary" className="min-h-11 w-full gap-2 rounded-[10px] text-sm" onClick={onSettings}>
          <Settings2 className="h-4 w-4" aria-hidden="true" />
          {t('canvasAgent.configureModel')}
        </UiButton>}
      </footer>
    );
  }

  const builtinReady = Boolean(
    externalRuntime ? externalRuntime.ready : hasCreationSlots || (!builtinRequiresDesktop && selectedTextModel),
  );
  const hint = desktopHint ?? (hasPendingApproval
    ? t('canvasAgent.resolveApprovalHint')
    : hasPendingPlan
      ? t('canvasAgent.resolvePlanHint')
      : blockedByVision
        ? t('canvasAgent.switchToVisionModelHint')
        : externalRuntime && !externalRuntime.ready
          ? t('canvasAgent.runtime.unavailableHint')
          : null);

  const activeFocusReady = editorFocus && editorFocus.availability === 'ready' ? editorFocus : null;
  const clipFocusActive = activeFocusReady?.capabilityId === 'plugin:clip-studio';
  const scopedComposerModes = getComposerModesForScope(clipFocusActive ? 'clip' : 'canvas');
  const activeStudioMode = scopedComposerModes.find((item) => item.id === composerModeId) ?? null;

  const menu = openMenu === 'models' && !externalRuntime ? (
    <AgentComposerPopover title={t('canvasAgent.modelMenuTitle')} onClose={closeMenu}>
      <div className="sticky top-0 z-10 -mx-2.5 -mt-2.5 border-b border-[var(--line)] bg-(--ui-surface-panel) px-2.5 pb-2 pt-2.5">
        <div className="grid grid-cols-3 gap-1 rounded-[8px] bg-[var(--hover)] p-1">
          {[
            { label: t('canvasAgent.modelTabs.text'), icon: <Type className="h-3.5 w-3.5" />, ref: textModelsRef },
            { label: t('canvasAgent.modelTabs.image'), icon: <ImageIcon className="h-3.5 w-3.5" />, ref: imageModelsRef },
            { label: t('canvasAgent.modelTabs.video'), icon: <Video className="h-3.5 w-3.5" />, ref: videoModelsRef },
          ].map((item) => (
            <UiButton
              variant="ghost"
              key={item.label}
              className="min-h-9 gap-1.5 rounded-[6px] px-2 text-[11px]"
              onClick={() => jumpToModelGroup(item.ref.current)}
            >
              {item.icon}
              {item.label}
            </UiButton>
          ))}
        </div>
      </div>
      <div ref={modelScrollRef} className="ui-scrollbar -mx-2.5 max-h-[min(320px,42vh)] overflow-y-auto px-2.5 pt-3">
        <div ref={textModelsRef}>
          <AgentModelOptions
            icon={<Type className="h-3.5 w-3.5" />}
            title={t('canvasAgent.textModels')}
            entries={textModels}
            selectedId={selectedTextModel?.id ?? null}
            onChange={(id) => { onTextModelChange(id); closeMenu(); }}
            emptyLabel={t('canvasAgent.noTextModels')}
          />
        </div>
        <div ref={imageModelsRef}>
          <AgentModelOptions
            icon={<ImageIcon className="h-3.5 w-3.5" />}
            title={t('canvasAgent.imageModels')}
            entries={imageModels}
            selectedId={selectedImageModelId}
            onChange={onImageModelChange}
            emptyLabel={t('canvasAgent.noImageModels')}
          />
        </div>
        <div ref={videoModelsRef}>
          <AgentModelOptions
            icon={<Video className="h-3.5 w-3.5" />}
            title={t('canvasAgent.videoModels')}
            entries={videoModels}
            selectedId={selectedVideoModelId}
            onChange={onVideoModelChange}
            emptyLabel={t('canvasAgent.noVideoModels')}
          />
        </div>
        <UiButton variant="secondary" className="mt-2 min-h-10 w-full gap-2 text-xs" onClick={onSettings}>
          <Settings2 className="h-3.5 w-3.5" />
          {t('canvasAgent.manageModels')}
        </UiButton>
      </div>
    </AgentComposerPopover>
  ) : openMenu === 'composer-mode' ? (
    <AgentComposerPopover title="切换创作模式" onClose={closeMenu}>
      <div role="listbox" aria-label={clipFocusActive ? '剪辑创作模式' : '画布创作模式'} className="space-y-1">
        {scopedComposerModes.map((modeOption) => {
          const selected = composerModeId === modeOption.id;
          return (
            <button
              key={modeOption.id}
              type="button"
              role="option"
              aria-selected={selected}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[var(--hover)] ${
                selected ? 'bg-[#00c1cd]/12 text-[#00c1cd]' : 'text-text-dark'
              }`}
              onClick={() => {
                const next = selected ? null : modeOption.id;
                setComposerModeId(next);
                closeMenu();
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{modeOption.label}</span>
                <span className="mt-0.5 block truncate text-[11px] text-text-muted">{modeOption.description}</span>
              </span>
              {selected ? <Check className="h-4 w-4 shrink-0 text-[#00c1cd]" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
    </AgentComposerPopover>
  ) : openMenu === 'clip-scene' && bridgeState.editingSkill ? (
    <AgentComposerPopover title="切换 Agent 剪辑场景" onClose={closeMenu}>
      <div role="listbox" aria-label="Agent剪辑7大场景" className="space-y-1">
        {MINIMAX_EDITING_SCENES.map((scene) => {
          const selected = bridgeState.editingSkill?.sceneId === scene.id;
          return (
            <button
              key={scene.id}
              type="button"
              role="option"
              aria-selected={selected}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[var(--hover)] ${
                selected ? 'bg-[#00c1cd]/12 text-[#00c1cd]' : 'text-text-dark'
              }`}
              onClick={() => {
                setBridgeState((prev) => switchClipComposerScene(prev, scene.id));
                closeMenu();
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold">{scene.label}</span>
                <span className="mt-0.5 block truncate text-[11px] text-text-muted">{scene.description}</span>
              </span>
              {selected ? <Check className="h-4 w-4 shrink-0 text-[#00c1cd]" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
    </AgentComposerPopover>
  ) : openMenu === 'mode' && !externalRuntime ? (
    <AgentComposerPopover title={t('canvasAgent.executionMode')} onClose={closeMenu}>
      <AgentModeOptions value={executionMode} onChange={(mode) => { onExecutionModeChange(mode); closeMenu(); }} />
    </AgentComposerPopover>
  ) : openMenu === 'context' && !externalRuntime ? (
    <AgentComposerPopover title={t('canvasAgent.contextUsage')} onClose={closeMenu}>
      <AgentContextDetails
        usage={contextUsage}
        contextWindow={contextWindow}
        draftTokens={contextDraftTokens}
        modelId={selectedTextModel?.id}
        sources={contextSources}
      />
    </AgentComposerPopover>
  ) : null;

  const hasHeaderChips = Boolean(
    activeFocusReady ||
      activeStudioMode ||
      bridgeState.editingSkill ||
      bridgeState.material ||
      bridgeState.quotes.length > 0 ||
      bridgeState.creationSlots.length > 0,
  );

  const headerChips = hasHeaderChips ? (
    <div
      className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 pt-1"
      data-testid="composer-bridge-chips"
    >
      {activeFocusReady ? (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[#00c1cd]/30 bg-[#00c1cd]/[0.08] px-2 py-0.5 font-mono text-[10.5px] text-[#00c1cd]"
          data-testid="editor-focus-indicator"
          title={`当前聚焦时间线 ${activeFocusReady.target.sourceResourceId}`}
        >
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{formatClipTimecodeShort(activeFocusReady.selection.playheadSec)}</span>
          <span className="opacity-60">·</span>
          <span>已选 {activeFocusReady.selection.clipIds.length} 片段</span>
        </span>
      ) : null}

      {activeStudioMode ? (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[#00c1cd] bg-[#00c1cd]/12 py-0.5 pl-2 pr-1 text-[11px] font-medium text-[#00c1cd]"
          data-testid="composer-active-mode-badge"
        >
          <FourPointStarIcon className="h-3 w-3" />
          <span>{activeStudioMode.label}</span>
          <button
            type="button"
            aria-label={`移除模式 ${activeStudioMode.label}`}
            className="rounded-full p-0.5 hover:bg-[#00c1cd]/20"
            onClick={() => setComposerModeId(null)}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : null}

      {bridgeState.editingSkill ? (
        <span
          className="inline-flex items-center rounded-full border border-[#00c1cd]/45 bg-[#00c1cd]/12 text-[11px] font-medium text-[#00c1cd]"
          data-testid="chip-editing-skill"
        >
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-l-full py-0.5 pl-2 pr-1 hover:bg-[#00c1cd]/15"
            onClick={(event) => toggleMenu('clip-scene', event.currentTarget)}
            title="点击切换 7 种 Agent 剪辑场景"
          >
            <span>剪辑台 | / {bridgeState.editingSkill.sceneLabel}</span>
            <ChevronDown className="h-3 w-3 opacity-80" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="移除剪辑模式胶囊"
            className="rounded-r-full py-0.5 pr-1.5 pl-0.5 hover:bg-[#00c1cd]/20"
            onClick={() =>
              setBridgeState((prev) => ({
                ...prev,
                editingSkill: null,
                ghostPrompt: prev.quotes.length || prev.creationSlots.length ? prev.ghostPrompt : null,
                tabMaterializeText: prev.quotes.length || prev.creationSlots.length ? prev.tabMaterializeText : null,
              }))
            }
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : null}

      {bridgeState.material ? (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[var(--line-strong)] bg-elevated py-0.5 pl-2 pr-1 text-[11px] text-text-dark"
          data-testid="chip-target-material"
        >
          <Clapperboard className="h-3 w-3 shrink-0 text-[#00c1cd]" aria-hidden="true" />
          <span className="max-w-44 truncate">{bridgeState.material.label}</span>
          <button
            type="button"
            aria-label={`移除素材胶囊 ${bridgeState.material.label}`}
            className="rounded-full p-0.5 hover:bg-[var(--hover)]"
            onClick={() => setBridgeState((prev) => ({ ...prev, material: null }))}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : null}

      {bridgeState.quotes.map((quote) => (
        <span
          key={quote.clipId}
          className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 py-0.5 pl-2 pr-1 text-[11px] text-text-dark"
          data-testid="chip-timeline-quote"
        >
          <Film className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          <span className="max-w-52 truncate">
            {quote.clipTitle} ({quote.formattedRange})
          </span>
          <button
            type="button"
            aria-label={`移除时间线引用 ${quote.clipTitle}`}
            className="rounded-full p-0.5 hover:bg-[var(--hover)]"
            onClick={() =>
              setBridgeState((prev) => ({
                ...prev,
                quotes: prev.quotes.filter((item) => item.clipId !== quote.clipId),
              }))
            }
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}

      {bridgeState.creationSlots.map((slot) => (
        <span
          key={slot.creationId}
          className="inline-flex items-center gap-1 rounded-full border border-[#7c5cff]/45 bg-[#7c5cff]/14 py-0.5 pl-2 pr-1 text-[11px] font-medium text-text-dark"
          data-testid="chip-creation-slot"
        >
          <Sparkles className="h-3 w-3 shrink-0 text-[#7c5cff]" aria-hidden="true" />
          <span className="max-w-56 truncate">
            待生成槽位 #{slot.creationId.slice(0, 8)} ({slot.mediaType})
          </span>
          <button
            type="button"
            aria-label={`移除待生成槽位 ${slot.creationId}`}
            className="rounded-full p-0.5 hover:bg-[var(--hover)]"
            onClick={() =>
              setBridgeState((prev) => ({
                ...prev,
                creationSlots: prev.creationSlots.filter((item) => item.creationId !== slot.creationId),
              }))
            }
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
    </div>
  ) : null;

  return (
    <footer className="agent-composer shrink-0 p-3.5 pt-2">
      <AgentComposer
        value={draft}
        placeholder={t('canvasAgent.placeholder')}
        ghostPrompt={bridgeState.ghostPrompt}
        onTabAcceptGhost={() => {
          if (!bridgeState.tabMaterializeText) return false;
          onDraftChange(bridgeState.tabMaterializeText);
          return true;
        }}
        headerChips={headerChips}
        textareaRef={textareaRef}
        assist={assist}
        running={isRunning}
        submitDisabled={!draft.trim() || !builtinReady || hasPendingApproval || hasPendingPlan || blockedByVision || hasMissingAttachments}
        hint={hint}
        attachments={attachments}
        onRemoveAttachment={onRemoveAttachment}
        onAttachFiles={onAttachFiles}
        menu={menu}
        alerts={<>
          {externalRuntime ? <p className="mb-2 px-1 text-[11px] leading-5 text-text-muted">{t('canvasAgent.runtime.composerHint', { runtime: externalRuntime.label })}</p> : null}
          {hasMissingAttachments ? (
            <p className="agent-note mb-2" data-tone="danger" role="alert">
              <CircleAlert className="mt-[3px] shrink-0" aria-hidden="true" />
              <span>{t('canvasAgent.missingAttachmentBeforeSend')}</span>
            </p>
          ) : null}
        </>}
        tools={<>
          <AgentComposerTool
            label={canAttach ? t('canvasAgent.addAttachment') : t('canvasAgent.attachmentLimit', { max: maxAttachments })}
            disabled={!canAttach}
            onClick={() => { setOpenMenu(null); onAttach(); }}
          >
            <Plus />
          </AgentComposerTool>

          <AgentComposerTool
            label="模式"
            expanded={openMenu === 'composer-mode'}
            onClick={(event) => toggleMenu('composer-mode', event.currentTarget)}
          >
            <LayoutGrid />
            <span className="agent-pill__label">{activeStudioMode ? activeStudioMode.label : '模式'}</span>
          </AgentComposerTool>

          {assist ? (
            <AgentComposerTool
              label={t('rework.skills.pickerTitle')}
              expanded={assist.skillsOpen}
              onClick={() => { setOpenMenu(null); assist.toggleSkills(); }}
            >
              <BookOpen />
              <span className="agent-pill__label">技能</span>
            </AgentComposerTool>
          ) : null}

          {!externalRuntime ? (
            <AgentModelPill
              model={selectedTextModel}
              requestedModel={requestedTextModel}
              issue={modelIssue}
              source={modelSource}
              open={openMenu === 'models'}
              onClick={(event) => toggleMenu('models', event.currentTarget)}
            />
          ) : null}

          {!externalRuntime ? (
            <>
              <AgentComposerTool label={t('canvasAgent.executionMode')} expanded={openMenu === 'mode'} onClick={(event) => toggleMenu('mode', event.currentTarget)}>
                <Gauge />
                <span className="agent-pill__label hidden sm:block">{t(`canvasAgent.executionModes.${executionMode}.short`)}</span>
              </AgentComposerTool>
              <button
                type="button"
                className="agent-ring"
                aria-label={t('canvasAgent.contextUsage')}
                title={formatCanvasAgentContextEstimate(t, contextEstimateTokens, contextWindow)}
                aria-expanded={openMenu === 'context'}
                onClick={(event) => toggleMenu('context', event.currentTarget)}
              >
                <ContextRing percent={contextPercent} />
                {contextUsage?.modelId === selectedTextModel?.id ? <span className="text-[11px] tabular-nums">{formatAgentContextPercent(contextEstimateTokens, contextWindow)}</span> : null}
              </button>
            </>
          ) : null}
        </>}
        status={blockedByVision ? <span className="mr-1 text-[10px] text-warning">{t('canvasAgent.switchToVisionModel')}</span> : null}
        onChange={onDraftChange}
        onSubmit={onSend}
        onStop={onCancel}
      />
    </footer>
  );
}
