import { useEffect, useMemo, useRef, useState } from 'react';
import { Position } from '@xyflow/react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Atom,
  Image as ImageIcon,
  MonitorPlay,
  ChartNoAxesCombined,
  Type,
  Gem,
  Loader2,
  Maximize2,
  Music2,
  Palette,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
  X,
} from 'lucide-react';

import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { useChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { encodeMotionGraphicVideo, motionGraphicDocument, MOTION_GRAPHIC_DURATIONS, MOTION_GRAPHIC_RATIOS } from '@/features/canvas/application/motionGraphicVideo';
import { captureGenerationContext } from '@/features/canvas/application/generation/canvasMutations';
import { sanitizeGenerationDiagnosticText } from '@/features/canvas/application/generationErrorReport';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { runNodeMotionGraphicSkill, takeNodeSkillIds } from '@/features/canvas/application/nodeSkillRunner';
import { NodeExecutionSkillPicker } from '@/features/canvas/composer/NodeExecutionSkillPicker';
import {
  CANVAS_NODE_TYPES,
  isAiAudioNode,
  isAudioNode,
  isImageEditNode,
  isTextAnnotationNode,
  isUploadNode,
  type AiVideoNodeData,
  type CanvasNode,
  type CanvasNodeData,
} from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { SafeNodeToolbar } from '@/features/canvas/ui/SafeNodeToolbar';
import { UiModal } from '@/components/ui';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { MOTION_GRAPHIC_STYLES as MOTION_STYLES } from '@/features/library/materials/builtInMaterials';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { matchesMaterialScope, type MaterialEntry } from '@/features/library/materials/materials';

export { MOTION_STYLES };

const LEGACY_STYLE_ALIASES: Record<string, string> = {
  '逐帧手绘': 'cel-boil',
  '3D 渲染': '3d-render',
  '贴纸风科普': 'paperclip',
  '赛博朋克 HUD': 'hud',
  '复古 Synthwave': 'synthwave',
};

export const MOTION_QUICK_ENTRIES = [
  { id: 'style-library', label: '参考动效风格库', prompt: '', icon: Palette },
  { id: 'vibe-knowledge', label: '有声Vibe知识大赏', prompt: '', icon: Atom },
  { id: 'chart-animation', label: '生成图表动效', prompt: '', icon: ChartNoAxesCombined },
] as const;

const presetOrder = [
  'cel-boil', 'isometric', 'flat-vector', 'line-art', '3d-render', 'morph',
  'paperclip', 'hud', 'collage', 'aurora-glass', 'bauhaus', 'synthwave', 'pixel', 'liquid', 'hanazi',
];

function motionPresets(materials: MaterialEntry[]) {
  const entries = materials.filter(entry => entry.enabled && entry.kind === 'style' && matchesMaterialScope(entry, 'motion'));
  const defaults = entries.filter(entry => entry.builtIn && entry.legacyKey && presetOrder.includes(entry.legacyKey));
  const catalogOrder = defaults.map(entry => MOTION_STYLES.findIndex(style => style.id === entry.legacyKey));
  if (catalogOrder.some((rank, i) => i > 0 && rank < catalogOrder[i - 1])) return entries;
  const sorted = [...defaults].sort((a, b) => presetOrder.indexOf(a.legacyKey!) - presetOrder.indexOf(b.legacyKey!));
  let index = 0;
  return entries.map(entry => defaults.includes(entry) ? sorted[index++] : entry);
}

function motionReferenceIcon(node: CanvasNode) {
  if (isAudioNode(node) || isAiAudioNode(node)) return <Music2 />;
  if (isUploadNode(node) || isImageEditNode(node)) return <ImageIcon />;
  return <Type />;
}

function cleanMotionPrompt(prompt: string) {
  return prompt.replace(/\{\{visual_style:[^}]+\}\}\s*/g, '');
}

