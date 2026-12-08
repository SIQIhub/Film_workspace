import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Bug, CheckSquare, Loader2, RefreshCw, Square, MonitorPlay, Video } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MotionGraphicNodeView } from './MotionGraphicNodeView';

export { MOTION_STYLES as MOTION_GRAPHIC_STYLES, MOTION_QUICK_ENTRIES } from './MotionGraphicNodeView';

import { cancelNodeGeneration, submitNodeGeneration } from '@/features/canvas/application/generation';
import { CANVAS_NODE_TYPES, MOTION_GRAPHIC_NODE_SIZE, type AiVideoNodeData } from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import {
  parseDreaminaTransitionSegments,
  resizeDreaminaTransitionSegments,
} from '@/features/canvas/application/dreaminaCapabilities';
import { resolveVideoCatalogInputSchema, resolveVideoCatalogMode, resolveVideoModelConfig, useVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';
import { videoReferenceCounts } from '@/features/channels/application/videoModeSelection';
import { resolveClipboardImageFile } from '@/features/canvas/clipboard/usePasteBridge';
import { CanvasCameraControlPopover } from '@/features/canvas/siqi/canvas-camera-control-popover';
import { VideoReferenceMode } from '../composer/VideoReferenceMode';
import { useVideoNodeResult } from '../application/videoNodeResult';
import { graphReferenceKey } from '../application/graphReferenceResolver';
import { SiqiVideoPreview } from '../siqi/video/SiqiVideoPreview';
import { NodeComposer } from '@/features/canvas/composer/NodeComposer';
import { PayloadPreviewDialog } from '@/features/canvas/composer/PayloadPreviewDialog';
import { pasteImageAsReference } from '@/features/canvas/composer/pasteReference';
import { useNodeReferences, type ComposerReference } from '@/features/canvas/composer/useNodeReferences';
import { usePromptDraft } from '@/features/canvas/composer/usePromptDraft';
import { DREAMINA_MULTIFRAME_ENTRY_ID, VideoModelControls, describeVideoDuration, coerceVideoConfigToMode } from '@/features/canvas/composer/VideoParams';
import { GeneratorFace } from '@/features/canvas/ui/GeneratorFace';
import { NodeVersionSelect } from '@/features/canvas/ui/NodeVersionSelect';
import { MEDIA_GENERATOR_RESIZE, NodeFrame, resolveNodeBox, type NodeFrameStatus } from '@/features/canvas/ui/NodeFrame';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';

type AiVideoNodeProps = NodeProps & {
  id: string;
  data: AiVideoNodeData;
  selected?: boolean;
};

function useLiveElapsedLabel(startedAt: number | null | undefined, active: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return;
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

/** Video generator: renders in-place generating status, versioned video playback, and composer controls. */
export const AiVideoNode = memo(({ id, data, selected = false, width, height, parentId }: AiVideoNodeProps) => {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const parentBatchOverlay = useCanvasStore((state) => {
    if (!parentId) return false;
    const p = state.nodes.find((n) => n.id === parentId);
    return Boolean(p && p.type === CANVAS_NODE_TYPES.group && p.data.batchGenerationOverlay === true);
  });
  const showPayloadPreview = useSettingsStore((state) => state.showNodePayloadPreview);
  const catalog = useVideoModelCatalog();
  const draft = usePromptDraft(id, 'prompt', data.prompt ?? '');
  const references = useNodeReferences(id);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [payloadOpen, setPayloadOpen] = useState(false);
  const isMotionGraphicMode = data.motionGraphicMode === true;
  const storedStyle = useCanvasStore(state => isMotionGraphicMode ? state.nodes.find(node => node.id === id)?.style : undefined);
  const frameWidth = width ?? (typeof storedStyle?.width === 'number' ? storedStyle.width : isMotionGraphicMode ? MOTION_GRAPHIC_NODE_SIZE.width : undefined);
  const frameHeight = height ?? (typeof storedStyle?.height === 'number' ? storedStyle.height : isMotionGraphicMode ? MOTION_GRAPHIC_NODE_SIZE.height : undefined);

  const isGenerating = data.isGenerating === true;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const generationError = typeof (data as Record<string, unknown>).generationError === 'string'
    && String((data as Record<string, unknown>).generationError).trim()
    ? String((data as Record<string, unknown>).generationError).trim()
    : null;
  const elapsedLabel = useLiveElapsedLabel(startedAt, isGenerating);

  const frameStatus: NodeFrameStatus | undefined = isGenerating
    ? { kind: 'generating', startedAt }
    : generationError
      ? { kind: 'error', label: generationError }
      : undefined;

  const storedConfig = useMemo(() => resolveVideoModelConfig(catalog, data.modelConfig), [catalog, data.modelConfig]);
  const entry = catalog.find((candidate) => candidate.id === storedConfig?.entryId);
  const effectiveMode = useMemo(() => {
    if (!entry) return undefined;
    const media = { image: references.all.flatMap(ref => ref.imageUrl ? [ref.imageUrl] : []),
      video: references.all.flatMap(ref => ref.videoUrl ? [ref.videoUrl] : []), audio: references.all.flatMap(ref => ref.audioUrl ? [ref.audioUrl] : []) };
    const counts = data.videoReferenceMode === 'text' ? { image: 0, video: 0, audio: 0 }
      : data.videoReferenceMode === 'frames' ? { image: data.videoEndFrameNodeId ? 2 : 1, video: 0, audio: 0 }
        : videoReferenceCounts(entry.modes ?? [], media, data.referenceSlots);
    try { return resolveVideoCatalogMode(entry, { modeId: data.channelModeId, referenceMode: data.videoReferenceMode, counts }); }
    catch { return undefined; }
  }, [entry, references.all, data.channelModeId, data.videoReferenceMode, data.videoEndFrameNodeId, data.referenceSlots]);
  const modelConfig = storedConfig && effectiveMode ? { ...storedConfig, ...coerceVideoConfigToMode(storedConfig, effectiveMode) } : storedConfig;
  const schema = entry ? resolveVideoCatalogInputSchema(entry, effectiveMode?.mode.id) : undefined;
  const acceptedSchema = data.channelModeId ? schema : entry?.inputSchema;
  const firstImage = references.all.find(ref => ref.kind === 'image');
  const videoOwner = useVideoNodeResult(id);

  const acceptsReference = useCallback((reference: ComposerReference) => {
    if (!acceptedSchema) return true;
    if (reference.kind === 'image') return acceptedSchema.images.enabled;
    if (reference.kind === 'video') return acceptedSchema.video.enabled;
    if (reference.kind === 'audio') return acceptedSchema.audio.enabled;
    return true;
  }, [acceptedSchema]);
  const isDraft = data.isDraft === true;
  const filmPreview = data.filmPreview === true;
  const generateFinalResolution = data.generateFinalResolution;
  const connectivity = filmPreview ? { sourceHandle: false, targetHandle: true } : undefined;
  const imageCount = schema?.images.enabled
    ? Math.min(schema.images.max, references.all.filter((reference) => reference.kind === 'image' && reference.imageUrl).length)
    : 0;

  const multiframe = entry?.id === DREAMINA_MULTIFRAME_ENTRY_ID && imageCount >= 3;
  const transitions = modelConfig?.extraParams?.dreaminaTransitionSegments ?? modelConfig?.extraParams?.transitionSegments;
  useEffect(() => {
    if (!multiframe || !modelConfig) return;
    const expected = imageCount - 1;
    if (parseDreaminaTransitionSegments(transitions)?.length === expected) return;
    const extraParams: Record<string, unknown> = { ...(modelConfig.extraParams ?? {}), dreaminaTransitionSegments: resizeDreaminaTransitionSegments(transitions, expected) };
    delete extraParams.transitionSegments;
    updateNodeData(id, { modelConfig: { ...modelConfig, extraParams } });
  }, [id, imageCount, modelConfig, multiframe, transitions, updateNodeData]);

  return (
    <>
      <NodeFrame
        type={CANVAS_NODE_TYPES.aiVideo}
        selected={selected}
        icon={isMotionGraphicMode ? <MonitorPlay /> : <Video />}
        className="node-frame--media-generator"
        title={resolveNodeDisplayName(CANVAS_NODE_TYPES.aiVideo, data)}
        onRename={(displayName) => updateNodeData(id, { displayName })}
        meta={isMotionGraphicMode ? null : (modelConfig ? describeVideoDuration(entry, data.channelModeId, modelConfig.duration, t('node.aiVideo.workflow')) : undefined)}
        status={frameStatus}
        badges={(
          <>
            {selected && <NodeVersionSelect nodeId={id} kind="video" />}
            {filmPreview ? <span className="node-frame__badge" title="双击打开多轨剪辑台">剪辑草稿</span> : null}
            {isDraft && !filmPreview ? (
              <span className="node-frame__badge" title="样片草稿 · 7 天内可生成 1080p/4K 正片">
                样片
              </span>
            ) : null}
            {generateFinalResolution ? <span className="node-frame__badge">{generateFinalResolution}</span> : null}
          </>
        )}
        actions={(
          <>
            {parentBatchOverlay ? (
              <button
                type="button"
                className="nodrag text-[#00c1cd]"
                aria-label="勾选参与批量生视频"
                onClick={(event) => {
                  event.stopPropagation();
                  useCanvasStore.setState((s) => ({
                    nodes: s.nodes.map((n) => (n.id === id ? { ...n, selected: !n.selected } : n)),
                  }));
                }}
              >
                {selected ? <CheckSquare /> : <Square />}
              </button>
            ) : null}
            {isDraft ? (
              <>
                <button
                  type="button"
                  className="nodrag"
                  title="生成成片 1080p"
                  aria-label="生成成片 1080p"
                  onClick={(event) => {
                    event.stopPropagation();
                    updateNodeData(id, { generateFinalResolution: '1080p' });
                  }}
                >
                  1080p
                </button>
                <button
                  type="button"
                  className="nodrag"
                  title="生成成片 4K"
                  aria-label="生成成片 4K"
                  onClick={(event) => {
                    event.stopPropagation();
                    updateNodeData(id, { generateFinalResolution: '4K' });
                  }}
                >
                  4K
                </button>
              </>
            ) : null}
            {showPayloadPreview ? (
              <button
                type="button"
                className="nodrag"
                aria-label={t('node.aiVideo.payloadDebug')}
                title={t('node.aiVideo.payloadDebug')}
                onClick={(event) => {
                  event.stopPropagation();
                  setPayloadOpen(true);
                }}
              >
                <Bug />
              </button>
            ) : null}
          </>
        )}
        connectivity={connectivity}
        variant="media"
        {...resolveNodeBox(CANVAS_NODE_TYPES.aiVideo, frameWidth, frameHeight, MEDIA_GENERATOR_RESIZE)}
        resize={MEDIA_GENERATOR_RESIZE}
      >
        <div className="relative h-full w-full">
          {videoOwner ? (
            <SiqiVideoPreview key={videoOwner.id} nodeId={videoOwner.id} data={videoOwner.data} />
          ) : isMotionGraphicMode ? (
            <MotionGraphicNodeView id={id} data={data} selected={Boolean(selected)} />
          ) : (
            <GeneratorFace
              kind="video"
              generating={isGenerating}
              badge={typeof data.storyboardDurationSeconds === 'number' ? `${data.storyboardDurationSeconds}s` : null}
              caption={
                isGenerating
                  ? '视频生成中...'
                  : typeof data.storyboardShotNumber === 'number' && data.prompt?.trim()
                    ? '智能生成当前分镜内容，点此查看'
                    : undefined
              }
            />
          )}

          {!isMotionGraphicMode && isGenerating ? (
            <div
              data-testid="video-node-generating-overlay"
              className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/65 p-4 text-center backdrop-blur-[2px]"
            >
              <Loader2 className="size-6 animate-spin text-[#00c1cd]" />
              <span className="text-xs font-medium text-white">视频生成中...</span>
              <span className="font-mono text-[11px] tabular-nums text-[#7ce8ef]">{elapsedLabel}</span>
              <button type="button" className="pointer-events-auto nodrag rounded px-2 py-1 text-xs text-white hover:bg-white/15"
                onClick={(event) => { event.stopPropagation(); cancelNodeGeneration(id); }}>取消</button>
            </div>
          ) : !isMotionGraphicMode && generationError ? (
            <div
              data-testid="video-node-error-banner"
              className="nodrag absolute inset-x-2.5 bottom-2.5 z-30 flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-[#221416]/95 px-3 py-2 text-xs text-red-200 shadow-lg backdrop-blur-md"
            >
              <span className="line-clamp-2 flex-1 text-[11px]" title={generationError}>{generationError}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
                onClick={(event) => {
                  event.stopPropagation();
                  void submitNodeGeneration(id);
                }}
              >
                <RefreshCw className="size-3" />
                <span>{data.generationJobId || data.generationRetryResultUrl ? '查询原任务' : '重试'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </NodeFrame>
      {!isMotionGraphicMode ? (
        <NodeComposer
          nodeId={id}
          open={selected}
          blockedReason={!entry ? '请先添加可用的视频模型渠道' : entry.notReadyReason}
          draft={draft}
          placeholder={t('node.aiVideo.promptPlaceholder')}
          slashCommands={[{ id: 'camera', label: t('cameraControl.title'), focusEditor: false, run: () => setCameraOpen(true) }]}
          acceptsReference={acceptsReference}
          onPasteImage={acceptedSchema?.images.enabled === false ? undefined : (file) => pasteImageAsReference(id, file)}
          resolvePastedImage={(event) => resolveClipboardImageFile(event.nativeEvent)}
          params={(
            <>
              <VideoReferenceMode data={data} schema={entry?.inputSchema} firstImageId={firstImage ? graphReferenceKey(firstImage) : undefined} imageCount={references.all.filter(ref => ref.kind === 'image').length} mediaCount={references.all.filter(ref => ref.kind !== 'text').length} onChange={patch => updateNodeData(id, patch)} />
              <VideoModelControls
                catalog={catalog}
                value={modelConfig}
                imageCount={imageCount}
                onChange={(next) => updateNodeData(id, next.entryId === modelConfig?.entryId
                  ? { modelConfig: next }
                  : { modelConfig: next, channelModeId: undefined, referenceSlots: undefined,
                    ...(!catalog.find(candidate => candidate.id === next.entryId)?.inputSchema.images.roles.includes('lastFrame') ? { videoEndFrameNodeId: undefined } : {}) })}
                channel={{
                  modeId: effectiveMode?.mode.id ?? data.channelModeId,
                  slots: data.referenceSlots ?? {},
                  references: references.all,
                  onChange: ({ config, ...patch }) => updateNodeData(id, {
                    ...patch,
                    ...(patch.channelModeId !== undefined ? { videoReferenceMode: undefined, videoRemake: undefined } : {}),
                    ...(config && modelConfig ? { modelConfig: { ...modelConfig, ...config } } : {}),
                  }),
                }}
              />
              <CanvasCameraControlPopover compact open={cameraOpen} onOpenChange={setCameraOpen} cameraControl={data.cameraControl} onCameraControlChange={cameraControl => updateNodeData(id, { cameraControl })} />
            </>
          )}
        />
      ) : null}
      <PayloadPreviewDialog nodeId={id} open={payloadOpen} onClose={() => setPayloadOpen(false)} />
    </>
  );
});

AiVideoNode.displayName = 'AiVideoNode';
