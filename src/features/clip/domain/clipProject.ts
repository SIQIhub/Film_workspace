import { z } from 'zod';

const transformSchema = z.object({
  x: z.number(),
  y: z.number(),
  scale: z.number().positive(),
  rotation: z.number(),
  fit: z.enum(['cover', 'contain']).optional(),
}).strict();

const colorGradingSchema = z.object({
  brightness: z.number(),
  contrast: z.number(),
  saturation: z.number(),
  temperature: z.number(),
}).strict();

const clipTransitionSchema = z.object({
  type: z.enum(['none', 'dissolve', 'fade-black', 'wipe-left', 'zoom-in', 'match-cut']),
  durationSec: z.number().min(0),
}).strict();

const clipFadeSchema = z.object({
  fadeInSec: z.number().min(0),
  fadeOutSec: z.number().min(0),
}).strict();

const subtitleStyleSchema = z.object({
  fontSize: z.number().positive(),
  color: z.string().min(1),
  bgOpacity: z.number().min(0).max(1),
  position: z.enum(['bottom', 'center', 'top']),
  faceSafePlacement: z.boolean().optional(),
}).strict();

const mediaItemSchema = z.object({
  id: z.string().min(1),
  assetId: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  title: z.string().optional(),
  durationSeconds: z.number().positive().optional(),
  sourceNodeId: z.string().min(1).optional(),
  kind: z.enum(['video', 'image', 'audio']).optional(),
  thumbnailUrl: z.string().min(1).optional(),
  filmstripUrls: z.array(z.string().min(1)).optional(),
  waveformPeaks: z.array(z.number()).optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  fps: z.number().positive().optional(),
  isAigc: z.boolean().optional(),
  prompt: z.string().optional(),
  modelId: z.string().optional(),
}).strict();

const timelineClipSchema = z.object({
  id: z.string().min(1),
  mediaId: z.string().min(1),
  start: z.number().min(0),
  duration: z.number().positive(),
  inPoint: z.number().min(0).optional(),
  outPoint: z.number().min(0).optional(),
  volume: z.number().min(0).max(4).optional(),
  speed: z.number().positive().max(16).optional(),
  opacity: z.number().min(0).max(1).optional(),
  transform: transformSchema.optional(),
  colorGrading: colorGradingSchema.optional(),
  transitionIn: clipTransitionSchema.optional(),
  fade: clipFadeSchema.optional(),
  subtitleText: z.string().optional(),
  subtitleStyle: subtitleStyleSchema.optional(),
  groupRefId: z.string().min(1).optional(),
  label: z.string().optional(),
}).strict();

const trackSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  kind: z.enum(['video', 'creation', 'subtitle', 'audio']).optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  clips: z.array(timelineClipSchema),
}).strict();

export const creationIntentSchema = z.object({
  id: z.string().min(1),
  trackId: z.string().min(1),
  kind: z.enum(['video', 'image', 'audio', 'subtitle', 'group']),
  start: z.number().min(0),
  duration: z.number().positive(),
  label: z.string().min(1),
  status: z.enum(['pending', 'generating', 'filled', 'error']),
  progressPercent: z.number().min(0).max(100).optional(),
  prompt: z.string().optional(),
  genMediaType: z.enum(['video', 'image']).optional(),
  genMode: z.enum(['free', 'local-edit']).optional(),
  referenceMode: z.enum(['omni', 'first-last', 'motion']).optional(),
  modelId: z.string().optional(),
  referenceAssetIds: z.array(z.string().min(1)).optional(),
  transform: transformSchema.optional(),
  filledClipId: z.string().min(1).optional(),
  generationNodeId: z.string().min(1).optional(),
  generationJobId: z.string().min(1).optional(),
  errorMessage: z.string().optional(),
}).strict();

const clipBindingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('subject'),
    nodeId: z.string().min(1),
    compositionId: z.string().min(1).optional(),
  }).strict(),
  z.object({
    kind: z.literal('type-group'),
    parentId: z.string().min(1),
    typeKey: z.string().min(1),
  }).strict(),
]);

const groupMemberMaterialSchema = z.object({
  id: z.string().min(1),
  mediaId: z.string().min(1).optional(),
  nodeId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  title: z.string().min(1),
  kind: z.enum(['video', 'image', 'audio']),
  durationSeconds: z.number().positive(),
  thumbnailUrl: z.string().min(1).optional(),
  removedFromTimeline: z.boolean().optional(),
}).strict();

export const draftSettingsSchema = z.object({
  draftName: z.string().min(1),
  savePath: z.string().min(1),
  colorSpace: z.enum(['Rec.709 SDR', 'Rec.2020 HDR']),
  fps: z.number().positive(),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3']),
  proxyEnabled: z.boolean().optional(),
}).strict();

export const clipGroupDescriptorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  clipRole: z.enum(['group', 'assembly']),
  binding: clipBindingSchema.optional(),
  memberMaterials: z.array(groupMemberMaterialSchema),
  tracks: z.array(trackSchema),
  creationIntents: z.array(creationIntentSchema),
  settings: draftSettingsSchema.optional(),
}).strict();

