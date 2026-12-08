import { isTauri } from '@tauri-apps/api/core';
import { detectImageFacesNative, type FaceDetectionOutput } from '@/commands/faceDetect';
import { blobToDataUrl } from '@/features/canvas/application/imageData';
import { readMediaBlob } from '@/features/canvas/application/media/resources';
import { captureVideoFrames } from '@/features/canvas/siqi/video/canvas-video-frame';
import {
  computeFaceCenteredReframeTransform,
  createDefaultDraftSettings,
  createDefaultMultiTracks,
  createEmptyClipProject,
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_TRACK_ID,
  getVisibleClipTracks,
  type ClipMediaItem,
  type ClipProject,
  type TimelineClip,
} from '../domain/clipProject';

export { computeFaceCenteredReframeTransform, type FaceBoxNormLike } from '../domain/clipProject';
import {
  ClipTimelineHistory,
  closeGapBeforeClip,
  cutClipSilences,
  duplicateTimelineClip,
  fillCreationSlot,
  insertCreationIntent,
  removeClipAndMarkMember,
  separateClipAudio,
  splitClipAtPlayhead,
  syncTimelineBackToActiveGroup,
  toOpenReelProject,
  updateClipProperties,
  type ClipAdjustmentPatch,
  type FillCreationSlotInput,
  type InsertCreationIntentInput,
  type OpenReelProject,
} from '../domain/openreelEngineBridge';
import { getClipProjectDocumentKey, openClipProjectDocument } from './clipProjectDocument';
import {
  buildCreationEditingResultV1,
  type CreationEditingResultV1,
  type EditingResultEvidence,
  type EditingResultIssue,
} from '@/features/canvas/agent/domain/studioAgentProfiles';

export interface ClipProjectStore {
  load(): ClipProject;
  save(project: ClipProject): void;
  ensure?(): Promise<void>;
  flush?(): Promise<void>;
}

export type ClipProjectAction =
  | { type: 'ensure_project' }
  | {
      type: 'add_media';
      title?: string;
      assetId?: string;
      url?: string;
      durationSeconds?: number;
      mediaId?: string;
      kind?: 'video' | 'image' | 'audio';
      thumbnailUrl?: string;
      sourceNodeId?: string;
    }
  | { type: 'add_clip'; trackId?: string; mediaId: string; start?: number; duration?: number; clipId?: string }
  | { type: 'trim_clip'; clipId: string; start?: number; duration?: number }
  | { type: 'remove_clip'; clipId: string }
  | { type: 'split_clip'; clipId: string; playheadSec: number }
  | { type: 'duplicate_clip'; clipId: string }
  | { type: 'close_gap'; clipId: string }
  | { type: 'separate_audio'; clipId: string }
  | { type: 'cut_silences'; clipId?: string }
  | { type: 'update_clip'; clipId: string; patch: ClipAdjustmentPatch }
  | {
      type: 'auto_reframe_9_16';
      clipId?: string;
      samplesByClipId: ReadonlyMap<string, Pick<FaceDetectionOutput, 'imageWidth' | 'imageHeight' | 'faces'>>;
    }
  | { type: 'insert_creation'; input: InsertCreationIntentInput }
  | { type: 'fill_creation'; input: FillCreationSlotInput }
  | { type: 'replace_project'; project: ClipProject; coalesceKey?: string; skipHistory?: boolean }
  | {
      type: 'import_from_canvas';
      nodeId: string;
      assetId?: string;
      url?: string;
      durationSeconds?: number;
      title?: string;
      kind?: 'video' | 'image' | 'audio';
      thumbnailUrl?: string;
    }
  | { type: 'export_to_canvas'; clipIds?: string[]; title?: string; assetId?: string };

export type ClipExportDescriptor = {
  assetId?: string;
  title: string;
  sourceClipIds: string[];
};

