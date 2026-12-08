import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, X } from 'lucide-react';
import { canvasNavigationFacade } from '@/features/canvas/application/canvasNavigationFacade';
import { getScopedAgentSession } from '@/features/agents/application/scopedAgentSession';
import {
  exportProjectToTimelineDraft,
  exportTimelineAndDeliverToCanvas,
} from '../application/timelineDraftExporter';
import { getOscClipEditingHost } from '../application/oscClipEditingHost';
import {
  autoImportCanvasMediaToClipProject,
  discoverCanvasMediaCandidates,
  readClipMediaDuration,
  runSeedanceSlotGeneration,
  resumeSeedanceSlotGeneration,
  type CanvasDiscoveredAsset,
} from '../application/seedanceGenerationBridge';
import { useCanvasGenerationPolling } from '@/features/canvas/hooks/useCanvasGenerationPolling';
import { useSettingsStore } from '@/stores/settingsStore';
import { useCanvasStore } from '@/stores/canvasStore';
import {
  AUDIO_TRACK_ID,
  CREATION_TRACK_ID,
  createDefaultDraftSettings,
  DEFAULT_TRACK_ID,
  type ClipCreationIntent,
  type ClipDraftSettings,
  type ClipGroupDescriptor,
  type ClipProject,
  type ClipTransform,
  type TimelineClip,
} from '../domain/clipProject';
import {
  addSubtitleClipAtPlayhead,
  canSplitAtPlayhead,
  closeClipGroupTab,
  computeTimelineDurationSec,
  createNewClipGroup,
  deleteClipGroupById,
  emitDraftEditingSkill,
  emitDraftTimelineCreation,
  emitDraftTimelineQuote,
  emitEditorFocus,
  ensureClipGroupsInitialized,
  ensureStandardNleTracks,
  insertCreationIntent,
  moveTimelineClip,
  removeCreationIntent,
  reorderClipInTrack,
  restoreMaterialToActiveTimeline,
  subscribeClipComposerDraft,
  switchActiveClipGroup,
  syncTimelineBackToActiveGroup,
  toggleTrackControl,
  trimClipEdge,
  updateCreationIntent,
  type ClipAdjustmentPatch,
  type ClipComposerDraftPayload,
  type MiniMaxEditingSceneItem,
} from '../domain/openreelEngineBridge';
import { CanvasClipPreviewWindow } from './CanvasClipPreviewWindow';
import { CanvasClipStudioDock } from './CanvasClipStudioDock';
import { ClipEditorNleView } from './ClipEditorNleView';
import { DEFAULT_TIMELINE_PX_PER_SEC } from './clipTimecode';

export type ClipStudioPresentation = 'canvas' | 'editor';

type Props = {
  variant?: 'page' | 'drawer';
  presentation?: ClipStudioPresentation;
  onClose?: () => void;
};


function summarizeProject(project: ClipProject): string {
  const mediaCount = project.mediaLibrary.items.length;
  const clipCount = project.timeline.tracks.reduce((sum, track) => sum + track.clips.length, 0);
  const duration = computeTimelineDurationSec(project);
  return `素材 ${mediaCount} · ${project.timeline.tracks.length} 轨 · ${clipCount} 片段 · 约 ${duration.toFixed(1)}s · rev ${project.revision}`;
}

function StandaloneClipGenerationPolling() {
  const nodes = useCanvasStore((state) => state.nodes);
  const apiKeys = useSettingsStore((state) => state.apiKeys);
  useCanvasGenerationPolling(nodes, apiKeys);
  return null;
}