export const clipProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  settings: draftSettingsSchema.optional(),
  mediaLibrary: z.object({ items: z.array(mediaItemSchema) }).strict(),
  timeline: z.object({
    tracks: z.array(trackSchema),
    creationIntents: z.array(creationIntentSchema).optional(),
  }).strict(),
  clipGroups: z.array(clipGroupDescriptorSchema).optional(),
  openGroupIds: z.array(z.string().min(1)).optional(),
  activeGroupId: z.string().min(1).optional(),
  revision: z.number().int().nonnegative(),
}).strict();

export type ClipTransform = z.infer<typeof transformSchema>;
export type ClipColorGrading = z.infer<typeof colorGradingSchema>;
export type ClipTransitionSpec = z.infer<typeof clipTransitionSchema>;
export type ClipFadeSpec = z.infer<typeof clipFadeSchema>;
export type ClipSubtitleStyle = z.infer<typeof subtitleStyleSchema>;
export type ClipMediaItem = z.infer<typeof mediaItemSchema>;
export type TimelineClip = z.infer<typeof timelineClipSchema>;
export type ClipTrack = z.infer<typeof trackSchema>;
export type ClipCreationIntent = z.infer<typeof creationIntentSchema>;
export type ClipBinding = z.infer<typeof clipBindingSchema>;
export type ClipGroupMemberMaterial = z.infer<typeof groupMemberMaterialSchema>;
export type ClipDraftSettings = z.infer<typeof draftSettingsSchema>;
export type ClipGroupDescriptor = z.infer<typeof clipGroupDescriptorSchema>;
export type ClipProject = z.infer<typeof clipProjectSchema>;

export const DEFAULT_TRACK_ID = 'main' as const;
export const CREATION_TRACK_ID = 'track-ai-creation' as const;
export const SUBTITLE_TRACK_ID = 'track-subtitle' as const;
export const AUDIO_TRACK_ID = 'track-audio' as const;

export function getVisibleClipTracks(project: ClipProject) {
  const tracks = project.timeline.tracks.filter(track => !track.hidden && track.kind !== 'creation' && track.id !== CREATION_TRACK_ID)
    .map((track): ClipTrack => ({ ...track, kind: track.kind ?? (track.id === SUBTITLE_TRACK_ID ? 'subtitle' : track.id === AUDIO_TRACK_ID ? 'audio' : 'video') }));
  return tracks.some(track => track.solo) ? tracks.filter(track => track.solo || track.kind === 'subtitle') : tracks;
}

export function getClipTrackRows(tracks: readonly ClipTrack[]) {
  return tracks.flatMap(track => track.clips.map(clip => ({ track, clip })));
}

export function orderClipPictureRows<T extends { track: ClipTrack }>(rows: readonly T[]) {
  return [...rows].reverse().sort((a, b) => Number(b.track.id === DEFAULT_TRACK_ID) - Number(a.track.id === DEFAULT_TRACK_ID));
}

export const DEFAULT_CLIP_TRANSFORM: ClipTransform = Object.freeze({
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
});

export interface FaceBoxNormLike {
  normX: number;
  normY: number;
  normW: number;
  normH: number;
  confidence?: number;
}

type FrameLayout = { x: number; y: number; width: number; height: number };