export const CLIP_AGENT_TOOL_NAMES = [
  'clip_get_project',
  'clip_add_media',
  'clip_add_clip',
  'clip_trim_clip',
  'clip_remove_clip',
  'clip_import_from_canvas',
  'clip_export_to_canvas',
] as const;
export type ClipToolName = (typeof CLIP_AGENT_TOOL_NAMES)[number];

export const CLIP_EXTENDED_TOOL_NAMES = [
  'clip_split_clip',
  'clip_duplicate_clip',
  'clip_close_gap',
  'clip_cut_silences',
  'clip_insert_creation',
  'clip_fill_creation',
] as const;
export type ClipExtendedToolName = (typeof CLIP_EXTENDED_TOOL_NAMES)[number];

function bumpRevision(project: ClipProject): ClipProject {
  return syncTimelineBackToActiveGroup({ ...project, revision: project.revision + 1 });
}

export function isClipReadOnly(name: ClipToolName | ClipExtendedToolName) {
  return name === 'clip_get_project' || name === 'clip_export_to_canvas';
}

export function inspectClipProjectHealth(project: ClipProject): {
  evidence: EditingResultEvidence[];
  issues: EditingResultIssue[];
} {
  const evidence: EditingResultEvidence[] = [];
  const issues: EditingResultIssue[] = [];

  for (const track of project.timeline.tracks) {
    const ordered = [...track.clips].sort((a, b) => a.start - b.start);
    for (let index = 0; index < ordered.length; index += 1) {
      const clip = ordered[index];
      if (!(clip.duration > 0) || clip.start < 0) {
        issues.push({
          code: 'invalid_clip_duration',
          message: `片段 ${clip.id} 时长或起点非法（start=${clip.start}, duration=${clip.duration}）。`,
          severity: 'error',
          details: { trackId: track.id, clipId: clip.id, start: clip.start, duration: clip.duration },
        });
      }
      if (index === 0) continue;
      const prev = ordered[index - 1];
      const prevEnd = prev.start + prev.duration;
      if (clip.start < prevEnd - 1e-6) {
        issues.push({
          code: 'clip_overlap',
          message: `轨道 ${track.id} 上片段 ${prev.id} 与 ${clip.id} 重叠。`,
          severity: 'warning',
          details: { trackId: track.id, leftClipId: prev.id, rightClipId: clip.id, overlapSec: prevEnd - clip.start },
        });
      } else if (clip.start > prevEnd + 1e-3) {
        evidence.push({
          kind: 'gap_check',
          summary: `轨道 ${track.id} 在 ${prev.id} 与 ${clip.id} 之间存在空隙`,
          details: { trackId: track.id, gapSec: clip.start - prevEnd, leftClipId: prev.id, rightClipId: clip.id },
        });
      }
    }
  }

  evidence.push({
    kind: 'duration_check',
    summary: '已检查片段时长合法性与同轨重叠',
    details: {
      trackCount: project.timeline.tracks.length,
      clipCount: project.timeline.tracks.reduce((sum, track) => sum + track.clips.length, 0),
    },
  });

  if (issues.some((issue) => issue.code === 'clip_overlap')) {
    evidence.push({ kind: 'overlap_check', noOp: false, summary: '检测到同轨片段重叠' });
  } else {
    evidence.push({ kind: 'overlap_check', noOp: true, summary: '未检测到同轨片段重叠' });
  }

  return { evidence, issues };
}

