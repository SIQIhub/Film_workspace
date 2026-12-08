import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Film, Play, RotateCw } from 'lucide-react';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { getAssetDisplaySource, persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { useCanvasStore } from '@/stores/canvasStore';
import { getClipFrameLayout, projectClipFaces } from '@/features/clip/domain/clipProject';
import { resolveImageDisplayUrl } from '../../application/imageData';
import type { VideoNodeData } from '../../domain/canvasNodes';
import { CanvasSubtitleOverlay } from './canvas-subtitle-overlay';
import { createDefaultSubtitleStyle, type SrtEntry, type SubtitleHighlight, type SubtitleStyle } from './subtitle-types';
import { usePlaybackFaces } from './usePlaybackFaces';
import { bindCanvasVideoHoverPreview } from './canvas-video-hover-preview';
import { captureVideoPoster, detectVideoAudioTrack, detectVideoAudioTrackFromUrl } from './video-poster';
import { resolveVideoMediaIdentity, updateVideoPlaybackMetadata, type VideoPlaybackMetadata } from './video-preview-lifecycle';
import './video.css';

/** Source VideoNodeContent lifecycle, using the host resolver and existing player shell. */
export function SiqiVideoPreview({ data, title = '视频', nodeId }: { data: VideoNodeData; title?: string; nodeId?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [activeIdentity, setActiveIdentity] = useState<string | null>(null);
  const [retryPlaybackIdentity, setRetryPlaybackIdentity] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [timeMs, setTimeMs] = useState(0);
  const [hydratedPoster, setHydratedPoster] = useState<{ identity: string; source: string } | null>(null);
  const [detectedAudio, setDetectedAudio] = useState<boolean | undefined>();
  const source = data.localVideoUrl || data.videoUrl || '';
  const identity = resolveVideoMediaIdentity(data);
  const active = activeIdentity === identity;
  const poster = useAssetDisplaySource(near ? data.thumbnailUrl || (hydratedPoster?.identity === identity ? hydratedPoster.source : null) : null).url;
  const media = useAssetDisplaySource(near && active ? source : null);
  useEffect(() => {
    if (retryPlaybackIdentity !== identity) return;
    // Re-activate only after the resolver committed a null source, so a failed durable asset is read again.
    setActiveIdentity(identity);
    setRetryPlaybackIdentity(null);
  }, [retryPlaybackIdentity, identity]);
  const url = media.url;
  const entries = Array.isArray(data.subtitleEntries) ? data.subtitleEntries as SrtEntry[] : [];
  const currentSubtitle = entries.find(entry => timeMs >= entry.startMs && timeMs < entry.endMs);
  const highlights = Array.isArray(data.subtitleHighlights) ? data.subtitleHighlights as SubtitleHighlight[] : [];
  const subtitleStyle = { ...createDefaultSubtitleStyle(), ...(data.subtitleStyle && typeof data.subtitleStyle === 'object' ? data.subtitleStyle as Partial<SubtitleStyle> : {}) };
  const faces = usePlaybackFaces(player, url ? identity : '', near && active && !error && Boolean(currentSubtitle) && subtitleStyle.faceSafePlacement !== false);
  const video = player.current;
  const subtitleFaces = faces?.length && video?.videoWidth && video.videoHeight && video.offsetWidth && video.offsetHeight
    ? projectClipFaces(faces, getClipFrameLayout(video.videoWidth, video.videoHeight, video.offsetWidth, video.offsetHeight), video.offsetWidth, video.offsetHeight)
    : undefined;
  const autoPlayAttempted = useRef(false);
  const playback = useRef({ time: 0, paused: true });
  const resume = useRef<{ time: number; paused: boolean } | null>(null);
  const lastUrl = useRef<string | null>(null);
  const metadataCleanup = useRef<(() => void) | undefined>(undefined);
  const metadataPending = useRef<VideoPlaybackMetadata>({ width: 0, height: 0 });
  const posterAttempted = useRef('');
  const reportMetadata = useCallback((metadata: VideoPlaybackMetadata) => {
    metadataCleanup.current?.();
    const patch = Object.fromEntries(Object.entries(metadata).filter(([key, value]) => value !== undefined && (!['width', 'height'].includes(key) || Number(value) > 0)));
    metadataPending.current = { ...metadataPending.current, ...patch };
    metadataCleanup.current = nodeId ? updateVideoPlaybackMetadata(nodeId, identity, metadataPending.current) : undefined;
  }, [nodeId, identity]);
  useEffect(() => () => metadataCleanup.current?.(), [reportMetadata]);
  useLayoutEffect(() => {
    setActiveIdentity(null); setRetryPlaybackIdentity(null); setError(false); setTimeMs(0); setDetectedAudio(undefined);
    autoPlayAttempted.current = false; playback.current = { time: 0, paused: true };
    lastUrl.current = null; resume.current = null;
    metadataPending.current = { width: 0, height: 0 };
  }, [identity]);
  useLayoutEffect(() => {
    if (url && lastUrl.current && lastUrl.current !== url) resume.current = { ...playback.current };
    if (url) lastUrl.current = url;
  }, [url]);
  useEffect(() => {
    const element = box.current;
    if (!element || active || !near || !source) return;
    return bindCanvasVideoHoverPreview(element, async () => resolveImageDisplayUrl(await getAssetDisplaySource(source)));
  }, [active, near, source]);
  useEffect(() => {
    if (!near || !nodeId || !source || data.thumbnailUrl || posterAttempted.current === identity) return;
    const controller = new AbortController();
    let finished = false;
    posterAttempted.current = identity;
    void getAssetDisplaySource(source).then(resolved => captureVideoPoster(resolveImageDisplayUrl(resolved), { signal: controller.signal })).then(async result => {
      if (controller.signal.aborted) return;
      const thumbnailUrl = result.poster ? await persistAssetBlob(result.poster) : undefined;
      if (controller.signal.aborted) return;
      if (thumbnailUrl) setHydratedPoster({ identity, source: thumbnailUrl });
      finished = true;
      reportMetadata({ ...result, durationSeconds: result.durationMs ? result.durationMs / 1000 : undefined, thumbnailUrl });
    }).catch(() => { /* Playback still works when a remote origin denies poster capture. */ });
    return () => { controller.abort(); if (!finished && posterAttempted.current === identity) posterAttempted.current = ''; };
  }, [near, nodeId, source, identity, data.thumbnailUrl, reportMetadata]);
  useEffect(() => {
    const element = player.current;
    if (!element) return;
    // Flow's native drag listener must receive image presses, never control presses.
    const stopControlPress = (event: MouseEvent | PointerEvent) => {
      const rect = element.getBoundingClientRect();
      const scale = element.offsetHeight > 0 ? rect.height / element.offsetHeight : 1;
      if (event.clientY >= rect.bottom - Math.min(rect.height, 48 * scale)) event.stopPropagation();
    };
    element.addEventListener('pointerdown', stopControlPress);
    element.addEventListener('mousedown', stopControlPress);
    return () => {
      element.removeEventListener('pointerdown', stopControlPress);
      element.removeEventListener('mousedown', stopControlPress);
    };
  }, [active, near, url, error]);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      const visible = entries.some(entry => entry.isIntersecting);
      if (!visible) player.current?.pause();
      setNear(visible);
    }, { rootMargin: '160px' });
    observer.observe(element); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!url || !active) return;
    const controller = new AbortController();
    void detectVideoAudioTrackFromUrl(url, controller.signal).then(value => {
      if (!controller.signal.aborted && value !== undefined) setDetectedAudio(value);
    });
    return () => controller.abort();
  }, [url, active]);
  const handleMetadata = (video: HTMLVideoElement) => {
    const hasAudio = detectVideoAudioTrack(video);
    if (hasAudio !== undefined) setDetectedAudio(hasAudio);
    reportMetadata({ width: video.videoWidth, height: video.videoHeight,
      durationSeconds: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined, hasAudio });
    if (resume.current && Number.isFinite(video.duration)) video.currentTime = Math.min(resume.current.time, Math.max(0, video.duration - 0.01));
  };
  const play = () => {
    setError(false); autoPlayAttempted.current = false;
    if (media.error) {
      setActiveIdentity(null);
      setRetryPlaybackIdentity(identity);
    } else setActiveIdentity(identity);
  };
  return <div ref={box} className="relative flex h-full w-full items-center justify-center overflow-hidden" style={{ background: 'var(--canvas-node-bg)' }}>
    {!active || !near ? <>{poster ? <img src={poster} alt={title + ' 静态预览'} className="pointer-events-none h-full w-full select-none object-contain" draggable={false} /> : <Film className="size-7 opacity-35" />}
      <VideoPreviewPlayButton title={title} onPlay={play} /></>
      : error || media.error ? <button className="node-face nodrag" aria-label="重试加载视频" onClick={play}><RotateCw /><span>视频加载失败，点击重试</span></button>
      : url ? <video ref={player} key={identity} src={url} poster={poster || undefined} controls playsInline preload="metadata" draggable={false} className="h-full w-full object-contain"
        muted={detectedAudio === false ? true : undefined}
        onLoadedMetadata={event => handleMetadata(event.currentTarget)}
        onCanPlay={event => {
          handleMetadata(event.currentTarget);
          const shouldResume = resume.current && !resume.current.paused;
          resume.current = null;
          if (!autoPlayAttempted.current || shouldResume) { autoPlayAttempted.current = true; void event.currentTarget.play().catch(() => undefined); }
        }}
        onPlay={() => { playback.current.paused = false; }}
        onPause={() => { playback.current.paused = true; }}
        onTimeUpdate={event => { playback.current.time = event.currentTarget.currentTime; setTimeMs(Math.round(event.currentTarget.currentTime * 1000)); }}
        onError={() => setError(true)} onKeyDown={event => event.stopPropagation()} /> : <span role="status">正在加载视频…</span>}
    {active && near && !error && currentSubtitle?.text && <CanvasSubtitleOverlay text={currentSubtitle.text} highlight={highlights.find(row => row.entryIndex === currentSubtitle.index)} style={subtitleStyle} avoidFaces={subtitleFaces} />}
    {active && near && !error && nodeId && entries.length > 0 && <label className="nodrag absolute right-2 top-2 flex items-center gap-1 rounded bg-black/60 px-2 text-xs text-white">
      <input type="checkbox" checked={subtitleStyle.faceSafePlacement !== false}
        onChange={event => useCanvasStore.getState().updateNodeData(nodeId, { subtitleStyle: { ...subtitleStyle, faceSafePlacement: event.target.checked } })} />
      字幕避脸
    </label>}
  </div>;
}

// Copied from source canvas-node-media-content.tsx:342; shell colors use host tokens.
export function VideoPreviewPlayButton({ title, onPlay }: { title: string; onPlay(): void }) {
  return <button type="button" className="nodrag canvas-video-preview-play absolute left-1/2 top-1/2 z-[var(--node-z-overlay)] grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full backdrop-blur"
    style={{ color: 'var(--canvas-node-text)' }} aria-label={'播放 ' + title} title="播放视频"
    onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onPlay(); }}><Play className="ml-0.5 size-5 fill-current" /></button>;
}

