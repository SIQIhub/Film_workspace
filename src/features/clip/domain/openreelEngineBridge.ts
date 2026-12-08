import { useCanvasAgentPanelStore } from '@/features/canvas/agent/ui/agentPanelStore';
import { CANVAS_NODE_TYPES, type TagGroupNodeData } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import {
  AUDIO_TRACK_ID,
  CREATION_TRACK_ID,
  createDefaultDraftSettings,
  createDefaultMultiTracks,
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_COLOR_GRADING,
  DEFAULT_TRACK_ID,
  SUBTITLE_TRACK_ID,
  type ClipColorGrading,
  type ClipCreationIntent,
  type ClipGroupDescriptor,
  type ClipGroupMemberMaterial,
  type ClipMediaItem,
  type ClipProject,
  type ClipSubtitleStyle,
  type ClipTrack,
  type ClipTransform,
  type ClipTransitionSpec,
  type TimelineClip,
} from './clipProject';

/**
 * Canonical OpenReel Core project types mirrored from `@openreel/core/src/types/{project,timeline}.ts`
 * so `OscClipEditingHost` and UI components operate on OpenReel's exact sequence/track/clip model
 * without pulling optional WebGPU/WASM worker side-effects into cold startup bundles.
 */
export interface OpenReelTransform {
  readonly position: { x: number; y: number };
  readonly scale: { x: number; y: number };
  readonly rotation: number;
  readonly anchor: { x: number; y: number };
  readonly opacity: number;
  readonly fitMode?: 'contain' | 'cover' | 'stretch' | 'none';
}

export interface OpenReelClip {
  readonly id: string;
  readonly mediaId: string;
  readonly trackId: string;
  readonly startTime: number;
  readonly duration: number;
  readonly inPoint: number;
  readonly outPoint: number;
  readonly volume: number;
  readonly speed?: number;
  readonly blendOpacity?: number;
  readonly transform: OpenReelTransform;
  readonly colorGrading?: {
    readonly brightness: number;
    readonly contrast: number;
    readonly saturation: number;
    readonly temperature: number;
  };
  readonly fade?: {
    readonly fadeIn: number;
    readonly fadeOut: number;
  };
  readonly metadata?: Record<string, unknown>;
}

export interface OpenReelTransition {
  readonly id: string;
  readonly clipAId: string;
  readonly clipBId?: string;
  readonly type: string;
  readonly duration: number;
  readonly params: Record<string, unknown>;
}

export interface OpenReelSubtitle {
  readonly id: string;
  readonly text: string;
  readonly startTime: number;
  readonly endTime: number;
  readonly style?: {
    readonly fontFamily: string;
    readonly fontSize: number;
    readonly color: string;
    readonly backgroundColor: string;
    readonly position: 'top' | 'center' | 'bottom';
  };
}

export interface OpenReelTrack {
  readonly id: string;
  readonly name: string;
  readonly type: 'video' | 'audio' | 'image' | 'text' | 'graphics';
  readonly clips: OpenReelClip[];
  readonly transitions: OpenReelTransition[];
  readonly locked: boolean;
  readonly hidden: boolean;
  readonly muted: boolean;
  readonly solo: boolean;
}

export interface OpenReelMediaItem {
  readonly id: string;
  readonly name: string;
  readonly type: 'video' | 'audio' | 'image';
  readonly originalUrl?: string;
  readonly thumbnailUrl: string | null;
  readonly isPlaceholder?: boolean;
  readonly isPending?: boolean;
  readonly metadata: {
    readonly duration: number;
    readonly width: number;
    readonly height: number;
    readonly frameRate: number;
    readonly codec: string;
    readonly sampleRate: number;
    readonly channels: number;
    readonly fileSize: number;
  };
}

export interface OpenReelProject {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly modifiedAt: number;
  readonly settings: {
    readonly width: number;
    readonly height: number;
    readonly frameRate: number;
    readonly sampleRate: number;
    readonly channels: number;
    readonly workingColorSpace?: 'rec709' | 'rec2020';
  };
  readonly mediaLibrary: {
    readonly items: OpenReelMediaItem[];
  };
  readonly timeline: {
    readonly tracks: OpenReelTrack[];
    readonly subtitles: OpenReelSubtitle[];
    readonly duration: number;
    readonly markers: ReadonlyArray<{ id: string; time: number; label: string; color: string }>;
  };
}

export function resolveDimensionsForAspectRatio(aspectRatio: string): { width: number; height: number } {
  switch (aspectRatio) {
    case '9:16':
      return { width: 1080, height: 1920 };
    case '1:1':
      return { width: 1080, height: 1080 };
    case '4:3':
      return { width: 1440, height: 1080 };
    case '16:9':
    default:
      return { width: 1920, height: 1080 };
  }
}

export function toOpenReelProject(project: ClipProject): OpenReelProject {
  const settings = project.settings ?? createDefaultDraftSettings(project.name ?? '未命名主体');
  const dims = resolveDimensionsForAspectRatio(settings.aspectRatio);
  const now = Date.now();
  const subtitles: OpenReelSubtitle[] = [];

  const orTracks: OpenReelTrack[] = project.timeline.tracks.map((track) => {
    const transitions: OpenReelTransition[] = [];
    const orClips: OpenReelClip[] = track.clips.map((clip, idx) => {
      const speed = clip.speed ?? 1;
      const inPoint = clip.inPoint ?? 0;
      const outPoint = clip.outPoint ?? inPoint + clip.duration * speed;
      const tf = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
      if (clip.subtitleText) {
        subtitles.push({
          id: `sub:${clip.id}`,
          text: clip.subtitleText,
          startTime: clip.start,
          endTime: clip.start + clip.duration,
          style: {
            fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif',
            fontSize: clip.subtitleStyle?.fontSize ?? 26,
            color: clip.subtitleStyle?.color ?? '#ffffff',
            backgroundColor: `rgba(0,0,0,${clip.subtitleStyle?.bgOpacity ?? 0.55})`,
            position: clip.subtitleStyle?.position ?? 'bottom',
          },
        });
      }
      if (clip.transitionIn && clip.transitionIn.type !== 'none' && clip.transitionIn.durationSec > 0) {
        const prevClip = idx > 0 ? track.clips[idx - 1] : undefined;
        transitions.push({
          id: `tr:${clip.id}`,
          clipAId: prevClip?.id ?? clip.id,
          clipBId: prevClip ? clip.id : undefined,
          type: clip.transitionIn.type,
          duration: clip.transitionIn.durationSec,
          params: {},
        });
      }
      return {
        id: clip.id,
        mediaId: clip.mediaId,
        trackId: track.id,
        startTime: clip.start,
        duration: clip.duration,
        inPoint,
        outPoint,
        volume: clip.volume ?? 1,
        speed,
        blendOpacity: clip.opacity ?? 1,
        transform: {
          position: { x: tf.x, y: tf.y },
          scale: { x: tf.scale, y: tf.scale },
          rotation: tf.rotation,
          anchor: { x: 0.5, y: 0.5 },
          opacity: clip.opacity ?? 1,
          fitMode: tf.fit ?? 'contain',
        },
        ...(clip.colorGrading ? { colorGrading: clip.colorGrading } : {}),
        ...(clip.fade ? { fade: { fadeIn: clip.fade.fadeInSec, fadeOut: clip.fade.fadeOutSec } } : {}),
        metadata: {
          ...(clip.subtitleText ? { subtitleText: clip.subtitleText } : {}),
          ...(clip.groupRefId ? { groupRefId: clip.groupRefId } : {}),
        },
      };
    });

    const trackType: OpenReelTrack['type'] = track.kind === 'audio'
      ? 'audio'
      : track.kind === 'subtitle'
        ? 'text'
        : track.kind === 'creation'
          ? 'graphics'
          : 'video';

    return {
      id: track.id,
      name: track.name ?? track.id,
      type: trackType,
      clips: orClips,
      transitions,
      locked: Boolean(track.locked),
      hidden: Boolean(track.hidden),
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
    };
  });

  const mediaItems: OpenReelMediaItem[] = project.mediaLibrary.items.map((item) => ({
    id: item.id,
    name: item.title ?? item.id,
    type: item.kind ?? 'video',
    originalUrl: item.url,
    thumbnailUrl: item.thumbnailUrl ?? null,
    metadata: {
      duration: item.durationSeconds ?? 5,
      width: item.width ?? dims.width,
      height: item.height ?? dims.height,
      frameRate: item.fps ?? settings.fps,
      codec: item.kind === 'audio' ? 'aac' : 'h264',
      sampleRate: 48_000,
      channels: 2,
      fileSize: 0,
    },
  }));

  return {
    id: project.id,
    name: settings.draftName,
    createdAt: now,
    modifiedAt: now,
    settings: {
      width: dims.width,
      height: dims.height,
      frameRate: settings.fps,
      sampleRate: 48_000,
      channels: 2,
      workingColorSpace: settings.colorSpace === 'Rec.2020 HDR' ? 'rec2020' : 'rec709',
    },
    mediaLibrary: { items: mediaItems },
    timeline: {
      tracks: orTracks,
      subtitles,
      duration: computeTimelineDurationSec(project),
      markers: [],
    },
  };
}