export function wrapClipMutationResult(input: {
  toolName: ClipToolName | ClipExtendedToolName;
  project: ClipProject;
  payload?: Record<string, unknown>;
  previousRevision?: number;
}): Record<string, unknown> {
  const health = inspectClipProjectHealth(input.project);
  const mutated = typeof input.previousRevision === 'number'
    ? input.project.revision !== input.previousRevision
    : true;
  const editingResult: CreationEditingResultV1 = buildCreationEditingResultV1({
    status: health.issues.some((issue) => issue.severity === 'error') ? 'partial' : 'completed',
    summary: mutated
      ? `${input.toolName} 已写入剪辑工程（revision=${input.project.revision}）。`
      : `${input.toolName} 未改变工程 revision。`,
    revision: input.project.revision,
    requireMutation: true,
    evidence: [
      {
        kind: 'draft_applied',
        noOp: !mutated,
        summary: mutated ? 'timeline/media mutated' : 'no revision bump',
        details: { toolName: input.toolName, revision: input.project.revision },
      },
      {
        kind: 'tool_completed',
        summary: input.toolName,
        details: { toolName: input.toolName },
      },
      ...health.evidence,
    ],
    issues: health.issues,
  });
  return {
    ...(input.payload ?? {}),
    project: input.project,
    revision: input.project.revision,
    editingResult,
  };
}

function ensureMainTrack(project: ClipProject, trackId: string = DEFAULT_TRACK_ID): ClipProject {
  if (project.timeline.tracks.some((track) => track.id === trackId)) return project;
  return {
    ...project,
    timeline: {
      ...project.timeline,
      tracks: [...project.timeline.tracks, createDefaultMultiTracks().find(track => track.id === trackId) ?? { id: trackId, clips: [] }],
    },
  };
}

function findClip(project: ClipProject, clipId: string): { trackIndex: number; clipIndex: number; clip: TimelineClip } {
  for (let trackIndex = 0; trackIndex < project.timeline.tracks.length; trackIndex += 1) {
    const clipIndex = project.timeline.tracks[trackIndex].clips.findIndex((clip) => clip.id === clipId);
    if (clipIndex >= 0) {
      return {
        trackIndex,
        clipIndex,
        clip: project.timeline.tracks[trackIndex].clips[clipIndex],
      };
    }
  }
  throw new Error(`Clip ${clipId} not found.`);
}

function nextClipStart(project: ClipProject, trackId: string): number {
  const track = project.timeline.tracks.find((candidate) => candidate.id === trackId);
  if (!track || track.clips.length === 0) return 0;
  return track.clips.reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
}

export class OscClipEditingHost {
  private readonly listeners = new Set<() => void>();
  private readonly history = new ClipTimelineHistory(80);

  constructor(private readonly store: ClipProjectStore, private readonly documentKey?: string) {}