export function ClipWorkspacePanel({
  variant = 'page',
  presentation: controlledPresentation,
  onClose,
}: Props) {
  const defaultMode: ClipStudioPresentation =
    controlledPresentation ?? (variant === 'drawer' ? 'canvas' : 'editor');
  const host = getOscClipEditingHost();

  const [mode, setMode] = useState<ClipStudioPresentation>(defaultMode);
  const [rawProject, setRawProject] = useState<ClipProject>(() => host.getProject());
  const [playheadSec, setPlayheadSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [pxPerSec, setPxPerSec] = useState<number>(DEFAULT_TIMELINE_PX_PER_SEC);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [selectedCreationId, setSelectedCreationId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState<boolean>(true);
  const [dockHeightPx, setDockHeightPx] = useState<number>(276);
  const [exportingPercent, setExportingPercent] = useState<number | null>(null);
  const [draftExportBusy, setDraftExportBusy] = useState<boolean>(false);
  const [seedanceGeneratingId, setSeedanceGeneratingId] = useState<string | null>(null);
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<ClipGroupDescriptor | null>(null);
  const [activeComposerDraft, setActiveComposerDraft] = useState<ClipComposerDraftPayload | null>(null);
  const [toast, setToast] = useState<{ tone: 'info' | 'success' | 'error'; message: string } | null>(null);
  const [canvasAssets, setCanvasAssets] = useState<CanvasDiscoveredAsset[]>([]);
  const editSessionIdRef = useRef<string>(globalThis.crypto.randomUUID());

  useEffect(() => {
    if (controlledPresentation) {
      setMode(controlledPresentation);
    }
  }, [controlledPresentation]);

  const showToast = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let revision = 0;
    let ready = false;
    const durations = new Map<string, Promise<number>>();
    const refresh = async () => {
      const current = ++revision;
      const candidates = discoverCanvasMediaCandidates();
      await Promise.all(candidates.filter(item => !item.durationSeconds).map(async item => {
        const pending = durations.get(item.url) ?? readClipMediaDuration(item.url, item.kind);
        durations.set(item.url, pending);
        try {
          item.durationSeconds = await pending;
        } catch {
          durations.delete(item.url);
        }
      }));
      if (current !== revision || !host.isCurrent()) return;
      setCanvasAssets(candidates);
      autoImportCanvasMediaToClipProject(candidates);
      setRawProject(host.getProject());
    };
    const report = (cause: unknown) => showToast(cause instanceof Error ? cause.message : String(cause), 'error');
    const stopHost = host.subscribe(() => {
      if (host.isCurrent()) setRawProject(host.getProject());
    });
    const stopCanvas = useCanvasStore.subscribe((state, prev) => {
      if (ready && host.isCurrent() && state.nodes !== prev.nodes) void refresh().catch(report);
    });
    let mounted = true;
    void host.ensureReady().then(() => {
      if (mounted && host.isCurrent()) {
        ready = true;
        return refresh();
      }
    }).catch(report);
    return () => {
      mounted = false;
      revision++;
      stopHost();
      stopCanvas();
    };
  }, [host, showToast]);

  useEffect(() => {
    return subscribeClipComposerDraft((draftPayload) => {
      setActiveComposerDraft(draftPayload);
    });
  }, []);

  // Project view hydrated with standard NLE tracks & groups for rendering without mutating raw store on read
  useEffect(() => {
    rawProject.timeline.creationIntents?.forEach(resumeSeedanceSlotGeneration);
  }, [rawProject.timeline.creationIntents]);

  const viewProject = useMemo(
    () => ensureClipGroupsInitialized(ensureStandardNleTracks(rawProject)),
    [rawProject],
  );

  const settings = useMemo(
    () => viewProject.settings ?? createDefaultDraftSettings(viewProject.name ?? '未命名主体'),
    [viewProject.settings, viewProject.name],
  );
  const fps = settings.fps || 30;

  const groups = viewProject.clipGroups ?? [];
  const openGroupIds = viewProject.openGroupIds ?? [];
  const activeGroup = useMemo(
    () => groups.find((g) => g.id === viewProject.activeGroupId) ?? groups[0] ?? null,
    [groups, viewProject.activeGroupId],
  );

  const durationSec = useMemo(
    () => Math.max(12, computeTimelineDurationSec(viewProject)),
    [viewProject],
  );

  // Playback RAF loop
  useEffect(() => {
    if (!isPlaying) return undefined;
    let rafId = 0;
    let lastTs = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      setPlayheadSec((prev) => {
        const next = prev + dt;
        if (next >= durationSec) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, durationSec]);

  // Live `EditorFocus` emitter (`window.__OSC_EDITOR_FOCUS__` + `osc:editor-focus-change`)
  useEffect(() => {
    const selectedTrackIds = viewProject.timeline.tracks
      .filter((t) =>
        t.clips.some((c) => selectedClipIds.includes(c.id)) ||
        (selectedCreationId && t.id === CREATION_TRACK_ID),
      )
      .map((t) => t.id);

    emitEditorFocus({
      capabilityId: 'plugin:clip-studio',
      target: {
        sourceResourceId: `${viewProject.id}.clip`,
        nodeId: activeGroup?.id ?? viewProject.id,
        canvasId: 'workspace',
      },
      baseVersionId: `v${rawProject.revision}`,
      draftRevision: rawProject.revision,
      editSessionId: editSessionIdRef.current,
      selection: {
        clipIds: [...selectedClipIds],
        creationIds: selectedCreationId ? [selectedCreationId] : [],
        trackIds: selectedTrackIds.length ? selectedTrackIds : [DEFAULT_TRACK_ID],
        playheadSec: Math.round(playheadSec * 1000) / 1000,
      },
      availability: 'ready',
    });
  }, [
    viewProject.id,
    viewProject.timeline.tracks,
    rawProject.revision,
    activeGroup?.id,
    selectedClipIds,
    selectedCreationId,
    playheadSec,
  ]);

  useEffect(() => {
    return () => {
      // Unload clip workflow focus so the canvas master agent exits clip mode.
      emitEditorFocus(null);
    };
  }, []);

  const commit = useCallback(
    (next: ClipProject, options?: { coalesceKey?: string; recordHistory?: boolean }) => {
      host.commitProject(next, options);
    },
    [host],
  );

  const handleSplitAtPlayhead = useCallback(() => {
    const gate = canSplitAtPlayhead(viewProject, selectedClipIds, playheadSec);
    if (!gate.allowed) {
      showToast(gate.tooltip, 'info');
      return;
    }
    try {
      const updated = getOscClipEditingHost().applyAction({
        type: 'split_clip',
        clipId: gate.clip.id,
        playheadSec,
      });
      const newClips = updated.timeline.tracks.flatMap((t) => t.clips);
      const rightPiece = newClips.find((c) => Math.abs(c.start - playheadSec) < 0.05);
      if (rightPiece) setSelectedClipIds([rightPiece.id]);
      showToast('已在播放头处分割片段', 'success');
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause), 'error');
    }
  }, [viewProject, selectedClipIds, playheadSec, showToast]);

  const handleUndo = useCallback(() => {
    const res = getOscClipEditingHost().undo();
    if (res) showToast('已撤销上一步时间线编辑', 'info');
  }, [showToast]);

  const handleRedo = useCallback(() => {
    const res = getOscClipEditingHost().redo();
    if (res) showToast('已重做时间线编辑', 'info');
  }, [showToast]);

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      try {
        const updated = getOscClipEditingHost().applyAction({
          type: 'duplicate_clip',
          clipId,
        });
        const newest = updated.timeline.tracks.flatMap((t) => t.clips).at(-1);
        if (newest) setSelectedClipIds([newest.id]);
        showToast('已创建片段副本', 'success');
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : String(cause), 'error');
      }
    },
    [showToast],
  );

  const handleDeleteClip = useCallback(
    (clipId: string) => {
      try {
        getOscClipEditingHost().applyAction({ type: 'remove_clip', clipId });
        setSelectedClipIds((prev) => prev.filter((id) => id !== clipId));
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : String(cause), 'error');
      }
    },
    [showToast],
  );

  // Global NLE Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"]'),
      );

      if (event.key === 'Escape') {
        if (pendingDeleteGroup) {
          setPendingDeleteGroup(null);
          return;
        }
        if (variant === 'drawer' && onClose) {
          onClose();
        }
        return;
      }

      if (inEditable) return;

      if (event.code === 'Space') {
        event.preventDefault();
        setIsPlaying((p) => !p);
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
        if (selectedClipIds.length === 1) {
          event.preventDefault();
          handleDuplicateClip(selectedClipIds[0]);
        }
        return;
      }

      if (!event.metaKey && !event.ctrlKey && event.key.toLowerCase() === 's') {
        const gate = canSplitAtPlayhead(viewProject, selectedClipIds, playheadSec);
        if (gate.allowed) {
          event.preventDefault();
          handleSplitAtPlayhead();
        }
        return;
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedCreationId) {
          event.preventDefault();
          commit(removeCreationIntent(viewProject, selectedCreationId));
          setSelectedCreationId(null);
        } else if (selectedClipIds.length === 1) {
          event.preventDefault();
          handleDeleteClip(selectedClipIds[0]);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    pendingDeleteGroup,
    variant,
    onClose,
    handleRedo,
    handleUndo,
    handleDuplicateClip,
    handleSplitAtPlayhead,
    handleDeleteClip,
    selectedClipIds,
    selectedCreationId,
    viewProject,
    playheadSec,
    commit,
  ]);

  const handleSelectClip = useCallback((clipId: string | null, additive?: boolean) => {
    if (!clipId) {
      setSelectedClipIds([]);
      return;
    }
    setSelectedClipIds((prev) => {
      if (!additive) return [clipId];
      return prev.includes(clipId) ? prev.filter((id) => id !== clipId) : [...prev, clipId];
    });
  }, []);

  const handleTrimClipEdge = useCallback(
    (clipId: string, edge: 'left' | 'right', deltaSec: number) => {
      commit(trimClipEdge(viewProject, clipId, edge, deltaSec, fps), {
        coalesceKey: `trim:${clipId}:${edge}`,
      });
    },
    [commit, viewProject, fps],
  );

  const handleMoveOrReorderClip = useCallback(
    (trackId: string, clipId: string, nextStartSec: number, targetOrderIdx?: number) => {
      if (trackId === DEFAULT_TRACK_ID && targetOrderIdx !== undefined) {
        const reordered = reorderClipInTrack(viewProject, trackId, clipId, targetOrderIdx);
        if (reordered !== viewProject) {
          commit(reordered, { coalesceKey: `reorder:${clipId}` });
          return;
        }
      }
      commit(moveTimelineClip(viewProject, clipId, nextStartSec, trackId), {
        coalesceKey: `move:${clipId}`,
      });
    },
    [commit, viewProject],
  );

  const handleExportTimelineDraft = useCallback(async () => {
    setDraftExportBusy(true);
    try {
      const result = await exportProjectToTimelineDraft(viewProject);
      showToast(
        `已导出草稿专业版草稿至 ${result.outputPath}（含 draft_info.json + root_meta_info.json 注册）`,
        'success',
      );
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause), 'error');
    } finally {
      setDraftExportBusy(false);
    }
  }, [viewProject, showToast]);

  const handleExportVideoToCanvas = useCallback(async () => {
    setExportingPercent(5);
    try {
      const delivered = await exportTimelineAndDeliverToCanvas(viewProject, {
        title: `${settings.draftName} - 导出成片.mp4`,
        onProgress: (pct) => setExportingPercent(pct),
      });
      showToast(
        delivered.deliveredNodeId
          ? `导出完成：已交付成片节点「${delivered.title}」到画布`
          : `导出完成：已生成成片「${delivered.title}」`,
        'success',
      );
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause), 'error');
    } finally {
      setExportingPercent(null);
    }
  }, [viewProject, settings.draftName, showToast]);

  const resolveActiveMaterialLabel = useCallback((): string => {
    if (selectedClipIds.length > 0) {
      for (const track of viewProject.timeline.tracks) {
        const hit = track.clips.find((c) => c.id === selectedClipIds[0]);
        if (hit) {
          const media = viewProject.mediaLibrary.items.find((m) => m.id === hit.mediaId);
          return media?.title ?? hit.id;
        }
      }
    }
    return activeGroup?.name ?? settings.draftName;
  }, [selectedClipIds, viewProject, activeGroup?.name, settings.draftName]);

  const handleSelectEditingScene = useCallback(
    (scene: MiniMaxEditingSceneItem) => {
      const draft = emitDraftEditingSkill({
        scene,
        groupId: activeGroup?.id,
        groupName: activeGroup?.name ?? settings.draftName,
        materialLabel: resolveActiveMaterialLabel(),
        playheadSec,
      });
      setActiveComposerDraft(draft);
      showToast(
        `已向 Agent 注入 [剪辑台 | / ${scene.label}] + [${draft.materialLabel}] 胶囊，按 Tab 键入提示词`,
        'info',
      );
    },
    [activeGroup?.id, activeGroup?.name, settings.draftName, resolveActiveMaterialLabel, playheadSec, showToast],
  );

  const handleAcceptComposerGhostTab = useCallback(() => {
    if (!activeComposerDraft) return;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('osc:commit-clip-composer-draft', {
          detail: activeComposerDraft,
        }),
      );
    }
    try {
      const session = getScopedAgentSession({ scope: 'clip', projectId: 'clip' });
      void session;
    } catch {
      // Optional scoped session warmup
    }
    showToast(`已键入提示词：${activeComposerDraft.tabAcceptText}`, 'success');
  }, [activeComposerDraft, showToast]);

  const handleQuoteClipToChat = useCallback(
    (clip: TimelineClip) => {
      const media = viewProject.mediaLibrary.items.find((m) => m.id === clip.mediaId);
      const draft = emitDraftTimelineQuote({
        clipId: clip.id,
        clipTitle: media?.title ?? clip.id,
        startSec: clip.start,
        endSec: clip.start + clip.duration,
        groupId: activeGroup?.id,
        groupName: activeGroup?.name ?? settings.draftName,
        playheadSec,
      });
      setActiveComposerDraft(draft);
      showToast(`已引用片段「${media?.title ?? clip.id}」到 Agent 对话`, 'info');
    },
    [viewProject.mediaLibrary.items, activeGroup?.id, activeGroup?.name, settings.draftName, playheadSec, showToast],
  );

  const handleInsertCreationAtTime = useCallback(
    (kind: ClipCreationIntent['kind'], startSec: number, trackId?: string) => {
      const { project: nextProject, intent } = insertCreationIntent(viewProject, {
        kind,
        startSec,
        trackId: trackId ?? CREATION_TRACK_ID,
        durationSec: 4,
      });
      commit(nextProject);
      setSelectedClipIds([]);
      setSelectedCreationId(intent.id);
      setPlayheadSec(intent.start);
      const draft = emitDraftTimelineCreation({
        intent,
        groupId: activeGroup?.id,
        groupName: activeGroup?.name ?? settings.draftName,
      });
      setActiveComposerDraft(draft);
      return intent;
    },
    [viewProject, commit, activeGroup?.id, activeGroup?.name, settings.draftName],
  );

  const handleRunSeedanceGenerate = useCallback(
    async (input: {
      creationId: string;
      prompt: string;
      genMediaType: 'video' | 'image';
      genMode: 'free' | 'local-edit';
      referenceMode: 'omni' | 'first-last' | 'motion';
      modelId: string;
      referenceAssetIds: string[];
    }) => {
      setSeedanceGeneratingId(input.creationId);
      try {
        const res = await runSeedanceSlotGeneration(input);
        setSelectedCreationId(null);
        if (res.clipId) setSelectedClipIds([res.clipId]);
        showToast('AI 片段生成完成，已自动回填至时间线槽位', 'success');
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : String(cause), 'error');
      } finally {
        setSeedanceGeneratingId(null);
      }
    },
    [showToast],
  );

  const handleRegenerateClip = useCallback(
    (clip: TimelineClip) => {
      const media = viewProject.mediaLibrary.items.find((m) => m.id === clip.mediaId);
      const { project: withIntent, intent } = insertCreationIntent(viewProject, {
        kind: media?.kind === 'image' ? 'image' : 'video',
        startSec: clip.start,
        durationSec: clip.duration,
        label: `重生成 · ${media?.title ?? '片段'}`,
        modelId: media?.modelId,
        prompt: media?.prompt ?? `重新生成镜头：${media?.title ?? clip.id}`,
      });
      commit(withIntent);
      setSelectedClipIds([]);
      setSelectedCreationId(intent.id);
      void handleRunSeedanceGenerate({
        creationId: intent.id,
        prompt: intent.prompt ?? '',
        genMediaType: intent.genMediaType ?? 'video',
        genMode: 'free',
        referenceMode: 'omni',
        modelId: intent.modelId ?? '',
        referenceAssetIds: [],
      });
    },
    [viewProject, commit, handleRunSeedanceGenerate],
  );

  const handleLocateGroupOnCanvas = useCallback(
    async (group: ClipGroupDescriptor) => {
      const nodeIds = new Set<string>();
      if (group.binding?.kind === 'subject') nodeIds.add(group.binding.nodeId);
      if (group.binding?.kind === 'type-group') nodeIds.add(group.binding.parentId);
      for (const m of group.memberMaterials) {
        if (m.nodeId) nodeIds.add(m.nodeId);
      }
      for (const item of viewProject.mediaLibrary.items) {
        if (item.sourceNodeId) nodeIds.add(item.sourceNodeId);
      }
      const targetIds = Array.from(nodeIds);
      if (!targetIds.length) {
        showToast('当前剪辑组暂无关联的画布源节点', 'info');
        return;
      }
      const focused = await canvasNavigationFacade.focusNodeIds(targetIds, {
        select: true,
        padding: 0.3,
      });
      showToast(
        focused ? `已在画布定位 ${targetIds.length} 个关联节点` : '已在画布选中关联节点',
        'info',
      );
    },
    [viewProject.mediaLibrary.items, showToast],
  );

  const handleUpdateDraftSettings = useCallback(
    (patch: Partial<ClipDraftSettings>) => {
      const nextSettings: ClipDraftSettings = {
        ...settings,
        ...patch,
      };
      commit(
        syncTimelineBackToActiveGroup({
          ...viewProject,
          name: nextSettings.draftName,
          settings: nextSettings,
          revision: viewProject.revision + 1,
        }),
        { coalesceKey: 'draft-settings' },
      );
    },
    [settings, commit, viewProject],
  );

  const handleReframe = () => {
    void getOscClipEditingHost().reframeProjectToVertical9x16({ clipId: selectedClipIds[0], playheadSec })
      .catch(error => showToast(error instanceof Error ? error.message : String(error), 'error'));
  };

  const handleUpdateStageTransform = useCallback(
    (target: { kind: 'clip' | 'creation'; id: string }, next: Partial<ClipTransform>) => {
      if (target.kind === 'clip') {
        getOscClipEditingHost().applyAction({
          type: 'update_clip',
          clipId: target.id,
          patch: { transform: next },
        });
      } else {
        const slot = (viewProject.timeline.creationIntents ?? []).find((c) => c.id === target.id);
        if (!slot) return;
        commit(
          updateCreationIntent(viewProject, target.id, {
            transform: { ...(slot.transform ?? { x: 0, y: 0, scale: 1, rotation: 0 }), ...next },
          }),
          { coalesceKey: `tf:${target.id}` },
        );
      }
    },
    [viewProject, commit],
  );

  const canUndo = host.canUndo();
  const canRedo = host.canRedo();
  const projectSummaryText = useMemo(() => summarizeProject(rawProject), [rawProject]);

  return (
    <>
      {variant === 'page' ? <StandaloneClipGenerationPolling /> : null}
      {mode === 'canvas' ? (
        <div
          className={
            variant === 'page'
              ? 'relative h-full w-full overflow-hidden bg-bg font-sans'
              : 'pointer-events-none absolute inset-0 z-[10110] overflow-hidden font-sans'
          }
          aria-label="剪辑工作区"
        >
          {/* Hidden/Compact Project Summary Hook for Automated Diagnostics */}
          <span className="sr-only" data-testid="clip-project-summary">
            {projectSummaryText}
          </span>

          <div className="pointer-events-auto contents">
            {previewOpen ? (
              <CanvasClipPreviewWindow
                project={viewProject}
                groupName={activeGroup?.name ?? settings.draftName}
                playheadSec={playheadSec}
                durationSec={durationSec}
                isPlaying={isPlaying}
                aspectRatio={settings.aspectRatio}
                fps={fps}
                dockHeightPx={dockHeightPx}
                selectedClipIds={selectedClipIds}
                selectedCreationId={selectedCreationId}
                onTogglePlay={() => setIsPlaying((p) => !p)}
                onChangeAspectRatio={(ratio) => handleUpdateDraftSettings({ aspectRatio: ratio })}
                onReframe={handleReframe}
                onExpandToEditor={() => setMode('editor')}
                onClosePreview={() => setPreviewOpen(false)}
                onSelectCreation={(id) => {
                  setSelectedClipIds([]);
                  setSelectedCreationId(id);
                }}
                onRegenerateCreation={(id) => {
                  const slot = (viewProject.timeline.creationIntents ?? []).find((c) => c.id === id);
                  if (!slot) return;
                  void handleRunSeedanceGenerate({
                    creationId: slot.id,
                    prompt: slot.prompt ?? '',
                    genMediaType: slot.genMediaType ?? 'video',
                    genMode: slot.genMode ?? 'free',
                    referenceMode: slot.referenceMode ?? 'omni',
                    modelId: slot.modelId ?? '',
                    referenceAssetIds: slot.referenceAssetIds ?? [],
                  });
                }}
                onUpdateTransform={handleUpdateStageTransform}
              />
            ) : null}

            <CanvasClipStudioDock
              project={viewProject}
              groups={groups}
              openGroupIds={openGroupIds}
              activeGroup={activeGroup}
              playheadSec={playheadSec}
              pxPerSec={pxPerSec}
              fps={fps}
              selectedClipIds={selectedClipIds}
              selectedCreationId={selectedCreationId}
              canUndo={canUndo}
              canRedo={canRedo}
              previewOpen={previewOpen}
              exportingPercent={exportingPercent}
              draftExportBusy={draftExportBusy}
              activeComposerDraft={activeComposerDraft}
              dockHeightPx={dockHeightPx}
              onDockHeightChange={setDockHeightPx}
              onChangePxPerSec={setPxPerSec}
              onSelectGroupTab={(id) => commit(switchActiveClipGroup(viewProject, id))}
              onCloseGroupTab={(id) => commit(closeClipGroupTab(viewProject, id))}
              onCreateGroup={(role) => {
                const { project: next, group } = createNewClipGroup(viewProject, role);
                commit(next);
                showToast(`已创建「${group.name}」`, 'success');
              }}
              onRequestDeleteGroup={(group) => setPendingDeleteGroup(group)}
              onLocateGroupOnCanvas={(group) => void handleLocateGroupOnCanvas(group)}
              onRestoreMaterial={(groupId, materialId) => {
                commit(restoreMaterialToActiveTimeline(viewProject, groupId, materialId));
                showToast('已将该素材恢复到时间线与画布组', 'success');
              }}
              onSplitAtPlayhead={handleSplitAtPlayhead}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onExportTimelineDraft={() => void handleExportTimelineDraft()}
              onExportVideoToCanvas={() => void handleExportVideoToCanvas()}
              onSelectEditingScene={handleSelectEditingScene}
              onAcceptComposerGhostTab={handleAcceptComposerGhostTab}
              onDismissComposerDraft={() => setActiveComposerDraft(null)}
              onTogglePreview={() => setPreviewOpen((p) => !p)}
              onSwitchToFullEditor={() => setMode('editor')}
              onCloseDock={onClose}
              onSeekPlayhead={setPlayheadSec}
              onSelectClip={handleSelectClip}
              onSelectCreation={setSelectedCreationId}
              onTrimClipEdge={handleTrimClipEdge}
              onMoveOrReorderClip={handleMoveOrReorderClip}
              onToggleTrackState={(trackId, field) =>
                commit(toggleTrackControl(viewProject, trackId, field))
              }
              onQuoteClipToChat={handleQuoteClipToChat}
              onRegenerateClip={handleRegenerateClip}
              onUpdateClipAdjustment={(clipId, patch: ClipAdjustmentPatch) =>
                getOscClipEditingHost().applyAction({ type: 'update_clip', clipId, patch })
              }
              onDuplicateClip={handleDuplicateClip}
              onCloseGapBeforeClip={(clipId) =>
                getOscClipEditingHost().applyAction({ type: 'close_gap', clipId })
              }
              onSeparateClipAudio={(clipId) => {
                getOscClipEditingHost().applyAction({ type: 'separate_audio', clipId });
                showToast('已分离音频至独立音轨', 'success');
              }}
              onDeleteClip={handleDeleteClip}
              onInsertCreationAtTime={(kind, startSec, trackId) => {
                handleInsertCreationAtTime(kind, startSec, trackId);
              }}
              onQuoteCreationToChat={(intent) => {
                const draft = emitDraftTimelineCreation({
                  intent,
                  groupId: activeGroup?.id,
                  groupName: activeGroup?.name ?? settings.draftName,
                });
                setActiveComposerDraft(draft);
                showToast(`已将「${intent.label}」槽位引用到 Agent 对话`, 'info');
              }}
              onTriggerCreationGenerate={(creationId) => {
                const slot = (viewProject.timeline.creationIntents ?? []).find(
                  (c) => c.id === creationId,
                );
                if (!slot) return;
                void handleRunSeedanceGenerate({
                  creationId: slot.id,
                  prompt: slot.prompt ?? '',
                  genMediaType: slot.genMediaType ?? 'video',
                  genMode: slot.genMode ?? 'free',
                  referenceMode: slot.referenceMode ?? 'omni',
                  modelId: slot.modelId ?? '',
                  referenceAssetIds: slot.referenceAssetIds ?? [],
                });
              }}
              onDeleteCreation={(creationId) => {
                commit(removeCreationIntent(viewProject, creationId));
                if (selectedCreationId === creationId) setSelectedCreationId(null);
              }}
            />
          </div>
        </div>
      ) : (
        <div
          className={
            variant === 'drawer'
              ? 'absolute inset-0 z-[10140] flex flex-col overflow-hidden bg-bg font-sans'
              : 'flex h-full w-full min-h-0 flex-col overflow-hidden bg-bg font-sans'
          }
        >
          <ClipEditorNleView
            project={viewProject}
            projectSummaryText={projectSummaryText}
            groups={groups}
            activeGroup={activeGroup}
            canvasAssets={canvasAssets}
            playheadSec={playheadSec}
            durationSec={durationSec}
            isPlaying={isPlaying}
            pxPerSec={pxPerSec}
            fps={fps}
            selectedClipIds={selectedClipIds}
            selectedCreationId={selectedCreationId}
            canUndo={canUndo}
            canRedo={canRedo}
            exportingPercent={exportingPercent}
            draftExportBusy={draftExportBusy}
            seedanceGeneratingId={seedanceGeneratingId}
            activeComposerDraft={activeComposerDraft}
            canSwitchToCanvasDock
            onSwitchToCanvasDock={() => setMode('canvas')}
            onClose={onClose}
            onSelectGroupTab={(id) => commit(switchActiveClipGroup(viewProject, id))}
            onCreateGroup={(role) => {
              const { project: next, group } = createNewClipGroup(viewProject, role);
              commit(next);
              showToast(`已创建「${group.name}」`, 'success');
            }}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onSeekPlayhead={setPlayheadSec}
            onChangePxPerSec={setPxPerSec}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onExportTimelineDraft={() => void handleExportTimelineDraft()}
            onExportVideoToCanvas={() => void handleExportVideoToCanvas()}
            onSelectEditingScene={handleSelectEditingScene}
            onAcceptComposerGhostTab={handleAcceptComposerGhostTab}
            onDismissComposerDraft={() => setActiveComposerDraft(null)}
            onAddMediaOnly={({ url, title, durationSeconds, kind, thumbnailUrl }) => {
              host.applyAction({
                type: 'add_media',
                url,
                title,
                kind,
                durationSeconds,
                thumbnailUrl,
              });
              showToast(`已导入素材「${title}」`, 'success');
            }}
            onPlaceExistingMedia={(mediaId, duration) => {
              const kind = viewProject.mediaLibrary.items.find(item => item.id === mediaId)?.kind;
              const trackId = kind === 'audio' ? AUDIO_TRACK_ID : DEFAULT_TRACK_ID;
              const updated = host.applyAction({
                type: 'add_clip',
                mediaId,
                duration,
                trackId,
              });
              const placed = updated.timeline.tracks.find(track => track.id === trackId)?.clips.at(-1);
              if (placed) setSelectedClipIds([placed.id]);
            }}
            onAddMediaAndPlace={(input) => {
              const afterImport = host.applyAction(input.nodeId
                ? { ...input, type: 'import_from_canvas', nodeId: input.nodeId }
                : { ...input, type: 'add_media' });
              const mediaId = afterImport.mediaLibrary.items.at(-1)?.id;
              if (mediaId) {
                const trackId = input.kind === 'audio' ? AUDIO_TRACK_ID : DEFAULT_TRACK_ID;
                const placedProj = host.applyAction({
                  type: 'add_clip',
                  mediaId,
                  duration: input.durationSeconds,
                  trackId,
                });
                const placed = placedProj.timeline.tracks.find(track => track.id === trackId)?.clips.at(-1);
                if (placed) setSelectedClipIds([placed.id]);
              }
            }}
            onAddSubtitleAtPlayhead={(text) => {
              const { project: next, clipId } = addSubtitleClipAtPlayhead(
                viewProject,
                text,
                playheadSec,
              );
              commit(next);
              setSelectedClipIds([clipId]);
            }}
            onCreateNewAiSlotAtPlayhead={() => handleInsertCreationAtTime('video', playheadSec)}
            onUpdateDraftSettings={handleUpdateDraftSettings}
            onReframe={handleReframe}
            onSelectClip={handleSelectClip}
            onSelectCreation={setSelectedCreationId}
            onTrimClipEdge={handleTrimClipEdge}
            onMoveOrReorderClip={handleMoveOrReorderClip}
            onToggleTrackState={(trackId, field) =>
              commit(toggleTrackControl(viewProject, trackId, field))
            }
            onQuoteClipToChat={handleQuoteClipToChat}
            onRegenerateClip={handleRegenerateClip}
            onUpdateClipAdjustment={(clipId, patch) =>
              getOscClipEditingHost().applyAction({ type: 'update_clip', clipId, patch })
            }
            onUpdateCreationSlot={(creationId, patch) =>
              commit(updateCreationIntent(viewProject, creationId, patch), {
                coalesceKey: `creation:${creationId}`,
              })
            }
            onRunSeedanceGenerate={(input) => void handleRunSeedanceGenerate(input)}
            onCutSilences={(clipId) => {
              getOscClipEditingHost().applyAction({ type: 'cut_silences', clipId });
              showToast('已完成智能切静音并自动闭合空隙', 'success');
            }}
            onDuplicateClip={handleDuplicateClip}
            onCloseGapBeforeClip={(clipId) =>
              getOscClipEditingHost().applyAction({ type: 'close_gap', clipId })
            }
            onSeparateClipAudio={(clipId) => {
              getOscClipEditingHost().applyAction({ type: 'separate_audio', clipId });
              showToast('已分离音频至独立音轨', 'success');
            }}
            onDeleteClip={handleDeleteClip}
            onInsertCreationAtTime={(kind, startSec, trackId) => {
              handleInsertCreationAtTime(kind, startSec, trackId);
            }}
            onQuoteCreationToChat={(intent) => {
              const draft = emitDraftTimelineCreation({
                intent,
                groupId: activeGroup?.id,
                groupName: activeGroup?.name ?? settings.draftName,
              });
              setActiveComposerDraft(draft);
              showToast(`已将「${intent.label}」槽位引用到 Agent 对话`, 'info');
            }}
            onDeleteCreation={(creationId) => {
              commit(removeCreationIntent(viewProject, creationId));
              if (selectedCreationId === creationId) setSelectedCreationId(null);
            }}
            onUpdateStageTransform={handleUpdateStageTransform}
          />
        </div>
      )}

      {/* Delete Clip Group Confirmation Modal (`确定删除“{name}”剪辑组吗？ 删除剪辑组不会删除画布素材。`) */}
      {pendingDeleteGroup ? (
        <div
          data-canvas-overlay=""
          role="alertdialog"
          aria-modal="true"
          aria-label="删除剪辑组确认"
          className="fixed inset-0 z-[10300] flex items-center justify-center bg-[var(--scrim)] p-4 backdrop-blur-sm font-sans"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[var(--line-strong)] bg-elevated p-5 text-text-dark shadow-[var(--shadow-float)]">
            <h3 className="text-sm font-semibold">删除剪辑组</h3>
            <p className="mt-2 text-xs leading-5 text-text-muted">
              {`确定删除“${pendingDeleteGroup.name}”剪辑组吗？ 删除剪辑组不会删除画布素材。`}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteGroup(null)}
                className="rounded-lg border border-[var(--line-strong)] px-3 py-1.5 text-xs text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingDeleteGroup;
                  setPendingDeleteGroup(null);
                  commit(deleteClipGroupById(viewProject, target.id));
                  showToast(`已删除「${target.name}」剪辑组`, 'info');
                }}
                className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Status Toast Portal */}
      {toast && typeof document !== 'undefined'
        ? createPortal(
            <div
              data-canvas-overlay=""
              role="status"
              data-testid="clip-studio-toast"
              className="fixed left-1/2 top-14 z-[10500] flex max-w-lg -translate-x-1/2 items-center gap-2 rounded-xl border border-[var(--line-strong)] bg-elevated/95 px-3.5 py-2 font-sans text-xs text-text-dark shadow-[var(--shadow-float)] backdrop-blur-xl"
            >
              {toast.tone === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-cap-chat" />
              )}
              <span className="break-all">{toast.message}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="ml-1 rounded p-0.5 text-text-muted hover:text-text-dark"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