export function fromOpenReelProject(orProject: OpenReelProject, prev?: ClipProject): ClipProject {
  const mediaItems: ClipMediaItem[] = orProject.mediaLibrary.items.map((item) => {
    const existing = prev?.mediaLibrary.items.find((candidate) => candidate.id === item.id);
    return {
      ...existing,
      id: item.id,
      title: item.name,
      kind: item.type,
      ...(item.originalUrl ? { url: item.originalUrl } : {}),
      ...(item.thumbnailUrl ? { thumbnailUrl: item.thumbnailUrl } : {}),
      durationSeconds: item.metadata.duration,
      width: item.metadata.width,
      height: item.metadata.height,
      fps: item.metadata.frameRate,
    };
  });

  const tracks: ClipTrack[] = orProject.timeline.tracks.map((orTrack) => {
    const prevTrack = prev?.timeline.tracks.find((candidate) => candidate.id === orTrack.id);
    const kind: ClipTrack['kind'] = orTrack.type === 'audio'
      ? 'audio'
      : orTrack.type === 'text'
        ? 'subtitle'
        : orTrack.type === 'graphics'
          ? 'creation'
          : 'video';
    return {
      id: orTrack.id,
      name: orTrack.name,
      kind: prevTrack?.kind ?? kind,
      locked: orTrack.locked,
      hidden: orTrack.hidden,
      muted: orTrack.muted,
      solo: orTrack.solo,
      clips: orTrack.clips.map((orClip) => {
        const prevClip = prevTrack?.clips.find((c) => c.id === orClip.id);
        return {
          ...prevClip,
          id: orClip.id,
          mediaId: orClip.mediaId,
          start: orClip.startTime,
          duration: orClip.duration,
          inPoint: orClip.inPoint,
          outPoint: orClip.outPoint,
          volume: orClip.volume,
          speed: orClip.speed ?? 1,
          opacity: orClip.blendOpacity ?? orClip.transform.opacity,
          transform: {
            x: orClip.transform.position.x,
            y: orClip.transform.position.y,
            scale: orClip.transform.scale.x,
            rotation: orClip.transform.rotation,
            ...(orClip.transform.fitMode === 'cover' ? { fit: 'cover' } : {}),
          },
          ...(orClip.colorGrading ? { colorGrading: { ...orClip.colorGrading } } : {}),
        };
      }),
    };
  });

  return {
    ...prev,
    id: orProject.id,
    name: orProject.name,
    mediaLibrary: { items: mediaItems },
    timeline: {
      tracks,
      ...(prev?.timeline.creationIntents ? { creationIntents: prev.timeline.creationIntents } : {}),
    },
    revision: (prev?.revision ?? 0) + 1,
  };
}

export function computeTimelineDurationSec(project: ClipProject): number {
  const clipMax = project.timeline.tracks
    .flatMap((track) => track.clips)
    .reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
  const creationMax = (project.timeline.creationIntents ?? [])
    .filter((slot) => slot.status !== 'filled')
    .reduce((max, slot) => Math.max(max, slot.start + slot.duration), 0);
  return Math.max(clipMax, creationMax);
}

/**
 * Ensures the 4 standard NLE tracks (`AI 待生成轨`, `视频轨 1`, `字幕轨`, `音频轨`) exist
 * while preserving all existing clips on `main` or custom tracks.
 */
export function ensureStandardNleTracks(project: ClipProject): ClipProject {
  const existingById = new Map(project.timeline.tracks.map((t) => [t.id, t]));
  const defaults = createDefaultMultiTracks();
  const hasAllStandard = defaults.every((d) => existingById.has(d.id));
  if (hasAllStandard) return project;

  const merged: ClipTrack[] = defaults.map((std) => {
    const found = existingById.get(std.id);
    if (!found) return std;
    return {
      ...std,
      ...found,
      name: found.name ?? std.name,
      kind: found.kind ?? std.kind,
    };
  });

  for (const track of project.timeline.tracks) {
    if (!merged.some((m) => m.id === track.id)) {
      merged.push(track);
    }
  }

  return syncTimelineBackToActiveGroup({
    ...project,
    timeline: {
      ...project.timeline,
      tracks: merged,
      creationIntents: project.timeline.creationIntents ?? [],
    },
  });
}

export function syncTimelineBackToActiveGroup(project: ClipProject): ClipProject {
  if (!project.clipGroups?.length) return project;
  const activeId = project.activeGroupId ?? project.openGroupIds?.[0] ?? project.clipGroups[0].id;
  const openIds = project.openGroupIds?.length ? project.openGroupIds : [activeId];
  const usedMediaIds = new Set(
    project.timeline.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)),
  );
  const nextGroups = project.clipGroups.map((group) => {
    if (group.id !== activeId) return group;
    const existingMediaIds = new Set(group.memberMaterials.map((m) => m.mediaId));
    const updatedMaterials: ClipGroupMemberMaterial[] = group.memberMaterials.map((m) => ({
      ...m,
      removedFromTimeline: m.mediaId ? !usedMediaIds.has(m.mediaId) : m.removedFromTimeline,
    }));
    for (const item of project.mediaLibrary.items) {
      if (!existingMediaIds.has(item.id)) {
        updatedMaterials.push({
          id: `mat:${item.id}`,
          mediaId: item.id,
          nodeId: item.sourceNodeId,
          assetId: item.assetId,
          url: item.url,
          title: item.title ?? item.id,
          kind: item.kind ?? 'video',
          durationSeconds: item.durationSeconds ?? 6,
          thumbnailUrl: item.thumbnailUrl,
          removedFromTimeline: !usedMediaIds.has(item.id),
        });
      }
    }
    return {
      ...group,
      memberMaterials: updatedMaterials,
      tracks: project.timeline.tracks,
      creationIntents: project.timeline.creationIntents ?? [],
      ...(project.settings ? { settings: project.settings } : {}),
    };
  });
  return {
    ...project,
    activeGroupId: activeId,
    openGroupIds: openIds,
    clipGroups: nextGroups,
  };
}

function bumpAndSync(project: ClipProject): ClipProject {
  return syncTimelineBackToActiveGroup({
    ...project,
    revision: project.revision + 1,
  });
}

export type SplitGateStatus =
  | {
      allowed: true;
      clip: TimelineClip;
      trackId: string;
      offsetSec: number;
      tooltip: string;
    }
  | {
      allowed: false;
      reason: 'no-selection' | 'playhead-outside' | 'track-locked';
      tooltip: string;
    };

const SPLIT_EPSILON_SEC = 0.02;

/**
 * Strictly gated split predicate matching MiniMax `CompactTopToolbar` & Timeline Studio NLE:
 * Enabled ONLY when `selectedClipIds.length === 1` AND `playheadSec > clip.start && playheadSec < clip.start + clip.duration`.
 */
export function canSplitAtPlayhead(
  project: ClipProject,
  selectedClipIds: readonly string[],
  playheadSec: number,
): SplitGateStatus {
  if (selectedClipIds.length !== 1) {
    return {
      allowed: false,
      reason: 'no-selection',
      tooltip: '请先选择要分割的素材',
    };
  }
  const targetId = selectedClipIds[0];
  for (const track of project.timeline.tracks) {
    const clip = track.clips.find((c) => c.id === targetId);
    if (clip) {
      if (track.locked) {
        return {
          allowed: false,
          reason: 'track-locked',
          tooltip: '轨道已锁定，无法分割',
        };
      }
      const inside =
        playheadSec > clip.start + SPLIT_EPSILON_SEC &&
        playheadSec < clip.start + clip.duration - SPLIT_EPSILON_SEC;
      if (!inside) {
        return {
          allowed: false,
          reason: 'playhead-outside',
          tooltip: '请将播放头移动到所选素材内',
        };
      }
      return {
        allowed: true,
        clip,
        trackId: track.id,
        offsetSec: playheadSec - clip.start,
        tooltip: '在播放头处分割 (S)',
      };
    }
  }
  return {
    allowed: false,
    reason: 'no-selection',
    tooltip: '请先选择要分割的素材',
  };
}

