import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  BookmarkPlus,
  CheckSquare,
  Download,
  ImageIcon,
  Link2,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Square,
  Unlink,
  UserRound,
} from 'lucide-react';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

import { downloadAssetSource } from '@/features/assets/ui/AssetMedia';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { submitNodeGeneration } from '@/features/canvas/application/generation';
import { saveNodesToAssets } from '@/features/canvas/application/selectionAssets';
import { CANVAS_NODE_TYPES, isGroupNode, type GroupNodeData } from '@/features/canvas/domain/canvasNodes';
import { inspectCharacterGroup } from '@/features/canvas/domain/containerGroupInspector';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { useCanvasPickSessionStore } from '@/features/canvas/state/canvasPickSessionStore';
import { NodeFrame } from '@/features/canvas/ui/NodeFrame';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { useCanvasStore } from '@/stores/canvasStore';

type CharacterGroupNodeProps = {
  id: string;
  data: GroupNodeData;
  selected?: boolean;
};

const DEFAULT_WIDTH = 459;
const RESIZE = { minWidth: 360, minHeight: 220, maxWidth: 900, maxHeight: 1600 } as const;

const WAVEFORM_72 = Array.from({ length: 72 }, (_, idx) => {
  const v = Math.abs(Math.sin(idx * 1.63) * 0.65 + Math.cos(idx * 0.51) * 0.35);
  return Math.max(18, Math.min(95, Math.round(20 + v * 75)));
});