  isCurrent(): boolean {
    return !this.documentKey || this.documentKey === getClipProjectDocumentKey();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private saveAndNotify(project: ClipProject): void {
    this.store.save(project);
    for (const listener of this.listeners) listener();
  }

  canUndo(): boolean {
    return this.history.canUndo;
  }

  canRedo(): boolean {
    return this.history.canRedo;
  }

  undo(): ClipProject | null {
    if (!this.isCurrent()) return null;
    const current = this.getProject();
    const prev = this.history.undo(current);
    if (!prev) return null;
    this.saveAndNotify(prev);
    return prev;
  }

  redo(): ClipProject | null {
    if (!this.isCurrent()) return null;
    const current = this.getProject();
    const next = this.history.redo(current);
    if (!next) return null;
    this.saveAndNotify(next);
    return next;
  }

  commitProject(
    nextProject: ClipProject,
    options: { coalesceKey?: string; recordHistory?: boolean } = {},
  ): ClipProject {
    const current = this.getProject();
    if (!this.isCurrent() || current.id !== nextProject.id) throw new Error('剪辑项目已切换，请重新操作');
    if (options.recordHistory !== false) {
      this.history.recordBeforeChange(current, options.coalesceKey);
    }
    this.saveAndNotify(nextProject);
    return nextProject;
  }

  getOpenReelProject(): OpenReelProject {
    return toOpenReelProject(this.getProject());
  }

  async reframeProjectToVertical9x16(options: {
    clipId?: string;
    playheadSec?: number;
  } = {}): Promise<ClipProject> {
    const project = this.getProject();
    const samplesByClipId = new Map<string, FaceDetectionOutput>();
    const tracks = getVisibleClipTracks(project).filter(track => track.kind === 'video' && !track.locked);
    for (const clip of tracks.flatMap(track => track.clips)) {
      if (options.clipId && options.clipId !== clip.id) continue;
      const media = project.mediaLibrary.items.find(item => item.id === clip.mediaId);
      if (!media?.url || media.kind === 'audio') continue;
      if (!isTauri()) throw new Error('人物居中需要桌面版的本地人脸检测。');
      const blob = await readMediaBlob(media.url);
      let frame = blob;
      if (media.kind === 'video' || blob.type.startsWith('video/')) {
        const offset = (options.playheadSec ?? clip.start) - clip.start;
        const time = (clip.inPoint ?? 0) + (offset >= 0 && offset < clip.duration ? offset * (clip.speed ?? 1) : 0);
        const { frames: [captured] } = await captureVideoFrames(blob, [time * 1000]);
        frame = captured.blob;
      }
      samplesByClipId.set(clip.id, await detectImageFacesNative({ source: await blobToDataUrl(frame) }));
    }
    const current = this.getProject();
    if (!this.isCurrent() || current.id !== project.id || current.revision !== project.revision) throw new Error('剪辑内容已变化，请重新选帧后再居中');
    return this.applyAction({
      type: 'auto_reframe_9_16',
      clipId: options.clipId,
      samplesByClipId,
    });
  }

  async ensureReady(): Promise<void> {
    await this.store.ensure?.();
    const current = this.store.load();
    if (!current.timeline.tracks.length) {
      this.saveAndNotify(createEmptyClipProject(current.id));
    }
  }

  getProject(): ClipProject {
    const project = this.store.load();
    if (!project.id) return createEmptyClipProject();
    return project;
  }

  async flush(): Promise<void> {
    await this.store.flush?.();
  }

  applyAction(action: ClipProjectAction): ClipProject {
    if (!this.isCurrent()) throw new Error('剪辑项目已切换，请重新操作');
    let project = this.getProject();
    if (!project.timeline.tracks.length) {
      project = createEmptyClipProject(project.id);
    }

    switch (action.type) {
      case 'ensure_project': {
        this.saveAndNotify(project);
        return project;
      }
      case 'add_media':
      case 'import_from_canvas': {
        const fromCanvas = action.type === 'import_from_canvas';
        const sourceNodeId = fromCanvas ? action.nodeId : action.sourceNodeId;
        const media: ClipMediaItem = {
          id: (!fromCanvas && action.mediaId?.trim()) || globalThis.crypto.randomUUID(),
          ...(sourceNodeId ? { sourceNodeId } : {}),
          ...(action.assetId ? { assetId: action.assetId } : {}),
          ...(action.url ? { url: action.url } : {}),
          ...(action.title ? { title: action.title } : {}),
          ...(action.durationSeconds ? { durationSeconds: action.durationSeconds } : {}),
          ...(action.kind ? { kind: action.kind } : {}),
          ...(action.thumbnailUrl ? { thumbnailUrl: action.thumbnailUrl } : {}),
        };
        if (!media.assetId && !media.url) {
          throw new Error(fromCanvas ? 'import_from_canvas requires assetId or url alongside nodeId.' : 'add_media requires assetId or url.');
        }
        this.history.recordBeforeChange(project);
        project = bumpRevision({ ...project, mediaLibrary: { items: [...project.mediaLibrary.items, media] } });
        this.saveAndNotify(project);
        return project;
      }
      case 'add_clip': {
        const trackId = action.trackId ?? DEFAULT_TRACK_ID;
        this.history.recordBeforeChange(project);
        project = ensureMainTrack(project, trackId);
        const media = project.mediaLibrary.items.find((item) => item.id === action.mediaId);
        if (!media) throw new Error(`Media ${action.mediaId} not found.`);
        const duration = action.duration ?? media.durationSeconds ?? 5;
        const clip: TimelineClip = {
          id: action.clipId?.trim() || globalThis.crypto.randomUUID(),
          mediaId: action.mediaId,
          start: action.start ?? nextClipStart(project, trackId),
          duration,
        };
        project = bumpRevision({
          ...project,
          timeline: {
            ...project.timeline,
            tracks: project.timeline.tracks.map((track) =>
              track.id === trackId
                ? { ...track, clips: [...track.clips, clip] }
                : track,
            ),
          },
        });
        this.saveAndNotify(project);
        return project;
      }
      case 'trim_clip': {
        const { trackIndex, clipIndex, clip } = findClip(project, action.clipId);
        const nextClip: TimelineClip = {
          ...clip,
          ...(action.start !== undefined ? { start: action.start } : {}),
          ...(action.duration !== undefined ? { duration: action.duration } : {}),
        };
        if (nextClip.duration <= 0) throw new Error('trimmed duration must be positive.');
        this.history.recordBeforeChange(project, `trim:${action.clipId}`);
        const tracks = project.timeline.tracks.map((track, index) =>
          index === trackIndex
            ? {
                ...track,
                clips: track.clips.map((candidate, candidateIndex) =>
                  candidateIndex === clipIndex ? nextClip : candidate,
                ),
              }
            : track,
        );
        project = bumpRevision({ ...project, timeline: { ...project.timeline, tracks } });
        this.saveAndNotify(project);
        return project;
      }
      case 'remove_clip': {
        findClip(project, action.clipId);
        this.history.recordBeforeChange(project);
        project = removeClipAndMarkMember(project, action.clipId);
        this.saveAndNotify(project);
        return project;
      }
      case 'split_clip': {
        this.history.recordBeforeChange(project);
        const result = splitClipAtPlayhead(project, action.clipId, action.playheadSec);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'duplicate_clip': {
        this.history.recordBeforeChange(project);
        const result = duplicateTimelineClip(project, action.clipId);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'close_gap': {
        this.history.recordBeforeChange(project);
        project = closeGapBeforeClip(project, action.clipId);
        this.saveAndNotify(project);
        return project;
      }
      case 'separate_audio': {
        this.history.recordBeforeChange(project);
        const result = separateClipAudio(project, action.clipId);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'cut_silences': {
        this.history.recordBeforeChange(project);
        const result = cutClipSilences(project, action.clipId);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'update_clip': {
        this.history.recordBeforeChange(project, `adjust:${action.clipId}`);
        project = updateClipProperties(project, action.clipId, action.patch);
        this.saveAndNotify(project);
        return project;
      }
      case 'auto_reframe_9_16': {
        let changed = project.settings?.aspectRatio !== '9:16';
        const nextTracks = project.timeline.tracks.map((track) => {
          return {
            ...track,
            clips: track.clips.map((clip) => {
              const sample = action.samplesByClipId.get(clip.id);
              if (!sample || (action.clipId && action.clipId !== clip.id)) return clip;
              const base = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
              const transform = computeFaceCenteredReframeTransform(sample.faces, base, sample.imageWidth, sample.imageHeight);
              if (transform.fit === base.fit && transform.x === base.x && transform.y === base.y && transform.scale === base.scale) return clip;
              changed = true;
              return { ...clip, transform };
            }),
          };
        });
        if (!changed) return project;
        this.history.recordBeforeChange(project);
        const nextSettings = {
          ...(project.settings ?? createDefaultDraftSettings(project.name)),
          aspectRatio: '9:16' as const,
        };
        project = bumpRevision({
          ...project,
          settings: nextSettings,
          timeline: { ...project.timeline, tracks: nextTracks },
        });
        this.saveAndNotify(project);
        return project;
      }
      case 'insert_creation': {
        this.history.recordBeforeChange(project);
        const result = insertCreationIntent(project, action.input);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'fill_creation': {
        this.history.recordBeforeChange(project);
        const result = fillCreationSlot(project, action.input);
        this.saveAndNotify(result.project);
        return result.project;
      }
      case 'replace_project': {
        if (!action.skipHistory) {
          this.history.recordBeforeChange(project, action.coalesceKey);
        }
        this.saveAndNotify(action.project);
        return action.project;
      }
      case 'export_to_canvas': {
        const allClipIds = project.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id));
        const selected = action.clipIds?.length ? action.clipIds : allClipIds;
        const missing = selected.filter((id) => !allClipIds.includes(id));
        if (missing.length) throw new Error(`Unknown clip ids: ${missing.join(', ')}`);
        return project;
      }
      default: {
        const exhaustive: never = action;
        throw new Error(`Unsupported action ${(exhaustive as ClipProjectAction).type}`);
      }
    }
  }

  executeTool(name: ClipToolName | ClipExtendedToolName, args: Record<string, unknown>): unknown {
    const textArg = (key: string) => typeof args[key] === 'string' ? args[key] : undefined;
    const numberArg = (key: string) => typeof args[key] === 'number' ? args[key] : undefined;
    const previousRevision = this.getProject().revision;
    const wrap = (payload: Record<string, unknown>, project: ClipProject) => (
      !isClipReadOnly(name)
        ? wrapClipMutationResult({ toolName: name, project, payload, previousRevision })
        : { ...payload, project, revision: project.revision }
    );

    switch (name) {
      case 'clip_get_project': {
        const project = this.getProject();
        const health = inspectClipProjectHealth(project);
        return {
          project,
          revision: project.revision,
          editingResult: buildCreationEditingResultV1({
            status: 'completed',
            summary: '已读取剪辑工程快照。',
            revision: project.revision,
            requireMutation: false,
            evidence: [
              { kind: 'tool_completed', summary: 'clip_get_project', details: { toolName: name } },
              ...health.evidence,
            ],
            issues: health.issues,
          }),
        };
      }
      case 'clip_add_media': {
        const project = this.applyAction({
          type: 'add_media',
          title: textArg('title'),
          assetId: textArg('assetId'),
          url: textArg('url'),
          durationSeconds: numberArg('durationSeconds'),
          mediaId: textArg('mediaId'),
        });
        return wrap({ mediaId: project.mediaLibrary.items.at(-1)?.id }, project);
      }
      case 'clip_add_clip': {
        const project = this.applyAction({
          type: 'add_clip',
          trackId: textArg('trackId'),
          mediaId: String(args.mediaId ?? ''),
          start: numberArg('start'),
          duration: numberArg('duration'),
          clipId: textArg('clipId'),
        });
        return wrap({}, project);
      }
      case 'clip_trim_clip': {
        const project = this.applyAction({
          type: 'trim_clip',
          clipId: String(args.clipId ?? ''),
          start: numberArg('start'),
          duration: numberArg('duration'),
        });
        return wrap({}, project);
      }
      case 'clip_remove_clip': {
        const project = this.applyAction({ type: 'remove_clip', clipId: String(args.clipId ?? '') });
        return wrap({}, project);
      }
      case 'clip_split_clip': {
        const project = this.applyAction({
          type: 'split_clip',
          clipId: String(args.clipId ?? ''),
          playheadSec: Number(args.playheadSec ?? 0),
        });
        return wrap({}, project);
      }
      case 'clip_duplicate_clip': {
        const project = this.applyAction({
          type: 'duplicate_clip',
          clipId: String(args.clipId ?? ''),
        });
        return wrap({}, project);
      }
      case 'clip_close_gap': {
        const project = this.applyAction({
          type: 'close_gap',
          clipId: String(args.clipId ?? ''),
        });
        return wrap({}, project);
      }
      case 'clip_cut_silences': {
        const project = this.applyAction({
          type: 'cut_silences',
          clipId: textArg('clipId'),
        });
        return wrap({}, project);
      }
      case 'clip_insert_creation': {
        const kindRaw = typeof args.kind === 'string' ? args.kind : 'video';
        const kind = (['video', 'image', 'audio', 'subtitle', 'group'].includes(kindRaw)
          ? kindRaw
          : 'video') as InsertCreationIntentInput['kind'];
        const project = this.applyAction({
          type: 'insert_creation',
          input: {
            kind,
            startSec: typeof args.startSec === 'number' ? args.startSec : 0,
            durationSec: typeof args.durationSec === 'number' ? args.durationSec : 4,
            label: textArg('label'),
            prompt: textArg('prompt'),
            trackId: textArg('trackId'),
          },
        });
        const intent = (project.timeline.creationIntents ?? []).at(-1);
        return wrap({ creationId: intent?.id, intent }, project);
      }
      case 'clip_fill_creation': {
        const slot = this.getProject().timeline.creationIntents?.find(item => item.id === args.creationId);
        return import('./seedanceGenerationBridge').then(async ({ recoverSeedanceSlot }) => {
          const live = this.getProject().timeline.creationIntents?.find(item => item.id === args.creationId);
          if (!slot || !live || this !== getOscClipEditingHost() || live.generationNodeId !== slot.generationNodeId
            || live.generationJobId !== slot.generationJobId) throw new Error('原剪辑槽位或项目已切换。');
          const result = await recoverSeedanceSlot(live);
          return wrap({ clipId: result.clipId, mediaId: result.mediaId }, result.project);
        });
      }
      case 'clip_import_from_canvas': {
        const project = this.applyAction({
          type: 'import_from_canvas',
          nodeId: String(args.nodeId ?? ''),
          assetId: textArg('assetId'),
          url: textArg('url'),
          durationSeconds: numberArg('durationSeconds'),
          title: textArg('title'),
        });
        return wrap({ mediaId: project.mediaLibrary.items.at(-1)?.id }, project);
      }
      case 'clip_export_to_canvas': {
        const project = this.applyAction({
          type: 'export_to_canvas',
          clipIds: Array.isArray(args.clipIds) ? args.clipIds.map(String) : undefined,
          title: textArg('title'),
          assetId: textArg('assetId'),
        });
        const allClipIds = project.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id));
        const selected = Array.isArray(args.clipIds) && args.clipIds.length
          ? args.clipIds.map(String)
          : allClipIds;
        const firstClip = selected.length ? findClip(project, selected[0]).clip : undefined;
        const firstMedia = firstClip
          ? project.mediaLibrary.items.find((item) => item.id === firstClip.mediaId)
          : undefined;
        const exportDescriptor: ClipExportDescriptor = {
          ...(typeof args.assetId === 'string'
            ? { assetId: args.assetId }
            : firstMedia?.assetId
              ? { assetId: firstMedia.assetId }
              : {}),
          title: typeof args.title === 'string' && args.title.trim()
            ? args.title.trim()
            : firstMedia?.title || 'Clip export',
          sourceClipIds: selected,
        };
        return {
          project,
          revision: project.revision,
          export: exportDescriptor,
          editingResult: buildCreationEditingResultV1({
            status: 'completed',
            summary: '已生成回画布导出 descriptor（未修改时间线）。',
            revision: project.revision,
            requireMutation: false,
            evidence: [
              { kind: 'tool_completed', summary: 'clip_export_to_canvas', details: { sourceClipIds: selected } },
            ],
            issues: [],
          }),
        };
      }
      default:
        throw new Error(`Unknown clip tool ${name satisfies never}.`);
    }
  }
}

const hostsByProject = new Map<string, OscClipEditingHost>();
let testHost: OscClipEditingHost | undefined;

export function getOscClipEditingHost(): OscClipEditingHost {
  if (testHost) return testHost;
  const key = getClipProjectDocumentKey();
  let host = hostsByProject.get(key);
  if (!host) {
    host = new OscClipEditingHost(openClipProjectDocument(key), key);
    hostsByProject.set(key, host);
  }
  return host;
}

export function resetOscClipEditingHostForTests(host?: OscClipEditingHost): void {
  hostsByProject.clear();
  testHost = host;
}