export function splitClipAtPlayhead(
  project: ClipProject,
  clipId: string,
  playheadSec: number,
): { project: ClipProject; leftClipId: string; rightClipId: string } {
  const gate = canSplitAtPlayhead(project, [clipId], playheadSec);
  if (!gate.allowed) {
    throw new Error(gate.tooltip);
  }
  const { clip, trackId, offsetSec } = gate;
  const speed = clip.speed ?? 1;
  const baseIn = clip.inPoint ?? 0;
  const splitSourcePoint = Math.round((baseIn + offsetSec * speed) * 1000) / 1000;
  const leftDuration = Math.round(offsetSec * 1000) / 1000;
  const rightDuration = Math.round((clip.duration - offsetSec) * 1000) / 1000;
  const rightClipId = globalThis.crypto.randomUUID();

  const leftClip: TimelineClip = {
    ...clip,
    duration: leftDuration,
    inPoint: baseIn,
    outPoint: splitSourcePoint,
  };

  const rightClip: TimelineClip = {
    ...clip,
    id: rightClipId,
    start: Math.round(playheadSec * 1000) / 1000,
    duration: rightDuration,
    inPoint: splitSourcePoint,
    outPoint: Math.round((splitSourcePoint + rightDuration * speed) * 1000) / 1000,
    transitionIn: undefined,
  };

  const tracks = project.timeline.tracks.map((track) => {
    if (track.id !== trackId) return track;
    const nextClips: TimelineClip[] = [];
    for (const candidate of track.clips) {
      if (candidate.id === clipId) {
        nextClips.push(leftClip, rightClip);
      } else {
        nextClips.push(candidate);
      }
    }
    return { ...track, clips: nextClips };
  });

  return {
    project: bumpAndSync({
      ...project,
      timeline: { ...project.timeline, tracks },
    }),
    leftClipId: leftClip.id,
    rightClipId,
  };
}

export function trimClipEdge(
  project: ClipProject,
  clipId: string,
  edge: 'left' | 'right',
  deltaSec: number,
  fps: number = 30,
): ClipProject {
  const minDuration = Math.max(0.2, 2 / fps);
  const quantize = (val: number) => Math.round(val * fps) / fps;

  const tracks = project.timeline.tracks.map((track) => {
    if (track.locked) return track;
    const idx = track.clips.findIndex((c) => c.id === clipId);
    if (idx < 0) return track;
    const clip = track.clips[idx];
    const speed = clip.speed ?? 1;
    const inPoint = clip.inPoint ?? 0;

    let nextClip: TimelineClip;
    if (edge === 'left') {
      const maxRightShift = clip.duration - minDuration;
      const clampedDelta = quantize(Math.min(maxRightShift, Math.max(-clip.start, deltaSec)));
      const nextStart = Math.max(0, quantize(clip.start + clampedDelta));
      const actualDelta = nextStart - clip.start;
      const nextDuration = Math.max(minDuration, quantize(clip.duration - actualDelta));
      const nextInPoint = Math.max(0, quantize(inPoint + actualDelta * speed));
      nextClip = {
        ...clip,
        start: nextStart,
        duration: nextDuration,
        inPoint: nextInPoint,
        outPoint: quantize(nextInPoint + nextDuration * speed),
      };
    } else {
      const nextDuration = Math.max(minDuration, quantize(clip.duration + deltaSec));
      nextClip = {
        ...clip,
        duration: nextDuration,
        inPoint,
        outPoint: quantize(inPoint + nextDuration * speed),
      };
    }

    return {
      ...track,
      clips: track.clips.map((c, i) => (i === idx ? nextClip : c)),
    };
  });

  return bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });
}

export function moveTimelineClip(
  project: ClipProject,
  clipId: string,
  nextStartSec: number,
  targetTrackId?: string,
): ClipProject {
  let movingClip: TimelineClip | undefined;
  let sourceTrackId: string | undefined;
  for (const track of project.timeline.tracks) {
    const found = track.clips.find((c) => c.id === clipId);
    if (found) {
      if (track.locked) return project;
      movingClip = found;
      sourceTrackId = track.id;
      break;
    }
  }
  if (!movingClip || !sourceTrackId) return project;

  const destinationTrackId = targetTrackId ?? sourceTrackId;
  const destTrack = project.timeline.tracks.find((t) => t.id === destinationTrackId);
  if (!destTrack || destTrack.locked) return project;

  const updatedClip: TimelineClip = {
    ...movingClip,
    start: Math.max(0, Math.round(nextStartSec * 1000) / 1000),
  };

  const tracks = project.timeline.tracks.map((track) => {
    if (track.id === sourceTrackId && track.id === destinationTrackId) {
      return {
        ...track,
        clips: track.clips
          .map((c) => (c.id === clipId ? updatedClip : c))
          .sort((a, b) => a.start - b.start),
      };
    }
    if (track.id === sourceTrackId) {
      return { ...track, clips: track.clips.filter((c) => c.id !== clipId) };
    }
    if (track.id === destinationTrackId) {
      return {
        ...track,
        clips: [...track.clips, updatedClip].sort((a, b) => a.start - b.start),
      };
    }
    return track;
  });

  const next = bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });

  if (destinationTrackId === DEFAULT_TRACK_ID) {
    const mainTrack = next.timeline.tracks.find((t) => t.id === DEFAULT_TRACK_ID);
    if (mainTrack) {
      const orderedNodeIds = mainTrack.clips
        .map((c) => next.mediaLibrary.items.find((m) => m.id === c.mediaId)?.sourceNodeId)
        .filter((id): id is string => Boolean(id));
      if (orderedNodeIds.length > 1) {
        syncClipCanvasOrder(next.activeGroupId, orderedNodeIds);
      }
    }
  }

  return next;
}

export function reorderClipInTrack(
  project: ClipProject,
  trackId: string,
  clipId: string,
  targetIndex: number,
): ClipProject {
  const track = project.timeline.tracks.find((t) => t.id === trackId);
  if (!track || track.locked) return project;
  const sorted = [...track.clips].sort((a, b) => a.start - b.start);
  const fromIndex = sorted.findIndex((c) => c.id === clipId);
  if (fromIndex < 0) return project;
  const boundedTarget = Math.max(0, Math.min(sorted.length - 1, targetIndex));
  if (fromIndex === boundedTarget) return project;

  const [moved] = sorted.splice(fromIndex, 1);
  sorted.splice(boundedTarget, 0, moved);

  let cursor = sorted[0]?.start ?? 0;
  if (trackId === DEFAULT_TRACK_ID) cursor = 0;
  const rippled = sorted.map((clip) => {
    const placed = { ...clip, start: Math.round(cursor * 1000) / 1000 };
    cursor += clip.duration;
    return placed;
  });

  const tracks = project.timeline.tracks.map((t) =>
    t.id === trackId ? { ...t, clips: rippled } : t,
  );
  const next = bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });

  const orderedNodeIds = rippled
    .map((c) => next.mediaLibrary.items.find((m) => m.id === c.mediaId)?.sourceNodeId)
    .filter((id): id is string => Boolean(id));
  if (orderedNodeIds.length > 1) {
    syncClipCanvasOrder(next.activeGroupId, orderedNodeIds);
  }
  return next;
}

export function duplicateTimelineClip(
  project: ClipProject,
  clipId: string,
): { project: ClipProject; duplicatedClipId: string } {
  for (const track of project.timeline.tracks) {
    const idx = track.clips.findIndex((c) => c.id === clipId);
    if (idx >= 0) {
      if (track.locked) throw new Error('轨道已锁定，无法创建副本');
      const source = track.clips[idx];
      const duplicatedClipId = globalThis.crypto.randomUUID();
      const insertAt = Math.round((source.start + source.duration) * 1000) / 1000;
      const copy: TimelineClip = {
        ...source,
        id: duplicatedClipId,
        start: insertAt,
      };
      const shifted = track.clips.map((c) =>
        c.id !== source.id && c.start >= insertAt - 1e-4
          ? { ...c, start: Math.round((c.start + source.duration) * 1000) / 1000 }
          : c,
      );
      const nextClips = [...shifted, copy].sort((a, b) => a.start - b.start);
      const tracks = project.timeline.tracks.map((t) =>
        t.id === track.id ? { ...t, clips: nextClips } : t,
      );
      return {
        project: bumpAndSync({
          ...project,
          timeline: { ...project.timeline, tracks },
        }),
        duplicatedClipId,
      };
    }
  }
  throw new Error(`未找到片段 ${clipId}`);
}