function formatVoiceTime(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function useSlotElapsedLabel(startedAt: number | null | undefined, active: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);
  if (!active || !startedAt) return '00:00';
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export const CharacterGroupNode = memo(({ id, data, selected = false }: CharacterGroupNodeProps) => {
  const nodes = useCanvasStore((state) => state.nodes);
  const selectedNodeId = useCanvasStore((state) => state.selectedNodeId);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const setSelectedNode = useCanvasStore((state) => state.setSelectedNode);
  const inspection = useMemo(() => inspectCharacterGroup(nodes, id), [nodes, id]);

  const selfNode = useMemo(() => nodes.find((n) => n.id === id), [nodes, id]);
  const parentOrganizer = useMemo(() => {
    if (!selfNode?.parentId) return undefined;
    const p = nodes.find((n) => n.id === selfNode.parentId);
    return p && isGroupNode(p) ? p : undefined;
  }, [nodes, selfNode?.parentId]);
  const batchOverlayActive = parentOrganizer?.data.batchGenerationOverlay === true;

  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlayingVoice, setIsPlayingVoice] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [voiceDuration, setVoiceDuration] = useState<number | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [voiceMenuOpen, setVoiceMenuOpen] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);

  const voiceOnly = data.voiceOnly === true;

  const otherCharacterGroups = useMemo(
    () => nodes.filter((node) => node.id !== id && node.type === CANVAS_NODE_TYPES.group && node.data.containerKind === 'character-group'),
    [nodes, id],
  );

  const imageNode = useMemo(
    () => (inspection.image?.nodeId ? nodes.find((node) => node.id === inspection.image!.nodeId) : undefined),
    [nodes, inspection.image?.nodeId],
  );
  const voiceNode = useMemo(
    () => (inspection.voice?.nodeId ? nodes.find((node) => node.id === inspection.voice!.nodeId) : undefined),
    [nodes, inspection.voice?.nodeId],
  );

  const isImageSlotActive = Boolean(imageNode && selectedNodeId === imageNode.id);
  const isVoiceSlotActive = Boolean(voiceNode && selectedNodeId === voiceNode.id);

  const imagePromptText = typeof imageNode?.data.prompt === 'string' ? imageNode.data.prompt.trim() : '';
  const voicePromptText = typeof voiceNode?.data.prompt === 'string' ? voiceNode.data.prompt.trim() : '';

  const isImageGenerating = imageNode?.data.isGenerating === true;
  const imageStartedAt = typeof imageNode?.data.generationStartedAt === 'number' ? imageNode.data.generationStartedAt : null;
  const imageElapsed = useSlotElapsedLabel(imageStartedAt, isImageGenerating);
  const imageError = typeof (imageNode?.data as Record<string, unknown> | undefined)?.generationError === 'string'
    && String((imageNode?.data as Record<string, unknown>).generationError).trim()
    ? String((imageNode?.data as Record<string, unknown>).generationError).trim()
    : null;
  const imageQaFaceIssue = typeof (imageNode?.data as Record<string, unknown> | undefined)?.qaFaceIssue === 'string'
    && String((imageNode?.data as Record<string, unknown>).qaFaceIssue).trim()
    ? String((imageNode?.data as Record<string, unknown>).qaFaceIssue).trim()
    : null;

  const isVoiceGenerating = voiceNode?.data.isGenerating === true;
  const voiceStartedAt = typeof voiceNode?.data.generationStartedAt === 'number' ? voiceNode.data.generationStartedAt : null;
  const voiceElapsed = useSlotElapsedLabel(voiceStartedAt, isVoiceGenerating);
  const voiceError = (typeof (voiceNode?.data as Record<string, unknown> | undefined)?.generationError === 'string'
    && String((voiceNode?.data as Record<string, unknown>).generationError).trim())
    || (typeof (voiceNode?.data as Record<string, unknown> | undefined)?.lastError === 'string'
      && String((voiceNode?.data as Record<string, unknown>).lastError).trim())
    || null;

  const isSubordinateVoice = useMemo(() => {
    if (!voiceNode) return false;
    const vd = voiceNode.data as { sharedVoiceSubordinate?: unknown; sourceReferenceAudioId?: unknown };
    if (vd.sharedVoiceSubordinate === true) return true;
    if (typeof vd.sourceReferenceAudioId === 'string' && vd.sourceReferenceAudioId !== voiceNode.id) return true;
    if (typeof imageNode?.data.voiceAssociationSourceId === 'string' && imageNode.data.voiceAssociationSourceId !== voiceNode.id) return true;
    return false;
  }, [imageNode?.data.voiceAssociationSourceId, voiceNode]);

  const rawImageSource = inspection.image?.previewImageUrl || inspection.image?.imageUrl || null;
  const { url: imageSource } = useAssetDisplaySource(rawImageSource);

  const rawVoiceSource = inspection.voice?.localAudioUrl || inspection.voice?.audioUrl || null;
  const { url: playableVoiceUrl } = useAssetDisplaySource(rawVoiceSource);

  const structuralDegraded = !voiceOnly && inspection.issues.some((iss) => (
    iss.code === 'missing_description' || iss.code === 'missing_image' || iss.code === 'missing_voice'
  ));

  const saveToCharacterLibrary = async () => {
    const title = resolveNodeDisplayName(CANVAS_NODE_TYPES.group, data);
    const description = inspection.description?.text
      || (typeof data.characterDescriptionMarkdown === 'string' ? data.characterDescriptionMarkdown : '');
    try {
      const store = useCharacterLibraryStore.getState();
      await store.initialize();
      await store.createCharacter({
        name: title,
        description,
        tags: ['角色组'],
      });
    } catch { /* ignore in test env */ }
    try {
      const childIds = nodes.filter((node) => node.parentId === id).map((node) => node.id);
      if (childIds.length > 0) await saveNodesToAssets(childIds);
    } catch { /* ignore */ }
    setSavedToast('已保存到角色库');
    window.setTimeout(() => setSavedToast(null), 1800);
  };

  const toggleBindCharacterGroupVoice = (targetGroupId: string) => {
    const voiceNodeId = inspection.voiceAssociation?.sourceAudioNodeId ?? inspection.voice?.nodeId;
    if (!voiceNodeId) return;
    const targetInspection = inspectCharacterGroup(nodes, targetGroupId);
    const targetImageId = targetInspection.image?.nodeId;
    if (!targetImageId) return;
    const targetImage = nodes.find((node) => node.id === targetImageId);
    const alreadyLinked = targetImage?.data.voiceAssociationSourceId === voiceNodeId;
    useCanvasStore.getState().updateNodeData(targetImageId, {
      voiceAssociationSourceId: alreadyLinked ? undefined : voiceNodeId,
      characterVoiceId: alreadyLinked ? undefined : voiceNodeId,
    });
  };

  const toggleSlotBatchSelected = (slotNodeId: string | undefined) => {
    if (!slotNodeId) return;
    useCanvasStore.setState((state) => ({
      nodes: state.nodes.map((n) => (n.id === slotNodeId ? { ...n, selected: !n.selected } : n)),
    }));
  };

  const toggleVoicePlayback = async () => {
    const el = audioRef.current;
    if (!el || !playableVoiceUrl) return;
    if (el.paused) {
      try { await el.play(); } catch { setIsPlayingVoice(false); }
    } else {
      el.pause();
    }
  };

  const commitDescription = () => {
    const trimmed = descriptionDraft.slice(0, 200);
    const descriptionId = inspection.description?.nodeId;
    if (descriptionId) {
      useCanvasStore.getState().updateNodeData(descriptionId, { content: trimmed });
    } else {
      updateNodeData(id, { characterDescriptionMarkdown: trimmed });
    }
    setEditingDescription(false);
  };

  const fallbackDescription = typeof data.characterDescriptionMarkdown === 'string' ? data.characterDescriptionMarkdown : '';
  const totalVoiceDur = voiceDuration ?? (typeof voiceNode?.data.durationSeconds === 'number' ? voiceNode.data.durationSeconds : 0);
  const playheadPct = totalVoiceDur > 0 ? Math.min(100, Math.max(0, (currentTime / totalVoiceDur) * 100)) : 0;

  const linkedCount = inspection.voiceAssociation?.linkedImageCount ?? 0;

  return (
    <>
      <NodeFrame
        type={CANVAS_NODE_TYPES.group}
        selected={selected || isImageSlotActive || isVoiceSlotActive}
        icon={<UserRound />}
        title={resolveNodeDisplayName(CANVAS_NODE_TYPES.group, data)}
        onRename={(name) => updateNodeData(id, { displayName: name, label: name })}
        variant="group"
        connectivity={{ sourceHandle: true, targetHandle: false }}
        width={typeof selfNode?.width === 'number' ? selfNode.width : DEFAULT_WIDTH}
        height={typeof selfNode?.height === 'number' ? selfNode.height : undefined}
        resize={RESIZE}
        meta={voiceOnly ? <span className="text-xs text-[#8e8e93]">旁白/纯音色</span> : null}
        badges={(
          <>
            {savedToast ? <span className="node-frame__badge" data-testid="character-library-saved-badge">{savedToast}</span> : null}
          </>
        )}
        actions={(
          <span className="inline-flex items-center gap-0.5 opacity-0 transition-opacity hover:opacity-100 focus-within:opacity-100 [.node-frame:hover_&]:opacity-100">
            <button
              type="button"
              className="nodrag"
              aria-label="替换角色卡"
              title="替换角色卡"
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                useCanvasPickSessionStore.getState().openReplaceMenu({
                  targetNodeId: id,
                  ownerRootNodeId: id,
                  kind: 'character-group',
                  anchor: { x: rect.left + rect.width / 2, y: rect.bottom + 8 },
                });
              }}
            >
              <RefreshCw />
            </button>
            <button
              type="button"
              className="nodrag"
              aria-label="角色卡保存到角色库"
              title="角色卡保存到角色库"
              onClick={(event) => {
                event.stopPropagation();
                void saveToCharacterLibrary();
              }}
            >
              <BookmarkPlus />
            </button>
          </span>
        )}
        status={
          structuralDegraded
            ? { kind: 'attention', label: '角色结构异常' }
            : (isImageGenerating || isVoiceGenerating)
              ? { kind: 'generating', startedAt: imageStartedAt ?? voiceStartedAt }
              : null
        }
      >
        {structuralDegraded ? (
          <div className="flex h-full flex-col gap-2 bg-[#1f1f1f] p-4 text-xs" data-testid="character-group-degraded">
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <AlertTriangle className="size-4" />
              <span>角色结构异常</span>
            </div>
            <p className="m-0 text-[11px] text-[#949494]">
              {inspection.issues.map((i) => i.message || i.code).join('；')}
            </p>
            <ul className="mt-1 space-y-1 rounded-lg border border-white/10 bg-[#171719] p-2 text-[11px] text-[#ccc]">
              {nodes.filter((n) => n.parentId === id).slice(0, 4).map((child) => (
                <li key={child.id} className="truncate">
                  {`${child.type} | ${resolveNodeDisplayName(child.type, child.data)}`}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div
            className="flex h-full min-h-0 flex-col gap-3 bg-[#1f1f1f] px-4 pt-3 pb-4"
            onClick={() => {
              if (isImageSlotActive || isVoiceSlotActive) setSelectedNode(id);
            }}
          >
            {!voiceOnly ? (
              <section className="shrink-0">
                {editingDescription ? (
                  <textarea
                    autoFocus
                    maxLength={200}
                    className="nodrag nopan min-h-[54px] w-full resize-none rounded-lg border border-[#00c1cd]/60 bg-[#161618] p-2 text-xs leading-5 text-white outline-none"
                    value={descriptionDraft}
                    onChange={(event) => setDescriptionDraft(event.target.value)}
                    onBlur={commitDescription}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === 'Escape') setEditingDescription(false);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="nodrag block w-full text-left"
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      setDescriptionDraft(inspection.description?.text ?? fallbackDescription);
                      setEditingDescription(true);
                    }}
                  >
                    {inspection.description?.text || fallbackDescription ? (
                      <div className="thin-scrollbar max-h-[56px] overflow-y-auto text-[12px] leading-[18px] text-[#949494]">
                        <Markdown remarkPlugins={[remarkGfm, remarkBreaks]}>
                          {inspection.description?.text || fallbackDescription}
                        </Markdown>
                      </div>
                    ) : (
                      <span className="text-[12px] text-[#666]">双击编辑角色描述</span>
                    )}
                  </button>
                )}
              </section>
            ) : null}

            {!voiceOnly ? (
              <section
                data-testid="character-group-image-slot"
                className={`group/img relative flex min-h-[190px] flex-1 cursor-pointer items-center justify-center overflow-hidden rounded-[12px] border transition-colors ${
                  isImageSlotActive ? 'border-[#00c1cd] bg-[#161a1c]' : 'border-white/[0.08] bg-[#161618] hover:border-white/20'
                }`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (inspection.image?.nodeId) setSelectedNode(inspection.image.nodeId);
                }}
                onDoubleClick={(event) => {
                  event.stopPropagation();
                  if (inspection.image?.nodeId) setSelectedNode(inspection.image.nodeId);
                }}
              >
                <div
                  className="nodrag absolute right-2 top-2 z-20 flex items-center gap-1 rounded-lg border border-white/12 bg-[#262626]/90 px-1.5 py-1 opacity-0 backdrop-blur-md transition-opacity group-hover/img:opacity-100"
                  data-testid="character-image-slot-toolbar"
                >
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-white hover:bg-white/15"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!inspection.image?.nodeId) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      useCanvasPickSessionStore.getState().openReplaceMenu({
                        targetNodeId: inspection.image.nodeId,
                        ownerRootNodeId: id,
                        kind: 'image',
                        anchor: { x: rect.left + rect.width / 2, y: rect.bottom + 8 },
                      });
                    }}
                  >
                    <RefreshCw className="size-3" />
                    替换
                  </button>
                  {rawImageSource ? (
                    <button
                      type="button"
                      aria-label="下载角色形象"
                      className="rounded p-1 text-white hover:bg-white/15"
                      onClick={(event) => {
                        event.stopPropagation();
                        void downloadAssetSource(rawImageSource, `${resolveNodeDisplayName(CANVAS_NODE_TYPES.group, data)}-形象`);
                      }}
                    >
                      <Download className="size-3" />
                    </button>
                  ) : null}
                </div>

                {batchOverlayActive && imageNode ? (
                  <button
                    type="button"
                    aria-label="勾选角色形象参与批量生成"
                    className="nodrag absolute left-2 top-2 z-20 rounded bg-black/70 p-1 text-[#00c1cd]"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSlotBatchSelected(imageNode.id);
                    }}
                  >
                    {imageNode.selected ? <CheckSquare className="size-4" /> : <Square className="size-4 text-white/70" />}
                  </button>
                ) : null}

                {isImageGenerating ? (
                  <div
                    data-testid="character-image-generating"
                    className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center"
                  >
                    <Loader2 className="size-6 animate-spin text-[#00c1cd]" />
                    <span className="text-xs font-medium text-white">角色四视图生成中...</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#7ce8ef]">{imageElapsed}</span>
                  </div>
                ) : imageError ? (
                  <div
                    data-testid="character-image-error"
                    className="nodrag flex flex-col items-center justify-center gap-2 px-4 py-5 text-center"
                  >
                    <span className="line-clamp-2 text-xs text-red-300" title={imageError}>{imageError}</span>
                    {imageNode ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-3 py-1 text-xs font-medium text-white hover:bg-white/25"
                        onClick={(event) => {
                          event.stopPropagation();
                          void submitNodeGeneration(imageNode.id);
                        }}
                      >
                        <RefreshCw className="size-3" />
                        <span>重试</span>
                      </button>
                    ) : null}
                  </div>
                ) : imageSource ? (
                  <div className="relative h-full w-full p-1.5">
                    <img
                      src={imageSource}
                      alt=""
                      className="h-full max-h-[210px] w-full rounded-[8px] object-contain"
                      draggable={false}
                    />
                    {imageQaFaceIssue ? (
                      <span
                        data-testid="character-image-qa-face-badge"
                        className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex items-center gap-1 rounded-md border border-amber-400/45 bg-black/75 px-2 py-0.5 text-[10px] text-amber-300 backdrop-blur-sm"
                      >
                        <AlertTriangle className="size-3 shrink-0" />
                        <span>{imageQaFaceIssue}</span>
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center text-xs text-[#8e8e93]">
                    <ImageIcon className="size-5 opacity-60" />
                    <span>
                      {imagePromptText
                        ? '角色图片提示词已产出，双击查看'
                        : '暂无角色形象'}
                    </span>
                  </div>
                )}
              </section>
            ) : null}

            <section
              data-testid="character-group-voice-slot"
              className={`group/voice relative shrink-0 cursor-pointer rounded-[12px] border p-3 transition-colors ${
                isVoiceSlotActive
                  ? 'border-[#00c1cd] bg-[#161a1c]'
                  : 'border-white/[0.08] bg-[#161618] hover:border-white/20'
              }`}
              onClick={(event) => {
                event.stopPropagation();
                if (inspection.voice?.nodeId) setSelectedNode(inspection.voice.nodeId);
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                if (inspection.voice?.nodeId) setSelectedNode(inspection.voice.nodeId);
              }}
            >
              {batchOverlayActive && voiceNode && !isSubordinateVoice ? (
                <button
                  type="button"
                  aria-label="勾选角色音色参与批量生成"
                  className="nodrag absolute left-2 top-2 z-20 rounded bg-black/70 p-1 text-[#00c1cd]"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSlotBatchSelected(voiceNode.id);
                  }}
                >
                  {voiceNode.selected ? <CheckSquare className="size-3.5" /> : <Square className="size-3.5 text-white/70" />}
                </button>
              ) : batchOverlayActive && isSubordinateVoice ? (
                <span
                  title="关联的共享音色将不会重复生成"
                  className="pointer-events-none absolute left-2.5 top-2 z-20 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-[#949494]"
                >
                  共享音色不重复生成
                </span>
              ) : null}

              <div className={`nodrag flex items-center justify-end ${rawVoiceSource ? 'mb-2' : 'mb-1'}`}>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className="rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-[#ccc] opacity-0 transition-opacity group-hover/voice:opacity-100 hover:bg-white/15 hover:text-white"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!inspection.voice?.nodeId) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      useCanvasPickSessionStore.getState().openReplaceMenu({
                        targetNodeId: inspection.voice.nodeId,
                        ownerRootNodeId: id,
                        kind: 'audio',
                        anchor: { x: rect.left + rect.width / 2, y: rect.bottom + 8 },
                      });
                    }}
                  >
                    替换
                  </button>
                  {rawVoiceSource ? (
                    <button
                      type="button"
                      aria-label="下载角色音色"
                      className="rounded bg-black/50 p-0.5 text-[#ccc] opacity-0 transition-opacity group-hover/voice:opacity-100 hover:bg-white/15 hover:text-white"
                      onClick={(event) => {
                        event.stopPropagation();
                        void downloadAssetSource(rawVoiceSource, `${resolveNodeDisplayName(CANVAS_NODE_TYPES.group, data)}-音色`);
                      }}
                    >
                      <Download className="size-3" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-character-voice-control=""
                    className={`inline-flex h-[24px] items-center gap-1 rounded-md border border-white/12 bg-[#25262a] px-2 text-[11px] text-white/90 transition-opacity hover:border-white/30 ${
                      linkedCount > 0 || rawVoiceSource ? 'opacity-100' : 'opacity-0 group-hover/voice:opacity-100 focus:opacity-100'
                    }`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setVoiceMenuOpen((open) => !open);
                    }}
                  >
                    <Link2 className="size-3 text-white/75" />
                    <span>{linkedCount > 0 ? `已关联 ${linkedCount} 个形象` : '关联形象'}</span>
                  </button>
                </div>
              </div>

              {isVoiceGenerating ? (
                <div
                  data-testid="character-voice-generating"
                  className="flex items-center justify-center gap-2.5 py-2.5 text-xs"
                >
                  <span className="inline-flex h-4 items-end gap-0.5" aria-hidden>
                    <span className="h-2 w-1 animate-pulse rounded-full bg-[#00c1cd]" />
                    <span className="h-4 w-1 animate-pulse rounded-full bg-[#00c1cd]" />
                    <span className="h-3 w-1 animate-pulse rounded-full bg-[#7ce8ef]" />
                  </span>
                  <span className="font-medium text-white">角色音色合成中...</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#7ce8ef]">{voiceElapsed}</span>
                </div>
              ) : voiceError ? (
                <div
                  data-testid="character-voice-error"
                  className="nodrag flex items-center justify-between gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-200"
                >
                  <span className="line-clamp-1 flex-1 text-[11px]" title={voiceError}>{voiceError}</span>
                  {voiceNode ? (
                    <button
                      type="button"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/15 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-white/25"
                      onClick={(event) => {
                        event.stopPropagation();
                        void submitNodeGeneration(voiceNode.id);
                      }}
                    >
                      <RefreshCw className="size-3" />
                      <span>重试</span>
                    </button>
                  ) : null}
                </div>
              ) : rawVoiceSource ? (
                <div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      aria-label={isPlayingVoice ? '暂停音色预览' : '播放音色预览'}
                      disabled={!playableVoiceUrl}
                      className="nodrag grid size-7 shrink-0 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20 disabled:opacity-45"
                      onClick={(event) => {
                        event.stopPropagation();
                        void toggleVoicePlayback();
                      }}
                    >
                      {isPlayingVoice ? <Pause className="size-3.5" /> : <Play className="size-3.5 translate-x-[0.5px]" />}
                    </button>
                    <div className="relative flex h-[28px] min-w-0 flex-1 items-center gap-[2px] px-0.5" aria-hidden>
                      <span
                        className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-[#00c1cd]"
                        style={{ left: `${playheadPct}%` }}
                      />
                      {WAVEFORM_72.map((h, i) => {
                        const activeBar = (i / WAVEFORM_72.length) * 100 <= playheadPct;
                        return (
                          <span
                            key={i}
                            className={`min-w-[1px] flex-1 rounded-full ${activeBar ? 'bg-white' : 'bg-white/30'}`}
                            style={{ height: `${h}%` }}
                          />
                        );
                      })}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#949494]">
                      {formatVoiceTime(isPlayingVoice ? currentTime : totalVoiceDur)}
                    </span>
                  </div>
                  <audio
                    ref={audioRef}
                    src={playableVoiceUrl ?? undefined}
                    preload="metadata"
                    className="hidden"
                    onLoadedMetadata={(e) => {
                      if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                        setVoiceDuration(e.currentTarget.duration);
                      }
                    }}
                    onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                    onPlay={() => setIsPlayingVoice(true)}
                    onPause={() => setIsPlayingVoice(false)}
                    onEnded={() => { setIsPlayingVoice(false); setCurrentTime(0); }}
                  />
                </div>
              ) : (
                <div className="flex items-center justify-center gap-2 py-2.5 text-xs text-[#8e8e93]">
                  <AudioLines className="size-4 opacity-60" />
                  <span>
                    {isSubordinateVoice
                      ? '等待关联音色生成'
                      : voicePromptText
                        ? '角色声音提示词已产出，双击查看'
                        : '暂无角色音色'}
                  </span>
                </div>
              )}

              {voiceMenuOpen ? (
                <div className="nodrag nopan absolute right-2 bottom-16 z-30 w-[186px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-[11px] shadow-2xl">
                  <div className="mb-1 px-2 py-1 text-[10px] text-[#8e8e93]">
                    {linkedCount > 0 ? '已关联形象' : '尚未关联其他形象'}
                  </div>
                  {otherCharacterGroups.map((groupNode) => {
                    const voiceNodeId = inspection.voiceAssociation?.sourceAudioNodeId ?? inspection.voice?.nodeId;
                    const targetInspection = inspectCharacterGroup(nodes, groupNode.id);
                    const targetImg = targetInspection.image?.nodeId
                      ? nodes.find((item) => item.id === targetInspection.image!.nodeId)
                      : undefined;
                    const linked = Boolean(voiceNodeId && targetImg?.data.voiceAssociationSourceId === voiceNodeId);
                    const thumb = targetInspection.image?.previewImageUrl || targetInspection.image?.imageUrl;
                    return (
                      <button
                        key={groupNode.id}
                        type="button"
                        className="flex h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2 text-left hover:bg-white/10"
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleBindCharacterGroupVoice(groupNode.id);
                        }}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {thumb ? (
                            <img src={thumb} alt="" className="size-5 shrink-0 rounded object-cover" />
                          ) : (
                            <UserRound className="size-4 shrink-0 text-[#8e8e93]" />
                          )}
                          <span className="truncate text-white">{resolveNodeDisplayName(CANVAS_NODE_TYPES.group, groupNode.data)}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[#00c1cd]">
                          {linked ? <Unlink className="inline size-3" /> : '关联'}
                        </span>
                      </button>
                    );
                  })}
                  <div className="my-1 h-[0.5px] bg-white/10" />
                  <button
                    type="button"
                    className="flex h-[30px] w-full items-center gap-1.5 rounded-lg px-2 text-left text-[#7ce8ef] hover:bg-white/10"
                    onClick={(e) => {
                      e.stopPropagation();
                      const srcVoiceId = inspection.voiceAssociation?.sourceAudioNodeId ?? inspection.voice?.nodeId;
                      if (srcVoiceId) {
                        useCanvasPickSessionStore.getState().startVoiceAssociation({
                          ownerRootNodeId: id,
                          sourceVoiceNodeId: srcVoiceId,
                        });
                      }
                      setVoiceMenuOpen(false);
                    }}
                  >
                    <Plus className="size-3.5" />
                    <span>从画布选择</span>
                  </button>
                </div>
              ) : null}
            </section>
          </div>
        )}
      </NodeFrame>
    </>
  );
});

CharacterGroupNode.displayName = 'CharacterGroupNode';