export function MotionGraphicNodeView({
  id,
  data,
  selected,
}: {
  id: string;
  data: AiVideoNodeData;
  selected: boolean;
}) {
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const updateNodeData = useCanvasStore((s) => s.updateNodeData);
  const chatModelCatalog = useChatModelCatalog();
  const materials = useMaterialLibraryStore(state => state.entries);
  useEffect(() => { void useMaterialLibraryStore.getState().initialize().catch(console.error); }, []);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [playing, setPlaying] = useState(true);
  const [progress, setProgress] = useState(0);
  const [styleOpen, setStyleOpen] = useState(false);
  const [materialPickerOpen, setMaterialPickerOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const aspectRatio = typeof data.motionAspectRatio === 'string' ? data.motionAspectRatio : '16:9';
  const smartDuration = typeof data.motionDurationSec !== 'number';
  const durationSec = typeof data.motionDurationSec === 'number' ? data.motionDurationSec : 5;
  const [promptText, setPromptText] = useState(() => cleanMotionPrompt(data.prompt ?? ''));
  const trimmedPrompt = promptText.trim();
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const [composeFormat, setComposeFormat] = useState<'mp4' | 'webm-alpha'>('mp4');
  const [composeRes, setComposeRes] = useState<'720p' | '1080p' | '2K'>('1080p');
  const [composing, setComposing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [motionError, setMotionError] = useState<string | null>(null);
  const [expandPreviewOpen, setExpandPreviewOpen] = useState(false);

  const usableModels = useMemo(() => chatModelCatalog.filter((m) => m.usable), [chatModelCatalog]);
  const storedModelId = typeof data.motionModelId === 'string' ? data.motionModelId : '';
  const selectedModelEntry = useMemo(() => storedModelId
    ? usableModels.find(m => m.id === storedModelId)
    : usableModels[0], [storedModelId, usableModels]);
  const selectedModelId = selectedModelEntry?.id ?? '';

  const generatedHtml = typeof data.motionGeneratedHtml === 'string' ? data.motionGeneratedHtml : '';
  const previewDocument = useMemo(() => motionGraphicDocument(generatedHtml), [generatedHtml]);

  useEffect(() => {
    setPromptText(cleanMotionPrompt(data.prompt ?? ''));
  }, [data.prompt]);

  const isGenerated = data.motionGraphicGenerated === true && Boolean(generatedHtml);
  const isComposeMode = data.motionComposeBarOpen === true;
  const isLocalEditMode = data.motionLocalEditOpen === true;

  const incomingNodes = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return edges
      .filter((e) => e.target === id)
      .map((e) => byId.get(e.source))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));
  }, [edges, id, nodes]);

  const attachableCanvasNodes = useMemo(() => {
    const alreadyConnected = new Set(incomingNodes.map((n) => n.id));
    return nodes.filter((n) => (
      n.id !== id
      && !alreadyConnected.has(n.id)
      && (isTextAnnotationNode(n) || isAudioNode(n) || isAiAudioNode(n) || isUploadNode(n) || isImageEditNode(n))
    ));
  }, [id, incomingNodes, nodes]);

  const motionStyles = useMemo(() => motionPresets(materials), [materials]);
  const preset = typeof data.motionStylePreset === 'string' ? data.motionStylePreset : '';
  const legacy = MOTION_STYLES.find(style => style.label === preset || style.id === preset || style.id === LEGACY_STYLE_ALIASES[preset]);
  const activeStyle = preset
    ? motionStyles.find(entry => entry.id === preset)
      ?? motionStyles.find(entry => entry.legacyKey === (legacy?.id ?? preset) || entry.name === preset)
    : motionStyles.find(entry => entry.legacyKey === 'hud') ?? motionStyles[0];
  const styleLabel = activeStyle?.name ?? preset;

  useEffect(() => {
    if (!isGenerated || !generatedHtml) return;
    iframeRef.current?.contentWindow?.postMessage({ type: playing ? 'mg:play' : 'mg:pause', progress }, '*');
    if (!playing) return;
    let raf = 0;
    const startTs = performance.now() - progress * durationSec * 1000;
    const tick = (now: number) => {
      const nextProg = (((now - startTs) / 1000) % durationSec) / durationSec;
      setProgress(nextProg);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [durationSec, generatedHtml, isGenerated, playing]);

  const handleAttachCanvasMaterial = (sourceNodeId: string) => {
    const st = useCanvasStore.getState();
    const edgeId = `e-mg-ref-${sourceNodeId}-${id}`;
    if (!st.edges.some((e) => e.source === sourceNodeId && e.target === id)) {
      st.commitGraphTransaction({
        expectedRevision: st.revision,
        nodes: st.nodes,
        edges: [
          ...st.edges,
          {
            id: edgeId,
            source: sourceNodeId,
            target: id,
            sourceHandle: 'source',
            targetHandle: 'target',
            type: 'disconnectableEdge',
            data: { provenance: 'reference' },
          },
        ],
        selectedNodeId: id,
      });
    }
    setMaterialPickerOpen(false);
  };

  const applyQuickPreset = (presetId: 'vibe-knowledge' | 'chart-animation') => {
    const defaultStyle = presetId === 'vibe-knowledge' ? '粗描边贴纸科普' : '赛博 HUD / FUI';
    updateNodeData(id, {
      motionGraphicPresetId: presetId,
      ...(data.motionStylePreset ? {} : { motionStylePreset: defaultStyle }),
    });
    const focus = () => promptInputRef.current?.focus();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus);
    else focus();
  };

  const handleGenerateMotion = async () => {
    if (generating) return;
    if (!trimmedPrompt) {
      setMotionError('请先输入动画动效生成要求');
      return;
    }
    setMotionError(null);

    if (!selectedModelId) {
      setMotionError('请先在设置中配置并选择可用的生成模型');
      return;
    }
    if (preset && !activeStyle) {
      setMotionError('所选动效风格已停用或删除，请重新选择。');
      return;
    }

    const context = captureGenerationContext(id);
    const sourceData = useCanvasStore.getState().nodes.find(node => node.id === id)?.data;
    setGenerating(true);
    try {
      const referenceTexts = incomingNodes
        .filter((n) => isTextAnnotationNode(n))
        .map((n) => `【${resolveNodeDisplayName(n.type, n.data)}】\n${String(n.data.content ?? '')}`);

      const htmlDoc = await runNodeMotionGraphicSkill({
        prompt: trimmedPrompt,
        referenceTexts,
        styleLabel,
        styleGuidance: activeStyle?.prompt ?? '',
        aspectRatio,
        durationSec,
        existingHtml: isLocalEditMode && generatedHtml ? generatedHtml : undefined,
        modelId: selectedModelId,
        skillIds: takeNodeSkillIds(id),
      });

      if (!context.isCurrent()) return;
      if (useCanvasStore.getState().nodes.find(node => node.id === id)?.data !== sourceData) throw new Error('节点内容已改变，请重新生成动效。');
      updateNodeData(id, {
        prompt: trimmedPrompt,
        motionGraphicGenerated: true,
        motionGeneratedHtml: htmlDoc,
        motionModelId: selectedModelId,
        motionAspectRatio: aspectRatio,
        motionDurationSec: durationSec,
        motionLocalEditOpen: false,
      } as Partial<CanvasNodeData>);
      setPlaying(true);
      setProgress(0);
    } catch (err) {
      if (context.isCurrent()) setMotionError(sanitizeGenerationDiagnosticText(err instanceof Error ? err.message : String(err)));
    } finally {
      context.dispose();
      setGenerating(false);
    }
  };

  const handleComposeToVideoNode = async () => {
    if (composing) return;
    setComposing(true);
    setMotionError(null);
    const projectId = useProjectStore.getState().currentProjectId;
    try {
      const size = composeRes === '2K' ? 1440 : composeRes === '1080p' ? 1080 : 720;
      const background = MOTION_STYLES.find(style => style.id === activeStyle?.legacyKey)?.bg ?? '#000000';
      const blob = await encodeMotionGraphicVideo(generatedHtml, aspectRatio, size, durationSec, composeFormat === 'webm-alpha', background);
      const videoSourceUrl = await persistAssetBlob(blob);
      const st = useCanvasStore.getState();
      const self = st.nodes.find((n) => n.id === id);
      if (projectId !== useProjectStore.getState().currentProjectId || self?.data.motionGeneratedHtml !== generatedHtml) {
        throw new Error('动效内容或当前项目已改变，请重新合成。');
      }
      const videoNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.video, {
        x: self.position.x + 640,
        y: self.position.y,
      }, {
        displayName: `${resolveNodeDisplayName(CANVAS_NODE_TYPES.aiVideo, data)} · 合成视频 (${composeRes})`,
        videoUrl: videoSourceUrl,
        localVideoUrl: videoSourceUrl,
        aspectRatio,
        durationSeconds: durationSec,
      } as Partial<CanvasNodeData>);

      const committed = st.commitGraphTransaction({
        expectedRevision: st.revision,
        nodes: [...st.nodes.map((n) => n.id === id
          ? { ...n, selected: false, data: { ...n.data, motionComposeBarOpen: false, motionComposedVideoUrl: videoSourceUrl } }
          : n.selected ? { ...n, selected: false } : n), { ...videoNode, selected: true }],
        edges: [
          ...st.edges,
          {
            id: `e-mg-video-${id}-${videoNode.id}`,
            source: id,
            target: videoNode.id,
            sourceHandle: 'source',
            targetHandle: 'target',
            type: 'disconnectableEdge',
            data: { provenance: 'process', operation: 'enhance' },
          },
        ],
        selectedNodeId: videoNode.id,
      });
      if (committed === null) throw new Error('画布已更新，请重新合成。');
      const saved = useCanvasStore.getState();
      useProjectStore.getState().saveCurrentProject(saved.nodes, saved.edges, saved.currentViewport, saved.history);
    } catch (error) {
      setMotionError(error instanceof Error ? error.message : String(error));
    } finally {
      setComposing(false);
    }
  };

  return (
    <>
      {isGenerated ? (
        <div className="relative flex h-full w-full flex-col overflow-hidden bg-black" data-testid="motion-graphic-live-player">
          <iframe
            ref={iframeRef}
            title="AI 动效沙箱播放器"
            data-testid="motion-graphic-ai-iframe"
            sandbox="allow-scripts"
            srcDoc={previewDocument}
            className="pointer-events-none h-full w-full border-0 bg-black"
          />
          <div className="nodrag absolute inset-x-3 bottom-2.5 flex items-center gap-2 rounded-full border border-white/15 bg-black/65 px-3 py-1 text-[11px] text-white backdrop-blur-md">
            <button
              type="button"
              aria-label={playing ? '暂停动效' : '播放动效'}
              onClick={(e) => {
                e.stopPropagation();
                setPlaying((p) => {
                  const next = !p;
                  iframeRef.current?.contentWindow?.postMessage({ type: next ? 'mg:play' : 'mg:pause', progress }, '*');
                  return next;
                });
              }}
              className="grid size-5 place-items-center rounded-full hover:bg-white/15"
            >
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={progress}
              onChange={(e) => {
                setPlaying(false);
                const p = Number(e.target.value);
                setProgress(p);
                iframeRef.current?.contentWindow?.postMessage({ type: 'mg:seek', progress: p }, '*');
              }}
              className="h-1 flex-1 cursor-pointer"
            />
            <span className="font-mono text-[10px] tabular-nums text-white/80">
              {`${(progress * durationSec).toFixed(1)}s / ${durationSec}.0s`}
            </span>
            <button
              type="button"
              aria-label="放大预览动效"
              onClick={(e) => { e.stopPropagation(); setExpandPreviewOpen(true); }}
              className="grid size-5 place-items-center rounded hover:bg-white/15"
            >
              <Maximize2 className="size-3" />
            </button>
          </div>
        </div>
      ) : trimmedPrompt || Boolean(data.motionStylePreset) || incomingNodes.length > 0 ? (
        <div
          data-testid="motion-graphic-ready-face"
          className="grid h-full w-full place-items-center bg-[#242424]"
        >
          <MonitorPlay className="size-8 stroke-[1.6] text-white/40" />
        </div>
      ) : (
        <div
          data-testid="motion-graphic-quick-entries"
          className="flex h-full w-full flex-col items-center justify-center gap-[3.2%] bg-[#242424] [container-type:inline-size]"
        >
          {MOTION_QUICK_ENTRIES.map(({ id: entryId, label, icon: Icon }) => (
            <button
              key={entryId} type="button"
              className="nodrag flex h-[16.5%] w-3/4 items-center gap-[.7em] rounded-[.85em] border border-white/10 px-[4.5%] text-left text-[clamp(15px,5cqw,28px)] text-white/90 hover:bg-white/[.05]"
              onClick={(event) => {
                event.stopPropagation();
                if (entryId === 'style-library') setStyleOpen(true);
                else applyQuickPreset(entryId);
              }}
            >
              <Icon className="size-[1.08em] shrink-0" /><span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {selected ? (
        <SafeNodeToolbar nodeId={id} position={Position.Bottom} isVisible offset={16} isComposer>
          {isComposeMode ? (
            <div
              data-testid="motion-compose-video-bar"
              className="node-composer flex h-[46px] items-center gap-2.5 px-3 text-xs"
            >
              <button
                type="button"
                aria-label="取消合成视频"
                className="canvas-action canvas-action--icon"
                onClick={() => updateNodeData(id, { motionComposeBarOpen: false })}
              >
                <X className="size-4" />
              </button>
              <span className="text-[#949494]">合成视频</span>
              <select
                aria-label="合成视频格式"
                value={composeFormat}
                onChange={(e) => setComposeFormat(e.target.value as 'mp4' | 'webm-alpha')}
                className="h-7 rounded-lg border border-white/12 bg-[#1c1c1e] px-2 text-xs text-white"
              >
                <option value="mp4">格式：不透明 (MP4)</option>
                <option value="webm-alpha">格式：透明底 (Alpha)</option>
              </select>
              <select
                aria-label="合成视频分辨率"
                value={composeRes}
                onChange={(e) => setComposeRes(e.target.value as '720p' | '1080p' | '2K')}
                className="h-7 rounded-lg border border-white/12 bg-[#1c1c1e] px-2 text-xs text-white"
              >
                <option value="720p">分辨率：720p</option>
                <option value="1080p">分辨率：1080p</option>
                <option value="2K">分辨率：2K</option>
              </select>
              <button
                type="button"
                disabled={composing}
                onClick={() => void handleComposeToVideoNode()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-white px-3 text-xs font-semibold text-black hover:opacity-90 disabled:opacity-50"
              >
                {composing ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                <span>确认合成</span>
              </button>
              {motionError && <span role="alert" className="max-w-[220px] truncate text-red-400" title={motionError}>{motionError}</span>}
            </div>
          ) : (
            <div
              data-testid="motion-graphic-bottom-panel"
              className="node-composer @container relative flex w-[min(92vw,604px)] flex-col gap-2.5 p-3"
              onKeyDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="relative flex items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {incomingNodes.map(up => {
                    const title = resolveNodeDisplayName(up.type, up.data);
                    return (
                      <span key={up.id} title={title} role="img" aria-label={title} className="node-composer__ref">
                        <span className="node-composer__ref-icon">{motionReferenceIcon(up)}</span>
                      </span>
                    );
                  })}
                  <button
                    type="button"
                    aria-label="添加画布参考素材"
                    title="从画布关联文本/音频/图片参考素材"
                    data-testid="motion-attach-material-btn"
                    className="node-composer__add-reference"
                    onClick={() => { setConfigOpen(false); setStyleOpen(false); setModelMenuOpen(false); setMaterialPickerOpen((o) => !o); }}
                  >
                    <Plus className="size-4" />
                  </button>
                  {materialPickerOpen ? (
                    <div
                      role="dialog"
                      aria-label="添加画布参考素材"
                      className="nodrag nopan absolute bottom-12 left-0 z-40 w-[260px] rounded-xl border border-white/15 bg-[#222328] p-2.5 text-xs text-white shadow-2xl"
                    >
                      <div className="mb-1.5 flex items-center justify-between border-b border-white/10 pb-1.5">
                        <span className="font-medium text-white">关联画布参考素材</span>
                        <button type="button" className="text-[#8e8e93] hover:text-white" onClick={() => setMaterialPickerOpen(false)}>关闭</button>
                      </div>
                      {attachableCanvasNodes.length === 0 ? (
                        <div className="py-2 text-[11px] text-[#8e8e93]">画布中暂无可关联的文本、音频或图片节点</div>
                      ) : (
                        <div className="thin-scrollbar flex max-h-[168px] flex-col gap-1 overflow-y-auto">
                          {attachableCanvasNodes.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-white/90 hover:bg-white/10"
                              onClick={() => handleAttachCanvasMaterial(cand.id)}
                            >
                              <span className="[&>svg]:size-3.5">{motionReferenceIcon(cand)}</span>
                              <span className="truncate">{resolveNodeDisplayName(cand.type, cand.data)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                  {isLocalEditMode ? (
                    <span className="rounded bg-[#00c1cd]/20 px-2 py-0.5 text-[11px] font-medium text-[#7ce8ef]">
                      局部修改模式
                    </span>
                  ) : null}
                  {typeof data.motionStylePreset === 'string' && data.motionStylePreset ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-white/12 bg-white/[0.08] px-2 py-0.5 text-[11px] text-white/90">
                      <Palette className="size-3 text-white/70" />
                      <span>{styleLabel}</span>
                      <button
                        type="button"
                        aria-label="清除动效风格"
                        className="ml-0.5 text-white/60 hover:text-white"
                        onClick={() => updateNodeData(id, { motionStylePreset: undefined })}
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label="展开动效预览"
                  className="canvas-action canvas-action--icon"
                  onClick={() => setExpandPreviewOpen(true)}
                >
                  <Maximize2 className="size-3.5" />
                </button>
              </div>

              <textarea
                ref={promptInputRef}
                aria-label="动画动效生成要求"
                value={promptText}
                onChange={(e) => {
                  const cleaned = cleanMotionPrompt(e.target.value);
                  setPromptText(cleaned);
                  updateNodeData(id, { prompt: cleaned });
                }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleGenerateMotion();
                  }
                }}
                placeholder={isLocalEditMode ? '输入局部调整要求（如：把折线颜色改为高亮青色、加快出场节奏）' : '输入你的生成要求'}
                rows={2}
                className="thin-scrollbar w-full resize-none rounded-lg border border-transparent bg-transparent px-1 py-1 text-xs leading-5 outline-none focus:border-white/15"
              />

              {motionError && <span role="alert" className="text-[11px] text-red-400">{motionError}</span>}
              <div className="relative flex w-full min-w-0 items-center gap-1">
                <div className="flex min-w-0 items-center gap-1">
                  <div className="relative min-w-0">
                    <button
                      type="button"
                      aria-label="选择动效生成模型"
                      aria-haspopup="menu"
                      aria-expanded={modelMenuOpen}
                      data-testid="motion-model-selector"
                      className="composer-chip max-w-full whitespace-nowrap"
                      title={selectedModelEntry?.modelLabel}
                      onClick={() => {
                        setStyleOpen(false);
                        setConfigOpen(false);
                        setMaterialPickerOpen(false);
                        setModelMenuOpen((o) => !o);
                      }}
                    >
                      <Gem className="size-3.5 text-[#38bdf8]" />
                      <span className="max-w-[112px] truncate @max-[410px]:hidden">
                        {selectedModelEntry ? selectedModelEntry.modelLabel : '未配置生成模型'}
                      </span>
                      <ChevronDown className="size-3 opacity-70" />
                    </button>
                    {modelMenuOpen ? (
                      <div
                        role="menu"
                        aria-label="动效生成模型菜单"
                        className="nodrag nopan absolute bottom-10 left-0 z-40 w-[228px] rounded-xl border border-white/15 bg-[#222328] p-1.5 text-xs text-white shadow-2xl"
                      >
                        {usableModels.length === 0 ? (
                          <div className="px-2.5 py-2 text-[11px] text-[#8e8e93]">
                            请先在「设置 → 我的配置」中添加可用的对话/代码大模型
                          </div>
                        ) : (
                          usableModels.map((entry) => {
                            const active = entry.id === selectedModelId;
                            return (
                              <button
                                key={entry.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left ${
                                  active ? 'bg-white/12 font-medium text-white' : 'text-white/80 hover:bg-white/[0.06]'
                                }`}
                                onClick={() => {
                                  updateNodeData(id, { motionModelId: entry.id });
                                  setModelMenuOpen(false);
                                }}
                              >
                                <span className="truncate">{`${entry.providerLabel} · ${entry.modelLabel}`}</span>
                                {active ? <Check className="size-3.5 shrink-0 text-[#00c1cd]" /> : null}
                              </button>
                            );
                          })
                        )}
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    aria-label="画幅与时长设置"
                    data-testid="motion-ratio-duration-trigger"
                    className="composer-chip shrink-0 whitespace-nowrap"
                    onClick={() => { setStyleOpen(false); setModelMenuOpen(false); setConfigOpen((o) => !o); }}
                  >
                    <SlidersHorizontal className="size-3.5" />
                    <span className="@max-[325px]:hidden">{`${aspectRatio} · ${smartDuration ? '智能时长' : `${durationSec}s`}`}</span>
                  </button>

                  <button
                    type="button"
                    aria-label="风格预设"
                    title={preset ? `风格预设：${styleLabel}` : '风格预设'}
                    data-testid="open-motion-style-presets"
                    className={`composer-chip shrink-0 px-2 ${data.motionStylePreset ? 'border-white/25 bg-white/12 text-white' : ''}`}
                    onClick={() => { setConfigOpen(false); setModelMenuOpen(false); setMaterialPickerOpen(false); setStyleOpen((o) => !o); }}
                  >
                    <Palette className="size-3.5" />
                  </button>

                  {configOpen ? (
                    <div
                      role="dialog"
                      aria-label="动效画幅与时长设置"
                      className="nodrag nopan absolute bottom-10 left-0 z-40 w-[236px] rounded-xl border border-white/15 bg-[#222328] p-3 text-xs text-white shadow-2xl"
                    >
                      <div className="mb-2 text-[11px] font-medium text-[#949494]">画幅比例</div>
                      <div className="mb-3 grid grid-cols-4 gap-1">
                        {MOTION_GRAPHIC_RATIOS.map((ratio) => (
                          <button
                            key={ratio}
                            type="button"
                            className={`rounded-md py-1 text-center text-[11px] ${
                              aspectRatio === ratio ? 'bg-white/18 font-medium text-white' : 'bg-white/[0.04] text-white/70 hover:bg-white/10'
                            }`}
                            onClick={() => {
                              updateNodeData(id, { motionAspectRatio: ratio });
                            }}
                          >
                            {ratio}
                          </button>
                        ))}
                      </div>
                      <div className="mb-2 text-[11px] font-medium text-[#949494]">生成时长</div>
                      <div className="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          className={`rounded-md py-1 text-center text-[11px] ${
                            smartDuration ? 'bg-white/18 font-medium text-white' : 'bg-white/[0.04] text-white/70 hover:bg-white/10'
                          }`}
                          onClick={() => {
                            updateNodeData(id, { motionDurationSec: undefined });
                          }}
                        >
                          智能时长
                        </button>
                        {MOTION_GRAPHIC_DURATIONS.map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            className={`rounded-md py-1 text-center text-[11px] ${
                              !smartDuration && durationSec === sec ? 'bg-white/18 font-medium text-white' : 'bg-white/[0.04] text-white/70 hover:bg-white/10'
                            }`}
                            onClick={() => {
                              updateNodeData(id, { motionDurationSec: sec });
                            }}
                          >
                            {`${sec}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {styleOpen ? (
                    <div
                      role="dialog"
                      aria-label="动效风格预设库"
                      data-testid="motion-style-presets-popover"
                      className="nodrag nopan absolute bottom-full left-1/2 z-40 mb-2 w-[min(100%,400px)] -translate-x-1/2 rounded-xl border border-white/15 bg-[#2b2b2b] p-3 text-xs shadow-2xl"
                    >
                      <div className="mb-2.5 flex items-center justify-between border-b border-white/10 pb-2">
                        <span className="font-semibold text-white">风格预设 · {motionStyles.length} 项</span>
                        <button type="button" className="text-[#8e8e93] hover:text-white" onClick={() => setStyleOpen(false)}>关闭</button>
                      </div>
                      <div className="thin-scrollbar grid max-h-[min(46vh,380px)] grid-cols-3 gap-x-2 gap-y-3 overflow-y-auto pr-1">
                        {motionStyles.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            aria-pressed={Boolean(preset) && activeStyle?.id === st.id}
                            className="group/st flex min-w-0 flex-col items-stretch gap-1 text-center text-white/70 hover:text-white aria-pressed:text-[#7ce8ef]"
                            onClick={() => {
                              updateNodeData(id, { motionStylePreset: st.id });
                              setStyleOpen(false);
                            }}
                          >
                            <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black/30">
                              {(st.previewVideoAsset || st.previewAsset) && <AssetMedia
                                source={st.previewVideoAsset ?? st.previewAsset ?? ''}
                                kind={st.previewVideoAsset ? 'video' : 'image'} alt={st.name}
                                className="h-full w-full object-cover transition-transform duration-200 group-hover/st:scale-105" draggable={false}
                              />}
                            </div>
                            <span className="truncate text-[11px]">{st.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <span className="hidden whitespace-nowrap text-[10px] text-text-muted @min-[565px]:inline">内容由AI生成，仅供参考</span>
                  <span className="@max-[490px]:[&>button]:gap-0 @max-[490px]:[&>button]:text-[0px]"><NodeExecutionSkillPicker nodeId={id} /></span>
                  <button
                    type="button"
                    aria-label="生成动画动效"
                    aria-busy={generating}
                    disabled={generating || !trimmedPrompt}
                    className="node-composer__send shrink-0 rounded-full! disabled:opacity-50 disabled:aria-[busy=false]:cursor-not-allowed"
                    onClick={() => void handleGenerateMotion()}
                  >
                    {generating ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp strokeWidth={2.4} />}
                  </button>
                </div>
              </div>
            </div>
          )}
        </SafeNodeToolbar>
      ) : null}

      {expandPreviewOpen ? (
        <UiModal
          isOpen
          title={`${resolveNodeDisplayName(CANVAS_NODE_TYPES.aiVideo, data)} · 动效大图预览`}
          onClose={() => setExpandPreviewOpen(false)}
          widthClassName="w-[min(94vw,960px)]"
        >
          <div className="flex flex-col items-center gap-3">
            <p className="text-xs text-text-muted">{`当前风格：${styleLabel} · 画幅：${aspectRatio} · 时长：${durationSec}s`}</p>
            {generatedHtml ? (
              <iframe
                title="AI 动效全屏预览"
                sandbox="allow-scripts"
                srcDoc={previewDocument}
                className="h-[min(68vh,540px)] w-full rounded-lg border border-white/10 bg-black"
              />
            ) : (
              <div className="w-full rounded-lg border border-white/10 bg-black p-4 text-center text-xs text-text-muted">
                请在底部面板选择可用的生成模型并输入要求后生成 HTML5 实时动效。
              </div>
            )}
          </div>
        </UiModal>
      ) : null}
    </>
  );
}