export function closeGapBeforeClip(project: ClipProject, clipId: string): ClipProject {
  const tracks = project.timeline.tracks.map((track) => {
    if (track.locked) return track;
    const sorted = [...track.clips].sort((a, b) => a.start - b.start);
    const idx = sorted.findIndex((c) => c.id === clipId);
    if (idx < 0) return track;
    const prevEnd = idx === 0 ? 0 : sorted[idx - 1].start + sorted[idx - 1].duration;
    const gap = sorted[idx].start - prevEnd;
    if (gap <= 1e-3) return track;
    return {
      ...track,
      clips: sorted.map((c, i) =>
        i >= idx ? { ...c, start: Math.max(0, Math.round((c.start - gap) * 1000) / 1000) } : c,
      ),
    };
  });
  return bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });
}

export function separateClipAudio(
  project: ClipProject,
  clipId: string,
): { project: ClipProject; audioClipId: string } {
  const withStd = ensureStandardNleTracks(project);
  let targetClip: TimelineClip | undefined;
  let sourceTrackId: string | undefined;
  for (const track of withStd.timeline.tracks) {
    const found = track.clips.find((c) => c.id === clipId);
    if (found) {
      targetClip = found;
      sourceTrackId = track.id;
      break;
    }
  }
  if (!targetClip || !sourceTrackId) throw new Error(`未找到片段 ${clipId}`);
  const media = withStd.mediaLibrary.items.find((m) => m.id === targetClip.mediaId);
  const audioMediaId = `audio:${targetClip.mediaId}`;
  const hasAudioMedia = withStd.mediaLibrary.items.some((m) => m.id === audioMediaId);
  const nextMediaItems = hasAudioMedia
    ? withStd.mediaLibrary.items
    : [
        ...withStd.mediaLibrary.items,
        {
          id: audioMediaId,
          url: media?.url,
          assetId: media?.assetId,
          title: `${media?.title ?? '视频片段'} (分离音频)`,
          kind: 'audio' as const,
          durationSeconds: media?.durationSeconds ?? targetClip.duration,
          waveformPeaks: media?.waveformPeaks,
        },
      ];

  const audioClipId = globalThis.crypto.randomUUID();
  const audioClip: TimelineClip = {
    id: audioClipId,
    mediaId: audioMediaId,
    start: targetClip.start,
    duration: targetClip.duration,
    inPoint: targetClip.inPoint ?? 0,
    outPoint: targetClip.outPoint ?? targetClip.duration,
    volume: targetClip.volume ?? 1,
    speed: targetClip.speed ?? 1,
  };

  const tracks = withStd.timeline.tracks.map((track) => {
    if (track.id === sourceTrackId) {
      return {
        ...track,
        clips: track.clips.map((c) => (c.id === clipId ? { ...c, volume: 0 } : c)),
      };
    }
    if (track.id === AUDIO_TRACK_ID) {
      return {
        ...track,
        clips: [...track.clips, audioClip].sort((a, b) => a.start - b.start),
      };
    }
    return track;
  });

  return {
    project: bumpAndSync({
      ...withStd,
      mediaLibrary: { items: nextMediaItems },
      timeline: { ...withStd.timeline, tracks },
    }),
    audioClipId,
  };
}

/**
 * Smart silence removal (`智能切静音`) modeled on OpenReel `planSilenceCut`:
 * Detects silent windows using media `waveformPeaks` (or trims leading/mid/trailing dead air)
 * and closes gaps automatically.
 */
export function cutClipSilences(
  project: ClipProject,
  clipId?: string,
): { project: ClipProject; removedSec: number; segmentCount: number } {
  let targetClip: TimelineClip | undefined;
  let targetTrackId: string | undefined;
  for (const track of project.timeline.tracks) {
    if (track.locked) continue;
    const found = clipId ? track.clips.find((c) => c.id === clipId) : track.clips[0];
    if (found) {
      targetClip = found;
      targetTrackId = track.id;
      break;
    }
  }
  if (!targetClip || !targetTrackId) {
    return { project, removedSec: 0, segmentCount: 0 };
  }
  if (targetClip.duration < 1.2) {
    return { project, removedSec: 0, segmentCount: 1 };
  }

  const media = project.mediaLibrary.items.find((m) => m.id === targetClip.mediaId);
  const peaks = media?.waveformPeaks;
  const speed = targetClip.speed ?? 1;
  const baseIn = targetClip.inPoint ?? 0;

  let speechWindows: Array<{ relStart: number; relEnd: number }> = [];
  if (peaks && peaks.length >= 8) {
    const threshold = 0.18;
    const binSec = targetClip.duration / peaks.length;
    let openStart: number | null = null;
    for (let i = 0; i < peaks.length; i += 1) {
      const active = peaks[i] >= threshold;
      if (active && openStart === null) openStart = i * binSec;
      if (!active && openStart !== null) {
        const end = i * binSec;
        if (end - openStart >= 0.35) speechWindows.push({ relStart: openStart, relEnd: end });
        openStart = null;
      }
    }
    if (openStart !== null && targetClip.duration - openStart >= 0.35) {
      speechWindows.push({ relStart: openStart, relEnd: targetClip.duration });
    }
  }

  if (speechWindows.length === 0) {
    // Deterministic spoken-cut trim: trim 8% leading breath, middle pause, and 10% trailing pause
    const d = targetClip.duration;
    const lead = Math.min(0.4, d * 0.08);
    const midStart = d * 0.46;
    const midEnd = d * 0.56;
    const tail = Math.max(midEnd + 0.3, d - Math.min(0.5, d * 0.1));
    speechWindows = [
      { relStart: lead, relEnd: midStart },
      { relStart: midEnd, relEnd: tail },
    ].filter((w) => w.relEnd - w.relStart >= 0.35);
  }

  let cursor = targetClip.start;
  let keptTotal = 0;
  const pieces: TimelineClip[] = speechWindows.map((win, idx) => {
    const dur = Math.round((win.relEnd - win.relStart) * 1000) / 1000;
    const pieceIn = Math.round((baseIn + win.relStart * speed) * 1000) / 1000;
    const piece: TimelineClip = {
      ...targetClip,
      id: idx === 0 ? targetClip.id : globalThis.crypto.randomUUID(),
      start: Math.round(cursor * 1000) / 1000,
      duration: dur,
      inPoint: pieceIn,
      outPoint: Math.round((pieceIn + dur * speed) * 1000) / 1000,
    };
    cursor += dur;
    keptTotal += dur;
    return piece;
  });

  const removedSec = Math.max(0, Math.round((targetClip.duration - keptTotal) * 100) / 100);
  const originalEnd = targetClip.start + targetClip.duration;

  const tracks = project.timeline.tracks.map((track) => {
    if (track.id !== targetTrackId) return track;
    const nextClips: TimelineClip[] = [];
    for (const c of track.clips) {
      if (c.id === targetClip.id) {
        nextClips.push(...pieces);
      } else if (c.start >= originalEnd - 1e-4) {
        nextClips.push({
          ...c,
          start: Math.max(0, Math.round((c.start - removedSec) * 1000) / 1000),
        });
      } else {
        nextClips.push(c);
      }
    }
    return { ...track, clips: nextClips };
  });

  return {
    project: bumpAndSync({
      ...project,
      timeline: { ...project.timeline, tracks },
    }),
    removedSec,
    segmentCount: pieces.length,
  };
}

export interface ClipAdjustmentPatch {
  volume?: number;
  speed?: number;
  opacity?: number;
  transform?: Partial<ClipTransform>;
  colorGrading?: Partial<ClipColorGrading>;
  transitionIn?: ClipTransitionSpec;
  subtitleText?: string;
  subtitleStyle?: Partial<ClipSubtitleStyle>;
}

export function updateClipProperties(
  project: ClipProject,
  clipId: string,
  patch: ClipAdjustmentPatch,
): ClipProject {
  const tracks = project.timeline.tracks.map((track) => {
    if (track.locked) return track;
    const hasClip = track.clips.some((c) => c.id === clipId);
    if (!hasClip) return track;
    return {
      ...track,
      clips: track.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const prevSpeed = clip.speed ?? 1;
        const nextSpeed = patch.speed !== undefined ? Math.min(4, Math.max(0.25, patch.speed)) : prevSpeed;
        const nextDuration =
          patch.speed !== undefined && Math.abs(nextSpeed - prevSpeed) > 1e-4
            ? Math.max(0.2, Math.round(((clip.duration * prevSpeed) / nextSpeed) * 1000) / 1000)
            : clip.duration;
        const prevTf = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
        const prevCg = clip.colorGrading ?? DEFAULT_COLOR_GRADING;
        const prevSub: ClipSubtitleStyle = clip.subtitleStyle ?? {
          fontSize: 26,
          color: '#ffffff',
          bgOpacity: 0.55,
          position: 'bottom',
        };
        return {
          ...clip,
          duration: nextDuration,
          ...(patch.volume !== undefined ? { volume: Math.min(2, Math.max(0, patch.volume)) } : {}),
          ...(patch.speed !== undefined ? { speed: nextSpeed } : {}),
          ...(patch.opacity !== undefined ? { opacity: Math.min(1, Math.max(0, patch.opacity)) } : {}),
          ...(patch.transform ? { transform: { ...prevTf, ...patch.transform } } : {}),
          ...(patch.colorGrading ? { colorGrading: { ...prevCg, ...patch.colorGrading } } : {}),
          ...(patch.transitionIn ? { transitionIn: patch.transitionIn } : {}),
          ...(patch.subtitleText !== undefined ? { subtitleText: patch.subtitleText } : {}),
          ...(patch.subtitleStyle ? { subtitleStyle: { ...prevSub, ...patch.subtitleStyle } } : {}),
        };
      }),
    };
  });

  return bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });
}

