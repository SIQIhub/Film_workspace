import { AgentContextDetails, AgentContextRing, formatAgentContextPercent } from './AgentContextDetails';
import {
  getComposerModesForScope,
  type StudioComposerModeId,
} from '../domain/studioAssistantModel';
import { FourPointStarIcon, StudioStarterViewport } from './StudioStarterViewport';
import { useAgentContextUsage, estimateAgentTextTokens } from '@/features/canvas/agent/application/agentContextUsage';
import { MAX_AGENT_MEDIA_ATTACHMENTS, validateAgentImageFile } from '@/features/canvas/agent/application/agentMediaResolver';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isTauri } from '@tauri-apps/api/core';
import {
  ArrowDown,
  BookOpen,
  Check,
  Clock3,
  Gauge,
  GraduationCap,
  LayoutGrid,
  MessageSquarePlus,
  Minus,
  PanelRight,
  Paperclip,
  PictureInPicture2,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { UiButton, UiIconButton } from "@/components/ui";
import { openSkillCenterDialog } from "@/features/skills/ui/openSkillCenter";
import { getScopedAgentSession } from "../application/scopedAgentSession";
import type { AgentTurnMediaInput } from "@/features/canvas/agent/domain/agentModel";
import { useProjectStore } from "@/stores/projectStore";
import { saveAsset, getAssetPortableSource } from "@/features/assets/application/assetCatalog";
import { openSettingsDialog } from "@/features/settings/settingsEvents";
import { mergeTurnMedia, useAgentComposerAssist } from "./useAgentComposerAssist";
import { takeHomeAgentMessage } from "./homeAgentHandoff";
import { AgentCanvasPlanPreview, AgentChannelProfileSummary } from "./AgentApprovalPreview";
import { AgentApprovalCard } from "./AgentApprovalCard";
import {
  AgentComposer,
  AgentComposerPopover,
  AgentComposerTool,
  AgentModeOptions,
  AgentModelOptions,
  AgentModelPill,
} from "./AgentComposer";
import { AgentNotice, agentToolTitle } from "./AgentThread";
import { AgentToolStep, agentToolFailureText, buildAgentToolStepRaw, resolveAgentToolTag } from "./AgentToolStep";
import { AgentTurnCard } from "./agent-ui/AgentTurnCard";
import { collectReferencesFromToolEvents } from "./agent-ui/parseToolResultReferences";
import { partitionThreadForWorkbench } from "./agent-ui/partitionAgentTurns";
import { readableAgentFailure } from "./agentFailureText";
import { AgentFailureNotice } from './AgentFailureNotice';
import { useConversationScroll } from './useConversationScroll';
import { useAgentTurnSelection } from "./useAgentTurnSelection";

export type ScopedAgentPanelScope = "home" | "stage" | "clip";

export interface ScopedAgentPresetSeed {
  token: number;
  prompt: string;
  skillId?: string;
}

type Props = {
  scope: ScopedAgentPanelScope;
  projectId?: string;
  onSettings?: () => void;
  compact?: boolean;
  onClose?: () => void;
  presetSeed?: ScopedAgentPresetSeed | null;
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ScopedAgentPanel({ scope, projectId, onSettings, compact = false, onClose, presetSeed }: Props) {
  const { t } = useTranslation();
  const activeProjectId = useProjectStore((state) => state.currentProjectId);
  const effectiveProjectId = scope === "home" ? undefined : (projectId ?? activeProjectId ?? (scope === "clip" ? "clip" : undefined));
  const sessionScope = scope;
  const service = useMemo(
    () => getScopedAgentSession({ scope: sessionScope, projectId: effectiveProjectId }),
    [sessionScope, effectiveProjectId],
  );
  const state = useSyncExternalStore(service.subscribe, service.getSnapshot, service.getSnapshot);
  // Turn boundaries rewrite the saved conversation's model/mode; re-read it when they pass.
  const selection = useAgentTurnSelection(state.sessionId, `${state.status}:${state.messages.length}`);
  const model = selection.model;
  const savedContextUsage = useAgentContextUsage(state.sessionId);
  const contextUsage = savedContextUsage?.modelId === model?.id ? savedContextUsage : undefined;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [media, setMedia] = useState<AgentTurnMediaInput[]>([]);
  const [menu, setMenu] = useState<"models" | "mode" | "context" | "composer-mode" | null>(null);
  const [composerModeId, setComposerModeId] = useState<StudioComposerModeId | null>(null);
  const [headerPopover, setHeaderPopover] = useState<"history" | "settings" | null>(null);
  const [floatingWindow, setFloatingWindow] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [deciding, setDeciding] = useState<{ id: string; approve: boolean } | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const uploadInFlight = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [draftEpoch, setDraftEpoch] = useState(0);
  const draftOwner = `${scope}:${effectiveProjectId ?? 'home'}:${state.sessionId ?? 'new'}:${draftEpoch}`;
  const ownerRef = useRef({ key: draftOwner, mounted: true });
  ownerRef.current.key = draftOwner;
  const serviceRef = useRef(service); serviceRef.current = service;
  const preparingSend = useRef(false);
  const pendingHome = useRef<ReturnType<typeof takeHomeAgentMessage>>(null);
  useEffect(() => {
    ownerRef.current.mounted = true;
    return () => { ownerRef.current.mounted = false; };
  }, []);
  useEffect(() => { setAttachmentBusy(false); setUploading(false); uploadInFlight.current = false; }, [draftOwner]);
  useEffect(() => { setMedia([]); setDraft(''); }, [service, scope, effectiveProjectId]);
  const scrollVersion = `${state.messages.length}:${state.liveText}:${state.approvals.length}:${state.toolEvents.length}:${state.reasoningSummary}`;
  const { scrollRef: scroll, onScroll, showNewItems, jumpToLatest } = useConversationScroll(state.sessionId, scrollVersion);
  const editor = useRef<HTMLTextAreaElement>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const assist = useAgentComposerAssist({ scope: sessionScope, projectId: effectiveProjectId, text: draft, setText: setDraft, textareaRef: editor });
  const appliedSeedTokenRef = useRef(0);
  useEffect(() => {
    if (!presetSeed || presetSeed.token <= 0 || presetSeed.token === appliedSeedTokenRef.current) return;
    appliedSeedTokenRef.current = presetSeed.token;
    setDraft(presetSeed.prompt);
    if (presetSeed.skillId) assist.selectSkill(presetSeed.skillId, true);
    requestAnimationFrame(() => editor.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetSeed]);
  const running = state.status === "running";
  const desktop = isTauri();
  const awaitingApproval = state.approvals.length > 0;
  const cancelable = running || state.status === "awaiting-approval";
  const openSettings = onSettings ?? (() => openSettingsDialog({ category: "providersChat" }));
  const visionBlocked = media.length > 0 && Boolean(model) && !model?.supportsMultimodal;

  // Only a fresh idle instance adopts the latest history; remounts keep a running or waiting turn.
  useEffect(() => {
    const snapshot = service.getSnapshot();
    if (snapshot.sessionId || snapshot.status !== "idle") return;
    const sessions = service.listSessions();
    if (!sessions[0]) return;
    try {
      service.loadSession(sessions[0].id);
    } catch (cause) {
      setError(readableAgentFailure(cause, t));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service]);

  const sendText = async (text: string) => {
    if (!desktop || !model || !text.trim() || running || awaitingApproval || uploadInFlight.current || attachmentBusy || preparingSend.current) return;
    const owner = draftOwner;
    const isCurrent = () => ownerRef.current.mounted && ownerRef.current.key === owner;
    preparingSend.current = true;
    let accepted = false;
    setError("");
    setNotice("");
    setDraft("");
    setMenu(null);
    jumpToLatest();
    try {
      const prepared = await assist.prepare(text);
      if (!isCurrent()) return;
      const turnMedia = mergeTurnMedia(media, prepared.media);
      if (turnMedia.length && !model.supportsMultimodal) {
        setError(t("canvasAgent.switchToVisionModelHint"));
        setDraft(text);
        return;
      }
      const portableMedia = await Promise.all(turnMedia.map(async (item) => ({
        ...item,
        source: await getAssetPortableSource(item.source),
      })));
      if (!isCurrent()) return;
      const explicitSkillIds = assist.explicitSkillIds;
      const sent = service.send({
        message: prepared.message,
        model,
        executionMode: selection.executionMode,
        media: portableMedia,
        ...(explicitSkillIds.length ? { explicitSkillIds } : {}),
      });
      accepted = service.getSnapshot().status === 'running';
      if (accepted) { setMedia([]); assist.markSent(explicitSkillIds); assist.reset(); }
      await sent;
    } catch (cause) {
      if (isCurrent()) { setError(readableAgentFailure(cause, t)); if (!accepted) setDraft(text); }
    } finally { preparingSend.current = false; }
  };

  const continueRun = async () => {
    if (!desktop || !model || running || awaitingApproval || preparingSend.current || !state.sessionId) return;
    setError(''); setNotice(''); jumpToLatest();
    try {
      await service.send({ message: t('ui.agent.continuePrompt'), model, executionMode: selection.executionMode });
    } catch (cause) { setError(readableAgentFailure(cause, t)); }
  };

  // The home composer hands its message over once; a fresh conversation keeps unrelated ideas apart.
  useEffect(() => {
    if (scope !== "home") return;
    const handoff = pendingHome.current ?? takeHomeAgentMessage();
    if (!handoff) return;
    const firstAdoption = pendingHome.current === null;
    pendingHome.current = handoff;
    const status = service.getSnapshot().status;
    setDraft(handoff.text);
    setMedia(handoff.media);
    if (!desktop) return;
    if (status === "running" || status === "awaiting-approval" || !model) {
      setNotice(t(model ? "rework.agent.handoffBusy" : "rework.agent.handoffNeedsModel"));
      return;
    }
    if (firstAdoption) service.newSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service]);

  useEffect(() => {
    const handoff = pendingHome.current;
    if (!handoff || draft !== handoff.text || media !== handoff.media) return;
    pendingHome.current = null;
    if (model && !running && !awaitingApproval && !visionBlocked) void sendText(handoff.text);
    // Wait for the new session's composer, including its attachments, before consuming the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, media]);
  const closeMenu = () => {
    setMenu(null);
    requestAnimationFrame(() => menuTrigger.current?.focus());
  };
  const toggleMenu = (next: "models" | "mode" | "context" | "composer-mode", trigger: HTMLButtonElement) => {
    menuTrigger.current = trigger;
    setMenu((current) => (current === next ? null : next));
  };

  const decide = (approvalId: string, approve: boolean) => {
    if (!desktop || running || deciding) return;
    setError("");
    setDeciding({ id: approvalId, approve });
    void service
      .resolveApproval({ approvalId, approve })
      .catch((cause: unknown) => setError(readableAgentFailure(cause, t)))
      .finally(() => setDeciding(null));
  };

  const attachFiles = async (files: File[]) => {
    if (uploadInFlight.current || preparingSend.current || !ownerRef.current.mounted) return;
    if (service.getSnapshot().status === 'running' || service.getSnapshot().status === 'awaiting-approval') return;
    if (files.length + media.length > MAX_AGENT_MEDIA_ATTACHMENTS) throw new Error(`最多添加 ${MAX_AGENT_MEDIA_ATTACHMENTS} 张图片。`);
    const sessionId = service.getSnapshot().sessionId;
    const owner = draftOwner;
    const isCurrent = () => ownerRef.current.mounted && ownerRef.current.key === owner && service.getSnapshot().sessionId === sessionId;
    uploadInFlight.current = true; setUploading(true);
    try {
      const added: AgentTurnMediaInput[] = [];
      for (const file of files) {
        await validateAgentImageFile(file);
        if (!isCurrent()) return;
        const source = await readFileAsDataUrl(file);
        if (!isCurrent()) return;
        const asset = await saveAsset({ kind: 'image', source, name: file.name, origin: 'uploaded', metadata: { mime: file.type } });
        if (!isCurrent()) return;
        added.push({ assetId: asset.id, title: asset.name, origin: 'upload', source: asset.source, mimeType: file.type });
      }
      if (isCurrent()) setMedia((current) => mergeTurnMedia(current, added));
    } catch (cause) {
      if (isCurrent()) throw cause;
    } finally { if (isCurrent()) { uploadInFlight.current = false; setUploading(false); } }
  };

  const lastMessage = state.messages[state.messages.length - 1];
  const splitLastReply = !running && lastMessage?.role === "assistant" && (state.toolEvents.length > 0 || Boolean(state.reasoningSummary));
  const leadingMessages = splitLastReply ? state.messages.slice(0, -1) : state.messages;
  const trailingMessage = splitLastReply ? lastMessage : undefined;
  const toolStepsBody = state.toolEvents.length ? (
    <div className={running ? "flex flex-col gap-0.5" : "agent-step-body flex flex-col gap-0.5"}>
      {state.toolEvents.map((event, index) => (
        <AgentToolStep
          key={event.callId ?? `${event.toolName}-${index}`}
          title={agentToolTitle(t, event.toolName)}
          toolName={resolveAgentToolTag(event.toolName, event.input)}
          status={event.status}
          raw={buildAgentToolStepRaw(event.input, event.output, event.error)}
          failure={agentToolFailureText(event.status, event.error, event.output)}
          compactFailure={!running || index < state.toolEvents.length - 1}
        />
      ))}
    </div>
  ) : null;

  const contextSources = useMemo(() => {
    const messageAttachmentCount = state.messages.reduce((sum, message) => sum + (message.mediaReferences?.length ?? 0), 0);
    return {
      messageCount: state.messages.length,
      attachmentCount: media.length + messageAttachmentCount,
      referenceCount: collectReferencesFromToolEvents(state.toolEvents).length,
      skillIds: assist.explicitSkillIds,
    };
  }, [assist.explicitSkillIds, media.length, state.messages, state.toolEvents]);

  const { completedTurns, activeTurn } = partitionThreadForWorkbench({
    leadingMessages,
    trailingAssistant: trailingMessage,
  });

  const hint = !desktop ? t('canvasAgent.runtime.builtinRequiresDesktop') : awaitingApproval
    ? t("canvasAgent.resolveApprovalHint")
    : visionBlocked
      ? t("canvasAgent.switchToVisionModelHint")
      : !model && selection.models.length
        ? t("rework.agent.selection.chooseHint")
        : null;

  const scopedComposerModes = getComposerModesForScope(scope);
  const activeStudioMode = scopedComposerModes.find((item) => item.id === composerModeId) ?? null;
  const scopeBadgeLabel = scope === "home" ? "创作助手" : scope === "clip" ? "剪辑助手" : "舞台导演";
  const sessions = service.listSessions();
  const showComposerModeMenu = scopedComposerModes.length > 0;

  const modelMenu = menu === "models" ? (
    <AgentComposerPopover title={t("canvasAgent.modelMenuTitle")} onClose={closeMenu}>
      <AgentModelOptions
        icon={<Sparkles className="h-3.5 w-3.5" />}
        title={t("canvasAgent.textModels")}
        entries={selection.models}
        selectedId={model?.id ?? null}
        onChange={(id) => { selection.selectModel(id); closeMenu(); }}
        emptyLabel={t("canvasAgent.noTextModels")}
      />
      <UiButton variant="secondary" className="mt-2 min-h-10 w-full gap-2 text-xs" onClick={() => { setMenu(null); openSettings(); }}>
        <Settings2 className="h-3.5 w-3.5" />
        {t("canvasAgent.manageModels")}
      </UiButton>
    </AgentComposerPopover>
  ) : menu === "composer-mode" && showComposerModeMenu ? (
    <AgentComposerPopover title="切换创作模式" onClose={closeMenu}>
      <div role="listbox" aria-label={scope === "clip" ? "剪辑创作模式" : "创作模式"} className="space-y-1">
        {scopedComposerModes.map((modeOption) => {
          const selected = composerModeId === modeOption.id;
          return (
            <button
              key={modeOption.id}
              type="button"
              role="option"
              aria-selected={selected}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[var(--hover)] ${
                selected ? "bg-[#00c1cd]/12 text-[#00c1cd]" : "text-text-dark"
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
  ) : menu === "mode" ? (
    <AgentComposerPopover title={t("canvasAgent.executionMode")} onClose={closeMenu}>
      <AgentModeOptions value={selection.executionMode} onChange={(mode) => { selection.selectMode(mode); closeMenu(); }} />
    </AgentComposerPopover>
  ) : menu === "context" ? (
    <AgentComposerPopover title={t('canvasAgent.contextUsage')} onClose={closeMenu}>
      <AgentContextDetails
        usage={contextUsage}
        contextWindow={model?.contextWindow}
        modelId={model?.id}
        draftTokens={estimateAgentTextTokens(draft) + media.length * 1000}
        sources={contextSources}
      />
    </AgentComposerPopover>
  ) : null;

  return (
    <section
      className={`agent-workspace flex h-full min-h-0 flex-col ${
        floatingWindow
          ? "mx-auto my-2 max-w-[540px] rounded-2xl border border-[var(--line-strong)] bg-surface shadow-[var(--shadow-float)]"
          : compact
            ? "bg-surface"
            : "mx-auto w-full"
      }`}
      data-dock-mode={floatingWindow ? "floating" : "docked"}
    >
      <header className="relative flex min-h-14 shrink-0 items-center gap-2.5 border-b border-[var(--line)] px-4">
        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#00c1cd]/14 text-[#00c1cd]">
          <FourPointStarIcon className="h-3.5 w-3.5" />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="truncate text-sm font-semibold text-text-dark">{t(`rework.agent.${sessionScope}`)}</h2>
          <span className="shrink-0 rounded-full border border-[#00c1cd]/35 bg-[#00c1cd]/10 px-2 py-0.5 text-[10px] font-medium leading-none text-[#00c1cd]">
            {scopeBadgeLabel}
          </span>
        </div>

        <div className="relative flex items-center gap-0.5">
          <UiIconButton
            disabled={cancelable || uploading || attachmentBusy}
            title={t("rework.conversation")}
            aria-label={t("rework.conversation")}
            onClick={() => {
              service.newSession();
              setDraftEpoch((value) => value + 1);
              setDraft(""); setMedia([]); assist.reset();
              setError("");
              setNotice("");
              setHeaderPopover(null);
            }}
          >
            <MessageSquarePlus className="h-4 w-4" />
          </UiIconButton>

          <UiIconButton
            active={headerPopover === "history"}
            disabled={cancelable || uploading || attachmentBusy}
            title={t("rework.history")}
            aria-label={t("rework.history")}
            onClick={() => setHeaderPopover((prev) => (prev === "history" ? null : "history"))}
          >
            <Clock3 className="h-4 w-4" />
          </UiIconButton>

          <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-[var(--line-strong)]" />

          <UiIconButton
            active={headerPopover === "settings"}
            title="设置"
            aria-label="设置"
            onClick={() => setHeaderPopover((prev) => (prev === "settings" ? null : "settings"))}
          >
            <Settings2 className="h-4 w-4" />
          </UiIconButton>

          <UiIconButton
            active={floatingWindow}
            title={floatingWindow ? "停靠模式" : "独立窗口切换"}
            aria-label={floatingWindow ? "停靠模式" : "独立窗口切换"}
            onClick={() => setFloatingWindow((prev) => !prev)}
          >
            {floatingWindow ? <PanelRight className="h-4 w-4" /> : <PictureInPicture2 className="h-4 w-4" />}
          </UiIconButton>

          {onClose && (
            <UiIconButton aria-label={t('common.close')} title={t('common.close')} className="ml-0.5 shrink-0" onClick={onClose}>
              <Minus className="h-4 w-4" />
            </UiIconButton>
          )}

          {headerPopover === "history" ? (
            <div role="dialog" aria-label={t("rework.history")} className="ui-menu absolute right-0 top-[calc(100%+6px)] z-50 w-64 p-1.5">
              <div className="border-b border-[var(--line)] px-2 pb-1.5 pt-1 text-xs font-semibold text-text-dark">
                {t("rework.history")}
              </div>
              <div className="ui-scrollbar mt-1 max-h-56 space-y-0.5 overflow-y-auto">
                {sessions.length > 0 ? (
                  sessions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={cancelable || uploading || attachmentBusy}
                      className={`flex w-full flex-col rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-[var(--hover)] ${
                        state.sessionId === item.id ? "bg-[#00c1cd]/10 font-medium text-text-dark" : "text-text-muted"
                      }`}
                      onClick={() => {
                        try {
                          service.loadSession(item.id);
                          setDraftEpoch((value) => value + 1);
                          setDraft(""); setMedia([]); assist.reset();
                          setError("");
                          setHeaderPopover(null);
                        } catch (cause) {
                          setError(readableAgentFailure(cause, t));
                        }
                      }}
                    >
                      <span className="truncate">{item.title}</span>
                    </button>
                  ))
                ) : (
                  <p className="px-2.5 py-4 text-center text-[11px] text-text-muted">{t("rework.noHistory")}</p>
                )}
              </div>
            </div>
          ) : null}

          {headerPopover === "settings" ? (
            <div role="menu" aria-label="助手快捷设置" className="ui-menu absolute right-0 top-[calc(100%+6px)] z-50 w-56 p-1.5">
              <div className="mb-1 border-b border-[var(--line)] px-2 pb-2 pt-1">
                <div className="mb-1 text-[10.5px] font-medium text-text-subtle">执行自主度</div>
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--hover)] p-0.5">
                  {(["manual", "auto", "full"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`rounded-md px-1.5 py-1 text-[11px] font-medium ${
                        selection.executionMode === mode ? "bg-[#00c1cd]/18 text-[#00c1cd]" : "text-text-muted hover:text-text-dark"
                      }`}
                      onClick={() => {
                        selection.selectMode(mode);
                        setHeaderPopover(null);
                      }}
                    >
                      {mode === "manual" ? "手动" : mode === "auto" ? "自动" : "全自动"}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                role="menuitem"
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
                onClick={() => {
                  setHeaderPopover(null);
                  openSkillCenterDialog();
                }}
              >
                <GraduationCap className="h-4 w-4 text-text-muted" />
                技能中心
              </button>
              <button
                type="button"
                role="menuitem"
                className="ui-menu__item min-h-9 w-full gap-2 rounded-md px-2.5 text-xs"
                onClick={() => {
                  setHeaderPopover(null);
                  openSettings();
                }}
              >
                <Settings2 className="h-4 w-4 text-text-muted" />
                模型与渠道设置
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <div ref={scroll} onScroll={onScroll} className="agent-conversation-scroll ui-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-5"><div className="agent-conversation-column">
        {!state.messages.length && !running ? (
          <StudioStarterViewport
            scope={scope}
            showCycledPrompts={scope !== 'stage'}
            subtitle={t(`ui.agent.${scope}Hint`)}
            actionSlot={model || !desktop ? undefined : selection.models.length ? (
              <UiButton variant="secondary" className="min-h-9 gap-2 text-xs" onClick={() => setMenu("models")}>
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                {t("rework.agent.selection.choose")}
              </UiButton>
            ) : (
              <UiButton variant="primary" className="min-h-9 gap-2 text-xs" onClick={openSettings}>
                <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t("canvasAgent.configureModel")}
              </UiButton>
            )}
            extraScopeChips={(scope === 'home' ? ['suggestStory', 'suggestCharacter'] : scope === 'clip' ? ['suggestClip'] : ['suggestStage']).map((key) => ({
              key,
              label: t(`ui.agent.${key}`),
              onClick: () => {
                setDraft(t(`ui.agent.${key}`));
                editor.current?.focus();
              },
            }))}
            onSelectIntent={(sel) => {
              setDraft(sel.prompt);
              if (sel.composerModeId && scopedComposerModes.some((mode) => mode.id === sel.composerModeId)) {
                setComposerModeId(sel.composerModeId);
              }
              requestAnimationFrame(() => editor.current?.focus());
            }}
          />
        ) : null}
        <div className="agent-thread">
          {completedTurns.map((turn, index) => (
            <AgentTurnCard
              key={`turn-${turn.user?.createdAt ?? turn.assistant?.createdAt ?? index}`}
              userText={turn.user?.text}
              userAttachments={turn.user?.mediaReferences}
              assistantText={turn.assistant?.text}
              assistantAttachments={turn.assistant?.mediaReferences}
            />
          ))}
          {(activeTurn || state.reasoningSummary || state.toolEvents.length || state.liveText || running) ? (
            <AgentTurnCard
              userText={activeTurn?.user?.text}
              userAttachments={activeTurn?.user?.mediaReferences}
              assistantText={running && state.liveText ? state.liveText : activeTurn?.assistant?.text}
              assistantAttachments={activeTurn?.assistant?.mediaReferences}
              assistantStreaming={running && Boolean(state.liveText)}
              reasoningSummary={state.reasoningSummary || undefined}
              reasoningLive={running}
              toolEvents={state.toolEvents}
              toolsOpen={toolsOpen}
              toolsRunning={running}
              onToggleTools={state.toolEvents.length ? () => setToolsOpen((value) => !value) : undefined}
              toolSteps={toolStepsBody}
              footer={running && !state.liveText ? <AgentNotice tone="running">{t("canvasAgent.thinking")}</AgentNotice> : undefined}
            />
          ) : null}
          {state.status === "cancelled" ? <AgentNotice tone="cancelled">{t("canvasAgent.cancelled")}</AgentNotice> : null}
          {state.approvals.map((approval) => (
            <AgentApprovalCard
              key={approval.id}
              toolName={approval.toolName}
              questionBinding={{ projectId: state.projectId, runId: state.runId ?? '', callId: approval.id }}
              summary={approval.summary}
              impact={approval.impact}
              args={approval.arguments}
              status={deciding?.id === approval.id ? (deciding.approve ? "approving" : "rejecting") : "pending"}
              expiresAt={approval.expiresAt}
              disabled={!desktop || running || Boolean(deciding)}
              blockedReason={desktop ? null : t('canvasAgent.runtime.builtinRequiresDesktop')}
              preview={approval.toolName === "canvas_open_plan"
                ? <AgentCanvasPlanPreview args={approval.arguments} projectId={state.projectId} runId={state.runId} />
                : approval.toolName === "channel_create" || approval.toolName === "channel_update"
                  ? <AgentChannelProfileSummary args={approval.arguments} />
                  : null}
              onDecide={(approve) => decide(approval.id, approve)}
            />
          ))}
          {notice ? <AgentNotice tone="info">{notice}</AgentNotice> : null}
          {state.queued && state.status === 'running' && <AgentNotice tone="info">{t('canvasAgent.queued')}</AgentNotice>}
          {state.retry ? <AgentNotice tone="info">{t('ui.agent.retrying', { attempt: state.retry.attempt, total: state.retry.maxRetries ?? '—' })}</AgentNotice> : null}
          {error || state.error ? <AgentFailureNotice summary={state.error ? readableAgentFailure(state.failure ?? state.error, t) : error} detail={state.error ?? error} /> : null}
          {(state.status === 'error' || state.status === 'cancelled') && state.sessionId ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
              <UiButton variant="secondary" disabled={!desktop || !model || running} onClick={() => { void continueRun(); }}>{t('ui.agent.continueRemaining')}</UiButton>
              <span>{t('ui.agent.continueHint')}</span>
            </div>
          ) : null}
        </div>
      </div>
      </div>
      <div className="agent-composer-column relative shrink-0 px-4 pb-4 pt-2">
        {showNewItems && <UiButton variant="secondary" className="workbench-jump" icon={<ArrowDown />} onClick={jumpToLatest}>{t('ui.agent.newMessages')}</UiButton>}
        <input
          type="file"
          hidden
          accept="image/*"
          ref={upload}
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []); event.target.value = '';
            if (files.length) void attachFiles(files).catch((cause: unknown) => setError(readableAgentFailure(cause, t)));
          }}
        />
        <AgentComposer
          key={draftOwner}
          value={draft}
          placeholder={t("rework.agent.placeholder")}
          headerChips={activeStudioMode ? (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 pt-1">
              <span className="inline-flex items-center gap-1 rounded-full border border-[#00c1cd] bg-[#00c1cd]/12 py-0.5 pl-2 pr-1 text-[11px] font-medium text-[#00c1cd]">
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
            </div>
          ) : undefined}
          textareaRef={editor}
          assist={assist}
          running={cancelable}
          submitDisabled={!desktop || !model || !draft.trim() || awaitingApproval || visionBlocked || uploading}
          hint={hint}
          attachments={media}
          onAttachFiles={attachFiles}
          onAttachmentBusyChange={setAttachmentBusy}
          onRemoveAttachment={(assetId) => setMedia((current) => current.filter((item) => item.assetId !== assetId))}
          menu={modelMenu}
          tools={<>
            <AgentComposerTool
              label={model && !model.supportsMultimodal ? t("canvasAgent.visionRequired") : t("rework.upload")}
              disabled={uploading}
              onClick={() => { setMenu(null); upload.current?.click(); }}
            >
              <Paperclip />
            </AgentComposerTool>
            {showComposerModeMenu ? (
              <AgentComposerTool
                label="模式"
                expanded={menu === "composer-mode"}
                onClick={(event) => toggleMenu("composer-mode", event.currentTarget)}
              >
                <LayoutGrid />
                <span className="agent-pill__label">{activeStudioMode ? activeStudioMode.label : "模式"}</span>
              </AgentComposerTool>
            ) : null}
            <AgentComposerTool label={t("rework.skills.pickerTitle")} expanded={assist.skillsOpen} onClick={() => { setMenu(null); assist.toggleSkills(); }}>
              <BookOpen />
              <span className="agent-pill__label">技能</span>
            </AgentComposerTool>
            <AgentModelPill
              model={model}
              requestedModel={selection.requestedModel}
              issue={selection.modelIssue}
              source={selection.modelSource}
              open={menu === "models"}
              onClick={(event) => (selection.models.length ? toggleMenu("models", event.currentTarget) : openSettings())}
            />
            <AgentComposerTool label={t("canvasAgent.executionMode")} expanded={menu === "mode"} onClick={(event) => toggleMenu("mode", event.currentTarget)}>
              <Gauge />
              <span className="agent-pill__label">{t(`canvasAgent.executionModes.${selection.executionMode}.short`)}</span>
            </AgentComposerTool>
            <AgentComposerTool label={t('canvasAgent.contextUsage')} expanded={menu === 'context'} onClick={event => toggleMenu('context', event.currentTarget)}>
              {contextUsage ? (
                <AgentContextRing usedTokens={contextUsage.usedTokens} contextWindow={model?.contextWindow} />
              ) : (
                <Gauge />
              )}
              <span className="text-[11px] tabular-nums">{contextUsage ? formatAgentContextPercent(contextUsage.usedTokens, model?.contextWindow) : '—'}</span>
            </AgentComposerTool>
          </>}
          onChange={setDraft}
          onSubmit={() => void sendText(draft)}
          onStop={() => service.stop()}
        />
      </div>
    </section>
  );
}