function rotationAxes(degrees: number) {
  const radians = degrees * Math.PI / 180;
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

function rotatedViewport(width: number, height: number, cos: number, sin: number) {
  return {
    width: width * Math.abs(cos) + height * Math.abs(sin),
    height: width * Math.abs(sin) + height * Math.abs(cos),
  };
}

/** Layout is in output pixels. Rotation is applied around the returned frame center. */
export function getClipFrameLayout(
  sourceWidth: number, sourceHeight: number, outputWidth: number, outputHeight: number,
  transform: ClipTransform = DEFAULT_CLIP_TRANSFORM, mode = transform.fit ?? 'contain',
): FrameLayout {
  const { cos, sin } = rotationAxes(transform.rotation);
  const output = mode === 'cover'
    ? rotatedViewport(outputWidth, outputHeight, cos, sin) : { width: outputWidth, height: outputHeight };
  const fit = mode === 'cover' ? Math.max : Math.min;
  const scale = fit(output.width / sourceWidth, output.height / sourceHeight) * transform.scale;
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return { width, height, x: (outputWidth - width) / 2 + transform.x, y: (outputHeight - height) / 2 + transform.y };
}

export function projectClipFaces(
  faces: readonly FaceBoxNormLike[], layout: FrameLayout, outputWidth: number, outputHeight: number,
): FaceBoxNormLike[] {
  return faces.map(face => ({
    confidence: face.confidence,
    normX: (layout.x + face.normX * layout.width) / outputWidth,
    normY: (layout.y + face.normY * layout.height) / outputHeight,
    normW: face.normW * layout.width / outputWidth,
    normH: face.normH * layout.height / outputHeight,
  }));
}

export function computeFaceCenteredReframeTransform(
  faces: readonly FaceBoxNormLike[],
  baseTransform: ClipTransform = DEFAULT_CLIP_TRANSFORM,
  sourceWidth?: number,
  sourceHeight?: number,
  outputWidth = 1080,
  outputHeight = 1920,
): ClipTransform {
  const score = (face: FaceBoxNormLike) => face.normW * face.normH * (face.confidence ?? 1);
  const primary = faces.reduce<FaceBoxNormLike | undefined>((best, face) => (
    face.normW > 0 && face.normH > 0 && (!best || score(face) > score(best)) ? face : best
  ), undefined);
  if (!primary || !sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) return baseTransform;

  const transform = { ...baseTransform, fit: 'cover' as const, scale: Math.max(1, baseTransform.scale) };
  const { width, height } = getClipFrameLayout(sourceWidth, sourceHeight, outputWidth, outputHeight, transform);
  const { cos, sin } = rotationAxes(transform.rotation);
  const viewport = rotatedViewport(outputWidth, outputHeight, cos, sin);
  const limit = (offset: number, room: number) => Math.max(-room, Math.min(room, offset));
  const centerX = Math.max(0, Math.min(1, primary.normX + primary.normW / 2));
  const centerY = Math.max(0, Math.min(1, primary.normY + primary.normH / 2));
  const shiftX = (0.5 - centerX) * width * cos - (0.5 - centerY) * height * sin;
  const localX = limit(shiftX * cos + transform.y * sin, Math.max(0, (width - viewport.width) / 2));
  const localY = limit(-shiftX * sin + transform.y * cos, Math.max(0, (height - viewport.height) / 2));
  return { ...transform, x: localX * cos - localY * sin, y: localX * sin + localY * cos };
}

export const DEFAULT_COLOR_GRADING: ClipColorGrading = Object.freeze({
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
});

export function clipFadeLevel(clip: TimelineClip, elapsed: number) {
  const enter = clip.fade?.fadeInSec || 0;
  const leave = clip.fade?.fadeOutSec || 0;
  return Math.min(1, enter ? elapsed / enter : 1, leave ? (clip.duration - elapsed) / leave : 1);
}

export function clipColorFilter(grading = DEFAULT_COLOR_GRADING) {
  return `brightness(${1 + grading.brightness / 100}) contrast(${1 + grading.contrast / 100}) saturate(${1 + grading.saturation / 100}) hue-rotate(${grading.temperature * 0.4}deg)`;
}

export function drawClipFrame(
  ctx: CanvasRenderingContext2D, output: { width: number; height: number },
  source: { width: number; height: number }, clip: TimelineClip, time: number,
  draw: (x: number, y: number, width: number, height: number) => void,
) {
  const transform = clip.transform ?? DEFAULT_CLIP_TRANSFORM;
  const layout = getClipFrameLayout(source.width, source.height, output.width, output.height, transform);
  ctx.save();
  try {
    ctx.globalAlpha = (clip.opacity ?? 1) * clipFadeLevel(clip, time - clip.start);
    ctx.filter = clipColorFilter(clip.colorGrading);
    ctx.translate(layout.x + layout.width / 2, layout.y + layout.height / 2);
    ctx.rotate(transform.rotation * Math.PI / 180);
    draw(-layout.width / 2, -layout.height / 2, layout.width, layout.height);
  } finally {
    ctx.restore();
  }
}

export function buildDefaultTimelineDraftSavePath(draftName: string): string {
  const safe = draftName.replace(/[\\/:*?"<>|]+/g, '_').trim() || '未命名草稿';
  return `%LOCALAPPDATA%/Open Storyboard Canvas/User Data/Projects/com.lveditor.draft/${safe}`;
}

export function createDefaultDraftSettings(draftName: string = '未命名主体'): ClipDraftSettings {
  return {
    draftName,
    savePath: buildDefaultTimelineDraftSavePath(draftName),
    colorSpace: 'Rec.709 SDR',
    fps: 30,
    aspectRatio: '16:9',
    proxyEnabled: false,
  };
}

export function createDefaultMultiTracks(mainClips: TimelineClip[] = []): ClipTrack[] {
  return [
    {
      id: CREATION_TRACK_ID,
      name: 'AI 待生成轨',
      kind: 'creation',
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      clips: [],
    },
    {
      id: DEFAULT_TRACK_ID,
      name: '视频轨 1',
      kind: 'video',
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      clips: mainClips,
    },
    {
      id: SUBTITLE_TRACK_ID,
      name: '字幕轨',
      kind: 'subtitle',
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      clips: [],
    },
    {
      id: AUDIO_TRACK_ID,
      name: '音频轨',
      kind: 'audio',
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      clips: [],
    },
  ];
}

export function createEmptyClipProject(id: string = globalThis.crypto.randomUUID()): ClipProject {
  return {
    id,
    mediaLibrary: { items: [] },
    timeline: { tracks: [{ id: DEFAULT_TRACK_ID, clips: [] }] },
    revision: 0,
  };
}

export function parseClipProject(input: unknown): ClipProject {
  return clipProjectSchema.parse(input);
}