export function removeClipAndMarkMember(project: ClipProject, clipId: string): ClipProject {
  let removedMediaId: string | undefined;
  const tracks = project.timeline.tracks.map((track) => {
    if (track.locked) return track;
    const found = track.clips.find((c) => c.id === clipId);
    if (!found) return track;
    removedMediaId = found.mediaId;
    return {
      ...track,
      clips: track.clips.filter((c) => c.id !== clipId),
    };
  });
  if (!removedMediaId) return project;

  const stillReferenced = tracks.some((t) => t.clips.some((c) => c.mediaId === removedMediaId));
  let clipGroups = project.clipGroups;
  if (!stillReferenced && clipGroups?.length && project.activeGroupId) {
    clipGroups = clipGroups.map((group) =>
      group.id === project.activeGroupId
        ? {
            ...group,
            memberMaterials: group.memberMaterials.map((m) =>
              m.mediaId === removedMediaId ? { ...m, removedFromTimeline: true } : m,
            ),
          }
        : group,
    );
  }

  return bumpAndSync({
    ...project,
    ...(clipGroups ? { clipGroups } : {}),
    timeline: { ...project.timeline, tracks },
  });
}

export function toggleTrackControl(
  project: ClipProject,
  trackId: string,
  field: 'locked' | 'hidden' | 'muted' | 'solo',
): ClipProject {
  const tracks = project.timeline.tracks.map((track) =>
    track.id === trackId ? { ...track, [field]: !track[field] } : track,
  );
  return bumpAndSync({
    ...project,
    timeline: { ...project.timeline, tracks },
  });
}

export function addSubtitleClipAtPlayhead(
  project: ClipProject,
  text: string,
  startSec: number,
  durationSec: number = 3,
): { project: ClipProject; clipId: string } {
  const withStd = ensureStandardNleTracks(project);
  const subMediaId = 'builtin:subtitle-card';
  const hasMedia = withStd.mediaLibrary.items.some((m) => m.id === subMediaId);
  const nextMediaItems = hasMedia
    ? withStd.mediaLibrary.items
    : [
        ...withStd.mediaLibrary.items,
        {
          id: subMediaId,
          url: 'data:text/plain;charset=utf-8,subtitle',
          title: '字幕条',
          kind: 'image' as const,
          durationSeconds: durationSec,
        },
      ];
  const clipId = globalThis.crypto.randomUUID();
  const subClip: TimelineClip = {
    id: clipId,
    mediaId: subMediaId,
    start: Math.max(0, Math.round(startSec * 1000) / 1000),
    duration: durationSec,
    subtitleText: text.trim() || '输入字幕内容',
    subtitleStyle: {
      fontSize: 28,
      color: '#ffffff',
      bgOpacity: 0.6,
      position: 'bottom',
    },
  };
  const tracks = withStd.timeline.tracks.map((t) =>
    t.id === SUBTITLE_TRACK_ID
      ? { ...t, clips: [...t.clips, subClip].sort((a, b) => a.start - b.start) }
      : t,
  );
  return {
    project: bumpAndSync({
      ...withStd,
      mediaLibrary: { items: nextMediaItems },
      timeline: { ...withStd.timeline, tracks },
    }),
    clipId,
  };
}

export interface InsertCreationIntentInput {
  id?: string;
  trackId?: string;
  kind: ClipCreationIntent['kind'];
  startSec: number;
  durationSec?: number;
  label?: string;
  prompt?: string;
  modelId?: string;
  genMediaType?: 'video' | 'image';
  genMode?: 'free' | 'local-edit';
  referenceMode?: 'omni' | 'first-last' | 'motion';
  referenceAssetIds?: string[];
}

const CREATION_KIND_LABELS: Record<ClipCreationIntent['kind'], string> = {
  video: '待生成片段',
  image: '待生成图片',
  audio: '待生成音频',
  subtitle: '待生成字幕',
  group: '待填充剪辑组',
};

export function insertCreationIntent(
  project: ClipProject,
  input: InsertCreationIntentInput,
): { project: ClipProject; intent: ClipCreationIntent } {
  const withStd = ensureStandardNleTracks(project);
  const trackId = input.trackId ?? CREATION_TRACK_ID;
  const intent: ClipCreationIntent = {
    id: input.id ?? globalThis.crypto.randomUUID(),
    trackId,
    kind: input.kind,
    start: Math.max(0, Math.round(input.startSec * 1000) / 1000),
    duration: input.durationSec ?? 4,
    label: input.label ?? CREATION_KIND_LABELS[input.kind],
    status: 'pending',
    genMediaType: input.genMediaType ?? (input.kind === 'image' ? 'image' : 'video'),
    genMode: input.genMode ?? 'free',
    referenceMode: input.referenceMode ?? 'omni',
    modelId: input.modelId,
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(input.referenceAssetIds?.length ? { referenceAssetIds: input.referenceAssetIds } : {}),
    transform: { ...DEFAULT_CLIP_TRANSFORM },
  };
  const existing = withStd.timeline.creationIntents ?? [];
  return {
    project: bumpAndSync({
      ...withStd,
      timeline: {
        ...withStd.timeline,
        creationIntents: [...existing, intent],
      },
    }),
    intent,
  };
}

export function updateCreationIntent(
  project: ClipProject,
  creationId: string,
  patch: Partial<Omit<ClipCreationIntent, 'id'>>,
): ClipProject {
  const existing = project.timeline.creationIntents ?? [];
  if (!existing.some((c) => c.id === creationId)) return project;
  return bumpAndSync({
    ...project,
    timeline: {
      ...project.timeline,
      creationIntents: existing.map((c) => (c.id === creationId ? { ...c, ...patch } : c)),
    },
  });
}

export function removeCreationIntent(project: ClipProject, creationId: string): ClipProject {
  const existing = project.timeline.creationIntents ?? [];
  return bumpAndSync({
    ...project,
    timeline: {
      ...project.timeline,
      creationIntents: existing.filter((c) => c.id !== creationId),
    },
  });
}

export interface FillCreationSlotInput {
  creationId: string;
  mediaUrl?: string;
  assetId?: string;
  title?: string;
  durationSeconds?: number;
  kind?: 'video' | 'image' | 'audio';
  thumbnailUrl?: string;
  prompt?: string;
  modelId?: string;
}

/**
 * Atomic `fill_creation` operation matching MiniMax `connector:clip-studio/project_edit` + Timeline Studio `待生成片段` loop:
 * Registers the generated media item, places the real clip into the exact slot timing, and marks the virtual slot filled.
 */
