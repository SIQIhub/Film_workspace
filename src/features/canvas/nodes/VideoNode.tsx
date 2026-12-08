import { BatchStackControl } from '@/features/canvas/ui/BatchStackControl';
import { NodeMediaMetadata } from '../ui/NodeMediaMetadata';
import { memo, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { Film, Loader2, Pause, Play, RefreshCw, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  CANVAS_NODE_TYPES,
  type CanvasEdge,
  type CanvasGenerationJobState,
  type CanvasNode,
  type CanvasNodeType,
  type VideoNodeData,
} from '@/features/canvas/domain/canvasNodes';
import {
  DEFAULT_GENERATED_VIDEO_DISPLAY_NAME,
  extractFileNameFromPath,
  resolveCustomGeneratedVideoName,
} from '@/features/canvas/application/generatedMediaNaming';
import { SiqiVideoPreview } from '../siqi/video/SiqiVideoPreview';
import { canvasEventBus } from '../application/canvasServices';
import { isNodeUsingDefaultDisplayName, resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { isVideoFile, resolveDroppedVideoFile } from '@/features/canvas/application/imageDragDrop';
import { replaceNodeVideo } from '@/features/canvas/application/videoToolbarOperations';
import { renameLocalMediaFiles } from '@/commands/image';
import { NodeFrame } from '@/features/canvas/ui/NodeFrame';
import {
  GenerationProgress,
  ResultProblemFace,
  WaitingLabel,
  resolveResultFaceState,
  resultFaceStatus,
} from '@/features/canvas/ui/NodeGenerationFace';
import { formatGenerationElapsedMs } from '@/features/canvas/ui/generationElapsed';
import { GenerationJobStatus } from '@/features/canvas/ui/GenerationJobStatus';
import { GenerationReferenceRetry } from '@/features/canvas/ui/GenerationReferenceRetry';
import { DraftVideoSurfaceWidgets, InPlaceSubtitleMaskOverlay } from '@/features/canvas/overlays/InPlaceMediaOverlays';
import { resolveFilmPreviewConnectedNodes, syncFilmPreviewSegments, type FilmTimelineSegment } from '@/features/canvas/overlays/InlineMediaPostEditBars';
import { resolveImageDisplayUrl } from '@/features/canvas/application/imageData';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';

type VideoNodeProps = NodeProps & {
  id: string;
  data: VideoNodeData;
  selected?: boolean;
};

const DEFAULT_SIZE = { width: 384, height: 288 };
const RESIZE = { minWidth: 256, minHeight: 180, maxWidth: 1600, maxHeight: 1200 } as const;
const DEFAULT_VIDEO_GENERATION_DURATION_MS = 15 * 60 * 1000;
const VIDEO_ACCEPT = 'video/*,.mp4,.webm,.mov,.m4v,.avi,.mkv,.mpeg,.mpg,.3gp,.3gpp';
const EMPTY_CANVAS_NODES: CanvasNode[] = [];
const EMPTY_CANVAS_EDGES: CanvasEdge[] = [];

/** Video material or a generated video result. Click / drop to import when empty. */
export const VideoNode = memo(({ id, data, selected = false, type, width, height }: VideoNodeProps) => {
  const { t } = useTranslation();
  const updateNodeInternals = useUpdateNodeInternals();
  const inputRef = useRef<HTMLInputElement>(null);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const useFileNameAsTitle = useSettingsStore((state) => state.useUploadFilenameAsNodeTitle);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const isGenerating = data.isGenerating === true;
  const source = data.localVideoUrl || data.videoUrl || null;
  const generationError = typeof data.generationError === 'string' ? data.generationError.trim() : '';
  const referenceFailure = generationError ? data.generationReferenceFailure ?? null : null;
  const jobState = typeof data.generationJobState === 'string' ? data.generationJobState as CanvasGenerationJobState : null;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const face = resolveResultFaceState({
    hasMedia: Boolean(source),
    busy: isGenerating || isUploading,
    jobState,
    error: uploadError.trim() || (referenceFailure ? t('reference.needsPublicUrl', { slotKey: referenceFailure.slotKey }) : generationError),
    safeRecovery: data.generationSafeRecoveryAvailable === true,
  });
  const frameWidth = typeof width === 'number' && width > 1 ? Math.round(width) : DEFAULT_SIZE.width;
  const frameHeight = typeof height === 'number' && height > 1 ? Math.round(height) : DEFAULT_SIZE.height;
  const title = useMemo(() => {
    const fileName = typeof data.sourceFileName === 'string' ? data.sourceFileName.trim() : '';
    return useFileNameAsTitle && fileName && isNodeUsingDefaultDisplayName(CANVAS_NODE_TYPES.video, data)
      ? fileName
      : resolveNodeDisplayName(type as CanvasNodeType, data);
  }, [data, type, useFileNameAsTitle]);
  const finishedElapsed = isGenerating ? '' : formatGenerationElapsedMs(data.generationElapsedMs);

  useEffect(() => {
    updateNodeInternals(id);
  }, [id, frameHeight, frameWidth, updateNodeInternals]);

  useEffect(() => {
    if (source) setUploadError('');
  }, [source]);

  const importFile = async (file: File) => {
    if (!isVideoFile(file)) return;
    setIsUploading(true);
    setUploadError('');
    try {
      await replaceNodeVideo(id, file);
      if (useFileNameAsTitle) updateNodeData(id, { displayName: file.name });
    } catch (error) {
      console.error('[VideoNode] failed to import local video', { id, fileName: file.name, error });
      setUploadError((error instanceof Error ? error.message : String(error)) || t('node.videoNode.uploadFailed'));
    } finally {
      setIsUploading(false);
    }
  };

  const rename = async (nextTitle: string) => {
    if (!data.localVideoUrl) {
      updateNodeData(id, { displayName: nextTitle, generatedNamingMode: 'custom' });
      return;
    }
    const displayName = nextTitle.trim() || DEFAULT_GENERATED_VIDEO_DISPLAY_NAME;
    const desiredFileName = resolveCustomGeneratedVideoName(displayName) ?? undefined;
    try {
      const renamed = await renameLocalMediaFiles({ primaryPath: data.localVideoUrl, desiredFileName, mediaKind: 'video' });
      const keepRemoteUrl = Boolean(data.videoUrl && data.videoUrl !== data.localVideoUrl);
      updateNodeData(id, {
        displayName,
        videoUrl: keepRemoteUrl ? data.videoUrl : renamed.primaryPath,
        localVideoUrl: renamed.primaryPath,
        generatedFileName: renamed.fileName ?? extractFileNameFromPath(renamed.primaryPath),
        generatedNamingMode: desiredFileName ? 'custom' : 'default',
      });
    } catch (error) {
      console.warn('[VideoNode] failed to rename generated video file', { id, error });
      updateNodeData(id, {
        displayName,
        generatedFileName: desiredFileName ? data.generatedFileName ?? extractFileNameFromPath(data.localVideoUrl) : null,
        generatedNamingMode: desiredFileName ? 'custom' : 'default',
      });
    }
  };

  const isDraft = data.isDraft === true;
  const filmPreview = data.filmPreview === true;
  const allNodes = useCanvasStore((state) => (filmPreview ? state.nodes : EMPTY_CANVAS_NODES));
  const allEdges = useCanvasStore((state) => (filmPreview ? state.edges : EMPTY_CANVAS_EDGES));
  const leafFilmNodes = useMemo(
    () => (filmPreview ? resolveFilmPreviewConnectedNodes(id, allNodes, allEdges) : []),
    [allEdges, allNodes, filmPreview, id],
  );
  const filmSegments: FilmTimelineSegment[] = useMemo(() => {
    if (!filmPreview) return [];
    const custom = Array.isArray(data.filmTimelineSegments) ? (data.filmTimelineSegments as FilmTimelineSegment[]) : null;
    return syncFilmPreviewSegments(leafFilmNodes, custom);
  }, [data.filmTimelineSegments, filmPreview, leafFilmNodes]);

  const totalAnimaticSec = useMemo(
    () => filmSegments.reduce((s, c) => s + c.durationSeconds, 0),
    [filmSegments],
  );
  const filmPlayhead = typeof data.filmPlayheadSeconds === 'number' ? data.filmPlayheadSeconds : 0;
  const [animaticPlaying, setAnimaticPlaying] = useState(false);

  const activeAnimaticShot = useMemo(() => {
    if (!filmPreview || filmSegments.length === 0) return null;
    let acc = 0;
    for (let i = 0; i < filmSegments.length; i++) {
      const seg = filmSegments[i];
      if (filmPlayhead < acc + seg.durationSeconds || i === filmSegments.length - 1) {
        const nodeObj = allNodes.find((n) => n.id === seg.nodeId);
        return { seg, segStartSec: acc, index: i, total: filmSegments.length, node: nodeObj };
      }
      acc += seg.durationSeconds;
    }
    return null;
  }, [allNodes, filmPlayhead, filmPreview, filmSegments]);

  const activeShotVideoRaw = useMemo(() => {
    if (!filmPreview || !activeAnimaticShot?.node) return null;
    const v = activeAnimaticShot.node.data.localVideoUrl || activeAnimaticShot.node.data.videoUrl;
    return typeof v === 'string' && v.trim() ? v : null;
  }, [activeAnimaticShot, filmPreview]);

  const resolvedShotVideoUrl = useAssetDisplaySource(activeShotVideoRaw).url;
  const seqVideoRef = useRef<HTMLVideoElement>(null);
  const scrubNonce = typeof data.filmScrubNonce === 'number' ? data.filmScrubNonce : 0;

  // Timer advances playhead ONLY for non-video segments (images / text storyboard shots); real video segments drive playhead via <video>.onTimeUpdate!
  useEffect(() => {
    if (!animaticPlaying || totalAnimaticSec <= 0 || resolvedShotVideoUrl) return;
    const timer = window.setInterval(() => {
      const cur = typeof useCanvasStore.getState().nodes.find((n) => n.id === id)?.data.filmPlayheadSeconds === 'number'
        ? (useCanvasStore.getState().nodes.find((n) => n.id === id)!.data.filmPlayheadSeconds as number)
        : 0;
      if (cur + 0.15 >= totalAnimaticSec) {
        setAnimaticPlaying(false);
        useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: 0 });
      } else {
        useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: Math.round((cur + 0.15) * 100) / 100 });
      }
    }, 150);
    return () => window.clearInterval(timer);
  }, [animaticPlaying, id, resolvedShotVideoUrl, totalAnimaticSec]);

  // Sync <video> element when active segment changes, user scrubs timeline, or play/pause toggles
  useEffect(() => {
    const v = seqVideoRef.current;
    if (!v || !resolvedShotVideoUrl || !activeAnimaticShot) return;
    const inSec = activeAnimaticShot.seg.inSeconds ?? 0;
    const targetSec = Math.max(0, inSec + Math.max(0, filmPlayhead - activeAnimaticShot.segStartSec));
    if (Math.abs(v.currentTime - targetSec) > 0.35) {
      try { v.currentTime = targetSec; } catch { /* wait for metadata */ }
    }
    if (animaticPlaying && v.paused) {
      void v.play().catch(() => setAnimaticPlaying(false));
    } else if (!animaticPlaying && !v.paused) {
      v.pause();
    }
  }, [activeAnimaticShot?.seg.id, animaticPlaying, resolvedShotVideoUrl, scrubNonce]);

  const activeFilmSource = useMemo(() => {
    if (source) return source;
    if (!filmPreview) return null;
    const shotVideo = activeAnimaticShot?.node?.data.localVideoUrl || activeAnimaticShot?.node?.data.videoUrl;
    if (typeof shotVideo === 'string' && shotVideo) return shotVideo;
    for (const leaf of leafFilmNodes) {
      const vUrl = leaf.data.localVideoUrl || leaf.data.videoUrl;
      if (typeof vUrl === 'string' && vUrl) return vUrl;
    }
    return null;
  }, [activeAnimaticShot, filmPreview, leafFilmNodes, source]);
  const generateFinalResolution = data.generateFinalResolution;
  const connectivity = filmPreview ? { sourceHandle: false, targetHandle: true } : undefined;
  const canImport = !filmPreview && !activeFilmSource && !isGenerating && !isUploading && face.kind === 'waiting' && !data.generationJobId;
  const stopDrag = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const fmtTimecode = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  return (
    <NodeFrame
      type={type as CanvasNodeType}
      selected={selected}
      icon={<Film />}
      title={title}
      onRename={(next) => void rename(next)}
      meta={<NodeMediaMetadata data={data} fallback={data.durationSeconds ? `${data.durationSeconds}s` : data.aspectRatio} />}
      status={resultFaceStatus(face, isGenerating, startedAt)}
      badges={(
        <>
          {isDraft && !filmPreview ? (
            <span
              className="node-frame__badge"
              title={`样片草稿 · 7 天内可生成 1080p/4K 正片${startedAt ? `（创建于 ${new Date(startedAt).toLocaleDateString()}）` : ''}`}
            >
              样片
            </span>
          ) : null}
          {generateFinalResolution ? <span className="node-frame__badge">{generateFinalResolution}</span> : null}
          {finishedElapsed ? <span className="node-frame__badge" title={t('node.videoNode.generationElapsed')}>{finishedElapsed}</span> : null}
          {typeof data.batchId === 'string' && data.batchId && typeof data.batchIndex === 'number' && typeof data.batchTotal === 'number' && data.batchTotal > 1 ? (
            <BatchStackControl nodeId={id} batchId={data.batchId} index={data.batchIndex + 1} total={data.batchTotal} collapsed={data.batchCollapsed === true} selected={Boolean(selected)} />
          ) : null}
        </>
      )}
      actions={(
        <>
          {source && !filmPreview ? (
            <button
              type="button"
              className="nodrag"
              aria-label={t('node.videoNode.replace')}
              title={t('node.videoNode.replace')}
              onClick={(event) => {
                event.stopPropagation();
                inputRef.current?.click();
              }}
            >
              <RefreshCw />
            </button>
          ) : null}
        </>
      )}
      connectivity={connectivity}
      variant="media"
      width={frameWidth}
      height={frameHeight}
      resize={RESIZE}
    >
      <div
        className="contents"
        onDoubleClick={() => {
          if (filmPreview) {
            canvasEventBus.publish('canvas/open-clip-editor', { nodeId: id });
          }
        }}
        onDragOver={stopDrag}
        onDrop={(event) => {
          stopDrag(event);
          const file = resolveDroppedVideoFile(event.dataTransfer);
          if (file) void importFile(file);
        }}
      >
        {!filmPreview && source ? (
          <div className="relative h-full w-full">
            <SiqiVideoPreview nodeId={id} data={data} title={title} />
            <InPlaceSubtitleMaskOverlay nodeId={id} />
            {isDraft ? (
              <DraftVideoSurfaceWidgets nodeId={id} createdAtMs={startedAt} selectedResolution={generateFinalResolution} />
            ) : null}
          </div>
        ) : filmPreview && source ? (
          <div className="relative h-full w-full">
            <SiqiVideoPreview nodeId={id} data={data} title={title} />
            <span
              data-testid="film-preview-active-badge"
              className="pointer-events-none absolute left-2.5 top-2.5 z-20 rounded bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-xs"
            >
              剪辑草稿
            </span>
          </div>
        ) : filmPreview && activeAnimaticShot ? (
          <div
            className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-[#0e0f13] p-3.5 select-none"
            onClick={() => {
              if (selected) {
                setAnimaticPlaying((p) => !p);
              }
            }}
          >
            {resolvedShotVideoUrl ? (
              <video
                ref={seqVideoRef}
                src={resolvedShotVideoUrl}
                playsInline
                preload="auto"
                className="pointer-events-none absolute inset-0 h-full w-full bg-black object-contain"
                onLoadedMetadata={(e) => {
                  const inSec = activeAnimaticShot.seg.inSeconds ?? 0;
                  const targetSec = Math.max(0, inSec + Math.max(0, filmPlayhead - activeAnimaticShot.segStartSec));
                  try { e.currentTarget.currentTime = targetSec; } catch { /* ignore */ }
                  if (animaticPlaying) void e.currentTarget.play().catch(() => {});
                }}
                onTimeUpdate={(e) => {
                  if (!animaticPlaying) return;
                  const inSec = activeAnimaticShot.seg.inSeconds ?? 0;
                  const outSec = activeAnimaticShot.seg.outSeconds ?? (inSec + activeAnimaticShot.seg.durationSeconds);
                  const curVideoSec = e.currentTarget.currentTime;
                  if (curVideoSec >= outSec - 0.04) {
                    const nextSegStart = activeAnimaticShot.segStartSec + activeAnimaticShot.seg.durationSeconds;
                    if (activeAnimaticShot.index + 1 < activeAnimaticShot.total) {
                      useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: Math.round(nextSegStart * 100) / 100 });
                    } else {
                      e.currentTarget.pause();
                      setAnimaticPlaying(false);
                      useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: 0 });
                    }
                    return;
                  }
                  const globalSec = activeAnimaticShot.segStartSec + Math.max(0, curVideoSec - inSec);
                  useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: Math.round(globalSec * 100) / 100 });
                }}
                onEnded={() => {
                  const nextSegStart = activeAnimaticShot.segStartSec + activeAnimaticShot.seg.durationSeconds;
                  if (activeAnimaticShot.index + 1 < activeAnimaticShot.total) {
                    useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: Math.round(nextSegStart * 100) / 100 });
                  } else {
                    setAnimaticPlaying(false);
                    useCanvasStore.getState().updateNodeData(id, { filmPlayheadSeconds: 0 });
                  }
                }}
              />
            ) : typeof activeAnimaticShot.node?.data.imageUrl === 'string' && activeAnimaticShot.node.data.imageUrl ? (
              <img
                src={resolveImageDisplayUrl(activeAnimaticShot.node.data.imageUrl)}
                alt=""
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              />
            ) : null}

            <div className="relative z-10 flex items-center justify-between gap-2">
              <span
                data-testid="film-preview-active-badge"
                className="rounded bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-xs"
              >
                剪辑草稿
              </span>
            </div>

            <div className="relative z-10 my-auto flex flex-col items-center gap-2 px-4 text-center">
              {!resolvedShotVideoUrl ? (
                <p className="m-0 line-clamp-2 max-w-[300px] text-xs leading-5 text-white/85 drop-shadow">
                  {String(activeAnimaticShot.node?.data.prompt ?? activeAnimaticShot.node?.data.content ?? activeAnimaticShot.seg.title)}
                </p>
              ) : null}
            </div>

            <div className="relative z-10 flex flex-col gap-1 rounded bg-gradient-to-t from-black/75 via-black/35 to-transparent px-1.5 py-1">
              <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-white/95">
                <button
                  type="button"
                  aria-label={animaticPlaying ? '暂停分镜预览' : '播放分镜预览'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setAnimaticPlaying((p) => !p);
                  }}
                  className="nodrag inline-flex size-5 items-center justify-center rounded text-white/95 hover:bg-white/15"
                >
                  {animaticPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5 translate-x-[0.5px]" />}
                </button>
                <span>{fmtTimecode(Math.max(0, filmPlayhead))}</span>
                <span className="text-white/50">{fmtTimecode(totalAnimaticSec)}</span>
              </div>
              <div className="h-[2px] w-full overflow-hidden rounded-full bg-white/20">
                <div
                  className="h-full bg-white/90 transition-[width] duration-75"
                  style={{ width: `${totalAnimaticSec > 0 ? Math.min(100, Math.max(0, (filmPlayhead / totalAnimaticSec) * 100)) : 0}%` }}
                />
              </div>
            </div>
          </div>
        ) : filmPreview ? (
          <div className="relative flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[#1b1b1e] p-4 text-center select-none">
            <span className="pointer-events-none absolute left-2.5 top-2.5 rounded bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white/90">
              剪辑草稿
            </span>
            <Film className="size-8 stroke-[1.5] text-[#7c7c84]" />
            <div className="flex flex-col gap-0.5 text-xs leading-5 text-[#8e8e95]">
              <span>连接视频/图片/音频节点</span>
              <span>预览成片</span>
            </div>
          </div>
        ) : face.kind === 'waiting' ? (
          <button
            type="button"
            className="node-face"
            disabled={!canImport}
            onClick={(event) => {
              if (!canImport) return;
              event.stopPropagation();
              inputRef.current?.click();
            }}
          >
            {isGenerating || isUploading ? <Loader2 className="animate-spin" /> : <Upload />}
            <span>
              {isUploading ? t('node.videoNode.uploading') : isGenerating ? (
                <WaitingLabel
                  startedAt={startedAt}
                  render={(minutes) => (minutes === null
                    ? t('node.videoNode.waitingResult')
                    : t('node.videoNode.waitingResultDelayed', { minutes }))}
                />
              ) : t('node.videoNode.empty')}
            </span>
          </button>
        ) : (
          <ResultProblemFace
            face={face}
            failedTitle={t(uploadError.trim() ? 'node.videoNode.uploadFailed' : 'node.videoNode.generationFailed')}
            action={referenceFailure && !uploadError.trim() ? <GenerationReferenceRetry nodeId={id} failure={referenceFailure} /> : null}
          />
        )}
      </div>
      {isGenerating ? (
        <GenerationProgress
          startedAt={startedAt}
          expectedDurationMs={typeof data.generationDurationMs === 'number' ? data.generationDurationMs : DEFAULT_VIDEO_GENERATION_DURATION_MS}
        />
      ) : null}
      <GenerationJobStatus
        state={isGenerating ? jobState : null}
        phase={data.generationJobPhase}
        networkRoute={data.generationNetworkRoute}
      />
      <input
        ref={inputRef}
        type="file"
        accept={VIDEO_ACCEPT}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importFile(file);
          event.target.value = '';
        }}
      />
    </NodeFrame>
  );
});

VideoNode.displayName = 'VideoNode';