export function fillCreationSlot(
  project: ClipProject,
  input: FillCreationSlotInput,
): { project: ClipProject; clipId: string; mediaId: string } {
  const withStd = ensureStandardNleTracks(project);
  const existing = withStd.timeline.creationIntents ?? [];
  const slot = existing.find((c) => c.id === input.creationId);
  if (!slot) {
    throw new Error(`未找到待生成片段槽位 ${input.creationId}`);
  }
  if (!input.mediaUrl && !input.assetId) {
    throw new Error('fillCreationSlot 需要提供 mediaUrl 或 assetId');
  }

  const resolvedKind: 'video' | 'image' | 'audio' =
    input.kind ?? (slot.kind === 'image' ? 'image' : slot.kind === 'audio' ? 'audio' : 'video');
  const duration = input.durationSeconds ?? slot.duration;
  const mediaId = globalThis.crypto.randomUUID();
  const mediaItem: ClipMediaItem = {
    id: mediaId,
    ...(input.mediaUrl ? { url: input.mediaUrl } : {}),
    ...(input.assetId ? { assetId: input.assetId } : {}),
    ...(input.thumbnailUrl ? { thumbnailUrl: input.thumbnailUrl } : {}),
    title: input.title ?? `${slot.label} (AI 生成)`,
    kind: resolvedKind,
    durationSeconds: duration,
    isAigc: true,
    prompt: input.prompt ?? slot.prompt,
    modelId: input.modelId ?? slot.modelId,
  };

  const targetTrackId =
    slot.kind === 'audio'
      ? AUDIO_TRACK_ID
      : slot.kind === 'subtitle'
        ? SUBTITLE_TRACK_ID
        : DEFAULT_TRACK_ID;

  const clipId = globalThis.crypto.randomUUID();
  const placedClip: TimelineClip = {
    id: clipId,
    mediaId,
    start: slot.start,
    duration,
    inPoint: 0,
    outPoint: duration,
    volume: 1,
    speed: 1,
    opacity: 1,
    transform: slot.transform ? { ...slot.transform } : { ...DEFAULT_CLIP_TRANSFORM },
    ...(slot.kind === 'subtitle' ? { subtitleText: input.prompt || 'AI 生成字幕' } : {}),
  };

  const tracks = withStd.timeline.tracks.map((track) =>
    track.id === targetTrackId
      ? { ...track, clips: [...track.clips, placedClip].sort((a, b) => a.start - b.start) }
      : track,
  );

  const nextIntents = existing.map((c) =>
    c.id === slot.id
      ? { ...c, status: 'filled' as const, progressPercent: 100, filledClipId: clipId }
      : c,
  );

  return {
    project: bumpAndSync({
      ...withStd,
      mediaLibrary: { items: [...withStd.mediaLibrary.items, mediaItem] },
      timeline: {
        ...withStd.timeline,
        tracks,
        creationIntents: nextIntents,
      },
    }),
    clipId,
    mediaId,
  };
}

/**
 * Hydrates `clipGroups`, `openGroupIds`, and `activeGroupId` from the project's timeline or canvas nodes
 * while preserving the exact active timeline for existing `OscClipEditingHost` callers.
 */
export function ensureClipGroupsInitialized(project: ClipProject): ClipProject {
  if (project.clipGroups && project.clipGroups.length > 0) {
    const activeId = project.activeGroupId ?? project.openGroupIds?.[0] ?? project.clipGroups[0].id;
    const openIds = project.openGroupIds?.length ? project.openGroupIds : [activeId];
    return syncTimelineBackToActiveGroup({
      ...project,
      openGroupIds: openIds,
      activeGroupId: activeId,
      settings: project.settings ?? createDefaultDraftSettings(project.name ?? '未命名主体'),
    });
  }

  const defaultGroupId = `group:${project.id}`;
  const groupName = project.name ?? '未命名主体';
  const settings = project.settings ?? createDefaultDraftSettings(groupName);
  const usedMediaIds = new Set(
    project.timeline.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)),
  );
  const memberMaterials: ClipGroupMemberMaterial[] = project.mediaLibrary.items.map((item) => ({
    id: `mat:${item.id}`,
    mediaId: item.id,
    nodeId: item.sourceNodeId,
    assetId: item.assetId,
    url: item.url,
    title: item.title ?? item.id,
    kind: item.kind ?? 'video',
    durationSeconds: item.durationSeconds ?? 6,
    thumbnailUrl: item.thumbnailUrl,
    removedFromTimeline: !usedMediaIds.has(item.id),
  }));

  const initialGroup: ClipGroupDescriptor = {
    id: defaultGroupId,
    name: groupName,
    clipRole: 'group',
    memberMaterials,
    tracks: project.timeline.tracks,
    creationIntents: project.timeline.creationIntents ?? [],
    settings,
  };

  return {
    ...project,
    name: groupName,
    settings,
    clipGroups: [initialGroup],
    openGroupIds: [defaultGroupId],
    activeGroupId: defaultGroupId,
  };
}

export function switchActiveClipGroup(project: ClipProject, groupId: string): ClipProject {
  const hydrated = ensureClipGroupsInitialized(syncTimelineBackToActiveGroup(project));
  const target = hydrated.clipGroups?.find((g) => g.id === groupId);
  if (!target) return hydrated;
  const openIds = hydrated.openGroupIds?.includes(groupId)
    ? hydrated.openGroupIds
    : [...(hydrated.openGroupIds ?? []), groupId];
  return {
    ...hydrated,
    name: target.name,
    settings: target.settings ?? createDefaultDraftSettings(target.name),
    activeGroupId: groupId,
    openGroupIds: openIds,
    timeline: {
      tracks: target.tracks.length ? target.tracks : createDefaultMultiTracks(),
      creationIntents: target.creationIntents,
    },
    revision: hydrated.revision + 1,
  };
}

export function closeClipGroupTab(project: ClipProject, groupId: string): ClipProject {
  const hydrated = ensureClipGroupsInitialized(syncTimelineBackToActiveGroup(project));
  const nextOpen = (hydrated.openGroupIds ?? []).filter((id) => id !== groupId);
  if (hydrated.activeGroupId !== groupId) {
    return { ...hydrated, openGroupIds: nextOpen, revision: hydrated.revision + 1 };
  }
  const fallbackId = nextOpen[0];
  if (!fallbackId) {
    return {
      ...hydrated,
      openGroupIds: [],
      activeGroupId: undefined,
      revision: hydrated.revision + 1,
    };
  }
  return switchActiveClipGroup({ ...hydrated, openGroupIds: nextOpen }, fallbackId);
}

export function createNewClipGroup(
  project: ClipProject,
  role: 'group' | 'assembly',
  customName?: string,
): { project: ClipProject; group: ClipGroupDescriptor } {
  const hydrated = ensureClipGroupsInitialized(syncTimelineBackToActiveGroup(project));
  const existingGroups = hydrated.clipGroups ?? [];
  const count = existingGroups.filter((g) => g.clipRole === role).length + 1;
  const name =
    customName?.trim() ||
    (role === 'assembly' ? `成片组 ${String(count).padStart(2, '0')}` : `剪辑组 ${String(count).padStart(2, '0')}`);
  const id = globalThis.crypto.randomUUID();
  const settings = createDefaultDraftSettings(name);

  let mainClips: TimelineClip[] = [];
  const memberMaterials: ClipGroupMemberMaterial[] = [];

  if (role === 'assembly') {
    // Concatenate clips from existing `group` clipGroups in sequence order
    let cursor = 0;
    for (const srcGroup of existingGroups.filter((g) => g.clipRole === 'group')) {
      for (const track of srcGroup.tracks) {
        if (track.id !== DEFAULT_TRACK_ID && track.kind !== 'video') continue;
        for (const clip of [...track.clips].sort((a, b) => a.start - b.start)) {
          mainClips.push({
            ...clip,
            id: globalThis.crypto.randomUUID(),
            start: Math.round(cursor * 1000) / 1000,
            groupRefId: srcGroup.id,
            label: `${srcGroup.name}`,
          });
          cursor += clip.duration;
        }
      }
    }
  }

  const tracks = createDefaultMultiTracks(mainClips);
  const group: ClipGroupDescriptor = {
    id,
    name,
    clipRole: role,
    memberMaterials,
    tracks,
    creationIntents: [],
    settings,
  };

  const nextGroups = [...existingGroups, group];
  const openIds = [...(hydrated.openGroupIds ?? []), id];
  return {
    project: {
      ...hydrated,
      name,
      settings,
      clipGroups: nextGroups,
      openGroupIds: openIds,
      activeGroupId: id,
      timeline: {
        tracks,
        creationIntents: [],
      },
      revision: hydrated.revision + 1,
    },
    group,
  };
}

export function deleteClipGroupById(project: ClipProject, groupId: string): ClipProject {
  const hydrated = ensureClipGroupsInitialized(syncTimelineBackToActiveGroup(project));
  const remaining = (hydrated.clipGroups ?? []).filter((g) => g.id !== groupId);
  const nextOpen = (hydrated.openGroupIds ?? []).filter((id) => id !== groupId);
  if (remaining.length === 0) {
    const emptyTracks = createDefaultMultiTracks();
    return {
      ...hydrated,
      clipGroups: [],
      openGroupIds: [],
      activeGroupId: undefined,
      timeline: { tracks: emptyTracks, creationIntents: [] },
      revision: hydrated.revision + 1,
    };
  }
  const nextActiveId =
    hydrated.activeGroupId === groupId
      ? nextOpen[0] ?? remaining[0].id
      : hydrated.activeGroupId ?? remaining[0].id;
  const activeTarget = remaining.find((g) => g.id === nextActiveId) ?? remaining[0];
  return {
    ...hydrated,
    name: activeTarget.name,
    settings: activeTarget.settings ?? createDefaultDraftSettings(activeTarget.name),
    clipGroups: remaining,
    openGroupIds: nextOpen.includes(activeTarget.id) ? nextOpen : [activeTarget.id, ...nextOpen],
    activeGroupId: activeTarget.id,
    timeline: {
      tracks: activeTarget.tracks,
      creationIntents: activeTarget.creationIntents,
    },
    revision: hydrated.revision + 1,
  };
}

export function restoreMaterialToActiveTimeline(
  project: ClipProject,
  groupId: string,
  materialId: string,
): ClipProject {
  const hydrated = ensureClipGroupsInitialized(syncTimelineBackToActiveGroup(project));
  const group = hydrated.clipGroups?.find((g) => g.id === groupId);
  const mat = group?.memberMaterials.find((m) => m.id === materialId);
  if (!group || !mat) return hydrated;

  let mediaId = mat.mediaId;
  let mediaItems = hydrated.mediaLibrary.items;
  if (!mediaId || !mediaItems.some((m) => m.id === mediaId)) {
    mediaId = mediaId ?? globalThis.crypto.randomUUID();
    mediaItems = [
      ...mediaItems,
      {
        id: mediaId,
        nodeId: undefined,
        sourceNodeId: mat.nodeId,
        assetId: mat.assetId,
        url: mat.url ?? 'https://example.com/restored-media.mp4',
        title: mat.title,
        kind: mat.kind,
        durationSeconds: mat.durationSeconds,
        thumbnailUrl: mat.thumbnailUrl,
      } as ClipMediaItem,
    ];
  }

  const switched = group.id === hydrated.activeGroupId ? hydrated : switchActiveClipGroup(hydrated, group.id);
  const withStd = ensureStandardNleTracks(switched);
  const targetTrackId = mat.kind === 'audio' ? AUDIO_TRACK_ID : DEFAULT_TRACK_ID;
  const targetTrack = withStd.timeline.tracks.find((t) => t.id === targetTrackId);
  const nextStart = targetTrack?.clips.reduce((max, c) => Math.max(max, c.start + c.duration), 0) ?? 0;

  const restoredClip: TimelineClip = {
    id: globalThis.crypto.randomUUID(),
    mediaId,
    start: nextStart,
    duration: mat.durationSeconds,
    inPoint: 0,
    outPoint: mat.durationSeconds,
  };

  const tracks = withStd.timeline.tracks.map((t) =>
    t.id === targetTrackId ? { ...t, clips: [...t.clips, restoredClip] } : t,
  );

  const nextGroups = (withStd.clipGroups ?? []).map((g) =>
    g.id === groupId
      ? {
          ...g,
          tracks,
          memberMaterials: g.memberMaterials.map((m) =>
            m.id === materialId ? { ...m, mediaId, removedFromTimeline: false } : m,
          ),
        }
      : g,
  );

  return {
    ...withStd,
    mediaLibrary: { items: mediaItems },
    clipGroups: nextGroups,
    timeline: { ...withStd.timeline, tracks },
    revision: withStd.revision + 1,
  };
}

/**
 * Bounded Undo/Redo timeline history stack modeled after OpenReel `ActionHistory`,
 * supporting `coalesceKey` so continuous slider/trim drags form a single undo step.
 */
export class ClipTimelineHistory {
  private past: Array<{ snapshot: ClipProject; coalesceKey?: string; timestamp: number }> = [];
  private future: ClipProject[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries: number = 80) {
    this.maxEntries = maxEntries;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  recordBeforeChange(before: ClipProject, coalesceKey?: string): void {
    const now = Date.now();
    const last = this.past.at(-1);
    if (
      coalesceKey &&
      last &&
      last.coalesceKey === coalesceKey &&
      now - last.timestamp < 850
    ) {
      last.timestamp = now;
      this.future = [];
      return;
    }
    this.past.push({
      snapshot: structuredClone(before),
      coalesceKey,
      timestamp: now,
    });
    if (this.past.length > this.maxEntries) {
      this.past.shift();
    }
    this.future = [];
  }

  undo(current: ClipProject): ClipProject | null {
    const prev = this.past.pop();
    if (!prev) return null;
    this.future.push(structuredClone(current));
    return {
      ...structuredClone(prev.snapshot),
      revision: current.revision + 1,
    };
  }

  redo(current: ClipProject): ClipProject | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push({
      snapshot: structuredClone(current),
      timestamp: Date.now(),
    });
    return {
      ...structuredClone(next),
      revision: current.revision + 1,
    };
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}

/**
 * Two-way canvas order synchronization (`syncClipCanvasOrder` in MiniMax `native-editor-session`):
 * Reorders `TagGroupNodeData.memberNodeIds` and aligns horizontal X positions of bound canvas nodes
 * whenever main-track clips are dragged/reordered on the timeline.
 */
export function syncClipCanvasOrder(
  groupId: string | undefined,
  orderedNodeIds: readonly string[],
): void {
  const uniqueIds = Array.from(new Set(orderedNodeIds.filter(Boolean)));
  if (uniqueIds.length < 2) return;

  try {
    const store = useCanvasStore.getState();
    const matchingNodes = uniqueIds
      .map((id) => store.nodes.find((n) => n.id === id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));

    if (matchingNodes.length >= 2) {
      const sortedX = matchingNodes
        .map((n) => n.position.x)
        .sort((a, b) => a - b);
      const idToNextX = new Map<string, number>();
      uniqueIds.forEach((id, idx) => {
        if (idx < sortedX.length) {
          idToNextX.set(id, sortedX[idx]);
        }
      });

      for (const node of store.nodes) {
        if (node.type === CANVAS_NODE_TYPES.tagGroup) {
          const data = node.data as TagGroupNodeData;
          if (Array.isArray(data.memberNodeIds)) {
            const groupSet = new Set(uniqueIds);
            const inBoth = data.memberNodeIds.filter((id) => groupSet.has(id));
            if (inBoth.length >= 2) {
              const rest = data.memberNodeIds.filter((id) => !groupSet.has(id));
              store.updateNodeData(node.id, {
                memberNodeIds: [...uniqueIds.filter((id) => data.memberNodeIds.includes(id)), ...rest],
              });
            }
          }
        }
      }

      const posChanges = store.nodes
        .map((node) => {
          const targetX = idToNextX.get(node.id);
          if (targetX !== undefined && Math.abs(node.position.x - targetX) > 1) {
            return {
              id: node.id,
              type: 'position' as const,
              position: { x: targetX, y: node.position.y },
              dragging: false,
            };
          }
          return null;
        })
        .filter((c): c is NonNullable<typeof c> => Boolean(c));

      if (posChanges.length > 0) {
        store.onNodesChange(posChanges);
      }
      void import('@/stores/projectStore')
        .then(({ useProjectStore }) => {
          const projectStore = useProjectStore.getState();
          if (projectStore.currentProjectId) {
            const latest = useCanvasStore.getState();
            projectStore.saveCurrentProject(
              latest.nodes,
              latest.edges,
              latest.currentViewport,
              latest.history,
            );
          }
        })
        .catch(() => undefined);
    }
  } catch {
    // Headless test environments without initialized canvas store remain unaffected.
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('osc:clip-canvas-order-sync', {
        detail: { groupId, orderedNodeIds: uniqueIds },
      }),
    );
  }
}

export interface OscEditorFocusPayload {
  capabilityId: 'plugin:clip-studio';
  target: {
    sourceResourceId: string;
    nodeId: string;
    canvasId: string;
  };
  baseVersionId: string;
  draftRevision: number;
  editSessionId: string;
  selection: {
    clipIds: string[];
    creationIds: string[];
    trackIds: string[];
    playheadSec: number;
  };
  availability: 'ready' | 'closed';
}

export const OSC_EDITOR_FOCUS_CHANGE_EVENT = 'osc:editor-focus-change' as const;

declare global {
  interface Window {
    __OSC_EDITOR_FOCUS__?: OscEditorFocusPayload | null;
    __OSC_CLIP_COMPOSER_DRAFT__?: ClipComposerDraftPayload | null;
  }
}

export function emitEditorFocus(payload: OscEditorFocusPayload | null): void {
  if (typeof window === 'undefined') return;
  window.__OSC_EDITOR_FOCUS__ = payload;
  window.dispatchEvent(
    new CustomEvent<OscEditorFocusPayload | null>(OSC_EDITOR_FOCUS_CHANGE_EVENT, {
      detail: payload,
    }),
  );
}

export function getLatestEditorFocus(): OscEditorFocusPayload | null {
  if (typeof window === 'undefined') return null;
  return window.__OSC_EDITOR_FOCUS__ ?? null;
}

export function subscribeEditorFocus(
  listener: (payload: OscEditorFocusPayload | null) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const custom = event as CustomEvent<OscEditorFocusPayload | null>;
    listener(custom.detail ?? null);
  };
  window.addEventListener(OSC_EDITOR_FOCUS_CHANGE_EVENT, handler as EventListener);
  return () => window.removeEventListener(OSC_EDITOR_FOCUS_CHANGE_EVENT, handler as EventListener);
}

export interface MiniMaxEditingSceneItem {
  readonly id: 'default' | 'product' | 'education' | 'motion' | 'music' | 'montage' | 'short-form';
  readonly label: string;
  readonly skillHint: string;
  readonly description: string;
}

export const MINIMAX_EDITING_SCENES: readonly MiniMaxEditingSceneItem[] = Object.freeze([
  { id: 'default', label: '默认模式', skillHint: 'video-cut-craft', description: '通用分镜顺片与叙事节奏精剪' },
  { id: 'product', label: '产品广告', skillHint: 'video-cut-craft', description: '前 3 秒钩子 + 卖点卡点 + 收尾品牌收束' },
  { id: 'education', label: '教育解说', skillHint: 'spoken-video-cut-packaging', description: '口播气口切分、段落字幕与重点画面强化' },
  { id: 'motion', label: 'MG动画', skillHint: 'video-cut-craft', description: '高密度图形动效卡点与紧凑转场编排' },
  { id: 'music', label: '歌词视频', skillHint: 'video-cut-craft', description: '按乐句节拍对齐片段切点与动态歌词字幕' },
  { id: 'montage', label: '素材混剪', skillHint: 'video-cut-craft', description: '多镜头情绪递进混剪与高潮节奏拉升' },
  { id: 'short-form', label: '长转短', skillHint: 'spoken-video-cut-packaging', description: '提炼高信息密度金句，压缩为竖屏短片节奏' },
]);

export interface ClipComposerChip {
  readonly kind: 'clip-skill' | 'clip-material' | 'clip-quote' | 'clip-creation';
  readonly label: string;
  readonly sceneId?: MiniMaxEditingSceneItem['id'];
  readonly clipId?: string;
  readonly creationId?: string;
  readonly timeRangeSec?: [number, number];
}

export interface ClipComposerDraftPayload {
  readonly kind: 'editing-skill' | 'timeline-quote' | 'timeline-creation';
  readonly sceneId?: MiniMaxEditingSceneItem['id'];
  readonly sceneLabel?: string;
  readonly skillHint?: string;
  readonly groupId?: string;
  readonly groupName: string;
  readonly materialLabel: string;
  readonly chips: readonly ClipComposerChip[];
  readonly ghostPrompt: string;
  readonly tabAcceptText: string;
  readonly playheadSec: number;
  readonly clipId?: string;
  readonly creationId?: string;
  readonly timestamp: number;
}

export const OSC_DRAFT_EDITING_SKILL_EVENT = 'osc:draft-editing-skill' as const;
export const OSC_DRAFT_TIMELINE_QUOTE_EVENT = 'osc:draft-timeline-quote' as const;
export const OSC_DRAFT_TIMELINE_CREATION_EVENT = 'osc:draft-timeline-creation' as const;

function openCanvasAgentDockSafely(): void {
  try {
    useCanvasAgentPanelStore.getState().setOpen(true);
  } catch {
    // Non-canvas test environments ignore canvas panel store errors.
  }
}

export function emitDraftEditingSkill(input: {
  scene: MiniMaxEditingSceneItem;
  groupId?: string;
  groupName: string;
  materialLabel: string;
  playheadSec: number;
}): ClipComposerDraftPayload {
  const payload: ClipComposerDraftPayload = {
    kind: 'editing-skill',
    sceneId: input.scene.id,
    sceneLabel: input.scene.label,
    skillHint: input.scene.skillHint,
    groupId: input.groupId,
    groupName: input.groupName,
    materialLabel: input.materialLabel,
    chips: [
      {
        kind: 'clip-skill',
        label: `剪辑台 | / ${input.scene.label}`,
        sceneId: input.scene.id,
      },
      {
        kind: 'clip-material',
        label: input.materialLabel,
      },
    ],
    ghostPrompt: '帮我剪辑这组素材 按 Tab 键入',
    tabAcceptText: `请按「${input.scene.label}」帮我剪辑这组素材（${input.materialLabel}）`,
    playheadSec: input.playheadSec,
    timestamp: Date.now(),
  };

  openCanvasAgentDockSafely();
  if (typeof window !== 'undefined') {
    window.__OSC_CLIP_COMPOSER_DRAFT__ = payload;
    window.dispatchEvent(new CustomEvent(OSC_DRAFT_EDITING_SKILL_EVENT, { detail: payload }));
  }
  return payload;
}

export function emitDraftTimelineQuote(input: {
  clipId: string;
  clipTitle: string;
  startSec: number;
  endSec: number;
  groupId?: string;
  groupName: string;
  playheadSec: number;
}): ClipComposerDraftPayload {
  const rangeText = `${input.startSec.toFixed(1)}s-${input.endSec.toFixed(1)}s`;
  const payload: ClipComposerDraftPayload = {
    kind: 'timeline-quote',
    groupId: input.groupId,
    groupName: input.groupName,
    materialLabel: `${input.clipTitle} (${rangeText})`,
    chips: [
      {
        kind: 'clip-quote',
        label: `${input.clipTitle} [${rangeText}]`,
        clipId: input.clipId,
        timeRangeSec: [input.startSec, input.endSec],
      },
    ],
    ghostPrompt: '调整或重塑这段时间线片段 按 Tab 键入',
    tabAcceptText: `针对时间线片段「${input.clipTitle}」(${rangeText}) 进行精修调整`,
    playheadSec: input.playheadSec,
    clipId: input.clipId,
    timestamp: Date.now(),
  };

  openCanvasAgentDockSafely();
  if (typeof window !== 'undefined') {
    window.__OSC_CLIP_COMPOSER_DRAFT__ = payload;
    window.dispatchEvent(new CustomEvent(OSC_DRAFT_TIMELINE_QUOTE_EVENT, { detail: payload }));
  }
  return payload;
}

export function emitDraftTimelineCreation(input: {
  intent: ClipCreationIntent;
  groupId?: string;
  groupName: string;
}): ClipComposerDraftPayload {
  const endSec = input.intent.start + input.intent.duration;
  const rangeText = `${input.intent.start.toFixed(1)}s-${endSec.toFixed(1)}s`;
  const payload: ClipComposerDraftPayload = {
    kind: 'timeline-creation',
    skillHint: 'video-gen',
    groupId: input.groupId,
    groupName: input.groupName,
    materialLabel: `${input.intent.label} (${rangeText})`,
    chips: [
      {
        kind: 'clip-creation',
        label: `${input.intent.label} @ ${rangeText}`,
        creationId: input.intent.id,
        timeRangeSec: [input.intent.start, endSec],
      },
    ],
    ghostPrompt: '描述你想在此时间槽生成的画面并自动落轨 按 Tab 键入',
    tabAcceptText: `为时间线槽位「${input.intent.label}」(${rangeText}, creationId=${input.intent.id}) 生成画面并回填落轨`,
    playheadSec: input.intent.start,
    creationId: input.intent.id,
    timestamp: Date.now(),
  };

  openCanvasAgentDockSafely();
  if (typeof window !== 'undefined') {
    window.__OSC_CLIP_COMPOSER_DRAFT__ = payload;
    window.dispatchEvent(new CustomEvent(OSC_DRAFT_TIMELINE_CREATION_EVENT, { detail: payload }));
  }
  return payload;
}

export function subscribeClipComposerDraft(
  listener: (payload: ClipComposerDraftPayload) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onEvent = (event: Event) => {
    const custom = event as CustomEvent<ClipComposerDraftPayload>;
    if (custom.detail) listener(custom.detail);
  };
  window.addEventListener(OSC_DRAFT_EDITING_SKILL_EVENT, onEvent as EventListener);
  window.addEventListener(OSC_DRAFT_TIMELINE_QUOTE_EVENT, onEvent as EventListener);
  window.addEventListener(OSC_DRAFT_TIMELINE_CREATION_EVENT, onEvent as EventListener);
  return () => {
    window.removeEventListener(OSC_DRAFT_EDITING_SKILL_EVENT, onEvent as EventListener);
    window.removeEventListener(OSC_DRAFT_TIMELINE_QUOTE_EVENT, onEvent as EventListener);
    window.removeEventListener(OSC_DRAFT_TIMELINE_CREATION_EVENT, onEvent as EventListener);
  };
}
