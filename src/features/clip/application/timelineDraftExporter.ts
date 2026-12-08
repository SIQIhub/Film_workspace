import { isTauri } from '@tauri-apps/api/core';
import { join, localDataDir } from '@tauri-apps/api/path';
import { strToU8, zipSync } from 'fflate';
import { saveAudioSourceToPath, saveImageSourceToPath, saveVideoSourceToPath } from '@/commands/image';
import { detectImageFacesNative, type DetectedFaceBox } from '@/commands/faceDetect';
import { readPortabilityTextFile, writePortabilityTextFile } from '@/commands/portability';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { readMediaBlob } from '@/features/canvas/application/media/resources';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { resolveFaceSafeSubtitlePlacement } from '@/features/canvas/siqi/video/subtitle-types';
import { drawCaption } from '@openreel/core/captions/caption-layout';
import type { AudioBufferSink, Input, InputAudioTrack, VideoSample, VideoSampleSink } from 'mediabunny';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import {
  clipFadeLevel,
  createDefaultDraftSettings,
  DEFAULT_COLOR_GRADING,
  drawClipFrame,
  getClipTrackRows,
  getVisibleClipTracks,
  orderClipPictureRows,
  type ClipMediaItem,
  type TimelineClip,
  type ClipProject,
} from '../domain/clipProject';
import { computeTimelineDurationSec, resolveDimensionsForAspectRatio } from '../domain/openreelEngineBridge';
import type { ClipExportDescriptor } from './oscClipEditingHost';

const SCAFFOLD_SUBDIRS = [
  'adjust_mask',
  'matting',
  'qr_upload',
  'smart_crop',
  'subdraft',
  'common_attachment',
] as const;

export interface TimelineDraftPackage {
  draftId: string;
  draftName: string;
  safeFolderName: string;
  windowsTargetPath: string;
  draftInfo: Record<string, unknown>;
  draftMetaInfo: Record<string, unknown>;
  rootMetaEntry: Record<string, unknown>;
  scaffoldFiles: Record<string, string>;
}

export interface TimelineDraftExportResult {
  ok: true;
  mode: 'tauri-installed' | 'zip-download';
  draftName: string;
  outputPath: string;
  zipFileName?: string;
  zipByteLength?: number;
  rootMetaRegistered: boolean;
  draftPackage: TimelineDraftPackage;
}

function sanitizeDraftFolderName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '_').trim() || '未命名草稿';
}

function secToMicros(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1_000_000));
}

export function buildTimelineDraftPackage(
  project: ClipProject,
  draftRootPath: string = '%LOCALAPPDATA%\\Open Storyboard Canvas\\User Data\\Projects\\com.lveditor.draft',
): TimelineDraftPackage {
  const settings = project.settings ?? createDefaultDraftSettings(project.name ?? '未命名主体');
  const draftName = settings.draftName || project.name || '未命名主体';
  const safeFolderName = sanitizeDraftFolderName(draftName);
  const sep = draftRootPath.includes('\\') ? '\\' : '/';
  const normalizedRoot = draftRootPath.replace(/[\\/]+$/, '');
  const draftFoldPath = `${normalizedRoot}${sep}${safeFolderName}`;
  const dims = resolveDimensionsForAspectRatio(settings.aspectRatio);
  const fps = settings.fps || 30;
  const durationSec = Math.max(computeTimelineDurationSec(project), 0);
  const durationMicros = secToMicros(durationSec);
  const nowSec = Math.floor(Date.now() / 1000);
  const nowMicros = Date.now() * 1000;
  const draftId = project.id.toUpperCase();

  const videoMaterials: Array<Record<string, unknown>> = [];
  const audioMaterials: Array<Record<string, unknown>> = [];
  const textMaterials: Array<Record<string, unknown>> = [];
  const speedMaterials: Array<Record<string, unknown>> = [];

  for (const media of project.mediaLibrary.items) {
    const ext = media.kind === 'image' ? 'png' : media.kind === 'audio' ? 'mp3' : 'mp4';
    const fileStem = sanitizeDraftFolderName(media.title ?? media.id);
    const resourcePath = `${draftFoldPath}${sep}Resources${sep}${fileStem}.${ext}`;
    const matDuration = secToMicros(media.durationSeconds ?? 5);

    if (media.kind === 'audio') {
      audioMaterials.push({
        id: media.id,
        name: media.title ?? media.id,
        path: resourcePath,
        duration: matDuration,
        type: 'extract_music',
      });
    } else {
      videoMaterials.push({
        id: media.id,
        material_name: media.title ?? media.id,
        path: resourcePath,
        duration: matDuration,
        width: media.width ?? dims.width,
        height: media.height ?? dims.height,
        type: media.kind === 'image' ? 'photo' : 'video',
      });
    }
  }

  const jyTracks = project.timeline.tracks
    .filter((track) => track.clips.length > 0)
    .map((track) => {
      const jyType =
        track.kind === 'audio'
          ? 'audio'
          : track.kind === 'subtitle'
            ? 'text'
            : 'video';

      const segments = [...track.clips]
        .sort((a, b) => a.start - b.start)
        .map((clip) => {
          const speedVal = clip.speed ?? 1;
          const speedId = `spd_${clip.id}`;
          speedMaterials.push({
            id: speedId,
            speed: speedVal,
            mode: 0,
            type: 'speed',
          });

          let materialId = clip.mediaId;
          if (jyType === 'text' || clip.subtitleText) {
            materialId = `txt_${clip.id}`;
            textMaterials.push({
              id: materialId,
              content: clip.subtitleText ?? '字幕',
              font_size: clip.subtitleStyle?.fontSize ?? 26,
              text_color: clip.subtitleStyle?.color ?? '#ffffff',
              type: 'subtitle',
            });
          }

          return {
            id: clip.id,
            material_id: materialId,
            extra_material_refs: [speedId],
            volume: clip.volume ?? 1,
            visible: !track.hidden,
            clip: {
              alpha: clip.opacity ?? 1,
              rotation: clip.transform?.rotation ?? 0,
              scale: {
                x: clip.transform?.scale ?? 1,
                y: clip.transform?.scale ?? 1,
              },
              transform: {
                x: (clip.transform?.x ?? 0) / dims.width,
                y: (clip.transform?.y ?? 0) / dims.height,
              },
            },
            source_timerange: {
              start: secToMicros(clip.inPoint ?? 0),
              duration: secToMicros(clip.duration * speedVal),
            },
            target_timerange: {
              start: secToMicros(clip.start),
              duration: secToMicros(clip.duration),
            },
          };
        });

      return {
        id: track.id,
        name: track.name ?? track.id,
        type: jyType,
        attribute: (track.muted ? 1 : 0) | (track.locked ? 2 : 0),
        segments,
      };
    });

  const draftInfo: Record<string, unknown> = {
    id: draftId,
    name: draftName,
    fps,
    duration: durationMicros,
    color_space: settings.colorSpace === 'Rec.2020 HDR' ? 1 : 0,
    canvas_config: {
      width: dims.width,
      height: dims.height,
      ratio: settings.aspectRatio,
    },
    materials: {
      videos: videoMaterials,
      audios: audioMaterials,
      texts: textMaterials,
      speeds: speedMaterials,
      canvases: [],
      transitions: [],
    },
    tracks: jyTracks,
  };

  const draftMetaMaterials = [
    ...videoMaterials.map((v) => ({
      id: v.id,
      file_Path: v.path,
      extra_info: v.material_name,
      duration: v.duration,
      width: v.width,
      height: v.height,
      metetype: v.type,
    })),
    ...audioMaterials.map((a) => ({
      id: a.id,
      file_Path: a.path,
      extra_info: a.name,
      duration: a.duration,
      metetype: 'music',
    })),
  ];

  const draftMetaInfo: Record<string, unknown> = {
    draft_id: draftId,
    draft_name: draftName,
    draft_fold_path: draftFoldPath,
    draft_root_path: normalizedRoot,
    tm_draft_create: nowMicros,
    tm_draft_modified: nowMicros,
    tm_duration: durationMicros,
    draft_materials: [
      {
        type: 0,
        value: draftMetaMaterials,
      },
    ],
  };

  const rootMetaEntry: Record<string, unknown> = {
    cloud_draft_cover: false,
    cloud_draft_sync: false,
    draft_cover: '',
    draft_fold_path: draftFoldPath,
    draft_id: draftId,
    draft_is_invisible: false,
    draft_json_file: `${draftFoldPath}${sep}draft_info.json`,
    draft_name: safeFolderName,
    draft_new_version: '',
    draft_root_path: normalizedRoot,
    draft_timeline_materials_size: 0,
    draft_type: '',
    streaming_edit_draft_ready: true,
    tm_draft_create: nowMicros,
    tm_draft_modified: nowMicros,
    tm_draft_removed: 0,
    tm_duration: durationMicros,
  };

  const videoResolution = dims.height >= 2160 ? 2160 : 1080;
  const scaffoldFiles: Record<string, string> = {
    'draft_agency_config.json': JSON.stringify({
      is_auto_agency_enabled: false,
      is_auto_agency_popup: false,
      is_single_agency_mode: false,
      marterials: null,
      use_converter: false,
      video_resolution: videoResolution,
    }),
    'draft_biz_config.json': JSON.stringify({
      timeline_settings: { [draftId]: { adsorb_enabled: true } },
    }),
    draft_settings: [
      '[General]',
      'ai_cover_agent_prompt_text=',
      'cloud_last_modify_platform=windows',
      'cover_editor_last_seek_time=0',
      `draft_create_time=${nowSec}`,
      `draft_last_edit_time=${nowSec}`,
      'real_edit_keys=1',
      `real_edit_seconds=${Math.round(durationSec)}`,
      '',
    ].join('\n'),
    'performance_opt_info.json': JSON.stringify({
      manual_cancle_precombine_segs: null,
      need_auto_precombine_segs: null,
    }),
    'timeline_layout.json': JSON.stringify({
      activeTimeline: draftId,
      dockItems: [
        {
          dockIndex: 0,
          ratio: 1,
          timelineIds: [draftId],
          timelineNames: ['时间线01'],
        },
      ],
      layoutOrientation: 1,
    }),
  };

  return {
    draftId,
    draftName,
    safeFolderName,
    windowsTargetPath: `%LOCALAPPDATA%\\Open Storyboard Canvas\\User Data\\Projects\\com.lveditor.draft\\${safeFolderName}`,
    draftInfo,
    draftMetaInfo,
    rootMetaEntry,
    scaffoldFiles,
  };
}

function triggerZipDownloadInBrowser(fileName: string, bytes: Uint8Array): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch {
    // Headless environments ignore anchor download errors.
  }
}

export async function exportProjectToTimelineDraft(project: ClipProject): Promise<TimelineDraftExportResult> {
  if (isTauri()) {
    try {
      const localAppData = await localDataDir();
      const draftRoot = await join(
        localAppData,
        'Open Storyboard Canvas',
        'User Data',
        'Projects',
        'com.lveditor.draft',
      );
      const pkg = buildTimelineDraftPackage(project, draftRoot);
      const draftDir = await join(draftRoot, pkg.safeFolderName);

      const draftInfoStr = JSON.stringify(pkg.draftInfo, null, 2);
      const draftMetaStr = JSON.stringify(pkg.draftMetaInfo, null, 2);

      await writePortabilityTextFile(await join(draftDir, 'draft_info.json'), draftInfoStr);
      await writePortabilityTextFile(await join(draftDir, 'draft_content.json'), draftInfoStr);
      await writePortabilityTextFile(await join(draftDir, 'draft_meta_info.json'), draftMetaStr);

      for (const [name, content] of Object.entries(pkg.scaffoldFiles)) {
        await writePortabilityTextFile(await join(draftDir, name), content);
      }

      for (const sub of SCAFFOLD_SUBDIRS) {
        await writePortabilityTextFile(await join(draftDir, sub, '.keep'), '');
      }

      const resourcesDir = await join(draftDir, 'Resources');
      await writePortabilityTextFile(await join(resourcesDir, '.keep'), '');
      for (const media of project.mediaLibrary.items) {
        if (!media.url) continue;
        const ext = media.kind === 'image' ? 'png' : media.kind === 'audio' ? 'mp3' : 'mp4';
        const fileStem = sanitizeDraftFolderName(media.title ?? media.id);
        const destPath = await join(resourcesDir, `${fileStem}.${ext}`);
        try {
          if (media.kind === 'image') {
            await saveImageSourceToPath(media.url, destPath);
          } else if (media.kind === 'audio') {
            await saveAudioSourceToPath(media.url, destPath);
          } else {
            await saveVideoSourceToPath(media.url, destPath);
          }
        } catch {
          // Skip unresolvable stub or remote placeholder URLs gracefully
        }
      }

      const rootMetaPath = await join(draftRoot, 'root_meta_info.json');
      let rootMeta: { all_draft_store: Array<Record<string, unknown>>; draft_ids: number; root_path: string } = {
        all_draft_store: [],
        draft_ids: 0,
        root_path: draftRoot,
      };
      try {
        const existingRaw = await readPortabilityTextFile(rootMetaPath);
        const parsed = JSON.parse(existingRaw) as Record<string, unknown>;
        if (parsed && Array.isArray(parsed.all_draft_store)) {
          rootMeta = {
            all_draft_store: parsed.all_draft_store as Array<Record<string, unknown>>,
            draft_ids: typeof parsed.draft_ids === 'number' ? parsed.draft_ids : 0,
            root_path: typeof parsed.root_path === 'string' ? parsed.root_path : draftRoot,
          };
        }
      } catch {
        // Fresh root_meta_info.json when Studio has not created one yet.
      }

      const existingIdx = rootMeta.all_draft_store.findIndex(
        (entry) => entry.draft_fold_path === draftDir || entry.draft_name === pkg.safeFolderName,
      );
      if (existingIdx >= 0) {
        rootMeta.all_draft_store[existingIdx] = {
          ...rootMeta.all_draft_store[existingIdx],
          ...pkg.rootMetaEntry,
          draft_fold_path: draftDir,
          draft_json_file: await join(draftDir, 'draft_info.json'),
          draft_root_path: draftRoot,
        };
      } else {
        rootMeta.all_draft_store.push({
          ...pkg.rootMetaEntry,
          draft_fold_path: draftDir,
          draft_json_file: await join(draftDir, 'draft_info.json'),
          draft_root_path: draftRoot,
        });
      }
      rootMeta.draft_ids = rootMeta.all_draft_store.length + 1;
      await writePortabilityTextFile(rootMetaPath, JSON.stringify(rootMeta, null, 2));

      return {
        ok: true,
        mode: 'tauri-installed',
        draftName: pkg.draftName,
        outputPath: draftDir,
        rootMetaRegistered: true,
        draftPackage: pkg,
      };
    } catch {
      // Fall through to portable ZIP bundle if local disk path is unavailable.
    }
  }

  const pkg = buildTimelineDraftPackage(project);
  const prefix = `${pkg.safeFolderName}/`;
  const zipEntries: Record<string, Uint8Array> = {
    [`${prefix}draft_info.json`]: strToU8(JSON.stringify(pkg.draftInfo, null, 2)),
    [`${prefix}draft_content.json`]: strToU8(JSON.stringify(pkg.draftInfo, null, 2)),
    [`${prefix}draft_meta_info.json`]: strToU8(JSON.stringify(pkg.draftMetaInfo, null, 2)),
    'root_meta_entry.json': strToU8(JSON.stringify(pkg.rootMetaEntry, null, 2)),
    '安装说明.txt': strToU8(
      [
        `时间线工程草稿包：${pkg.draftName}`,
        `目标草稿目录：${pkg.windowsTargetPath}`,
        '',
        '安装方式：',
        `1. 将「${pkg.safeFolderName}」文件夹复制到 ${pkg.windowsTargetPath}`,
        '2. 将 root_meta_entry.json 条目合并到 com.lveditor.draft\\root_meta_info.json 的 all_draft_store 数组，重新加载草稿目录即可识别。',
      ].join('\n'),
    ),
  };

  for (const [name, content] of Object.entries(pkg.scaffoldFiles)) {
    zipEntries[`${prefix}${name}`] = strToU8(content);
  }
  for (const sub of SCAFFOLD_SUBDIRS) {
    zipEntries[`${prefix}${sub}/.keep`] = new Uint8Array(0);
  }

  const zipBytes = zipSync(zipEntries, { level: 6 });
  const zipFileName = `${pkg.safeFolderName}.timeline-draft.zip`;
  triggerZipDownloadInBrowser(zipFileName, zipBytes);

  return {
    ok: true,
    mode: 'zip-download',
    draftName: pkg.draftName,
    outputPath: pkg.windowsTargetPath,
    zipFileName,
    zipByteLength: zipBytes.byteLength,
    rootMetaRegistered: true,
    draftPackage: pkg,
  };
}

export interface ClipDeliverToCanvasResult {
  exportDescriptor: ClipExportDescriptor;
  deliveredNodeId: string | null;
  videoUrl: string;
  durationSeconds: number;
  title: string;
}

type ExportMedia = {
  image?: ImageBitmap;
  video?: VideoSampleSink;
  audio?: InputAudioTrack;
  start: number;
  videoEnd?: number;
  audioEnd?: number;
  width: number;
  height: number;
};

const clipSpeed = (clip: TimelineClip) => clip.speed ?? 1;
const clipEnd = (clip: TimelineClip) => clip.start + clip.duration;
const clipFrames = (time: number, fps: number) => Math.ceil(time * fps - 1e-6);
const sourceTime = (clip: TimelineClip, time: number) => (clip.inPoint ?? 0) + (time - clip.start) * clipSpeed(clip);

function* clipTimestamps(clip: TimelineClip, fps: number, offset: number) {
  for (let frame = clipFrames(clip.start, fps); frame < clipFrames(clipEnd(clip), fps); frame++) {
    const time = sourceTime(clip, frame / fps);
    if (clip.outPoint !== undefined && time >= clip.outPoint + 0.001) throw new Error('片段超出了所选源素材范围');
    yield offset + time;
  }
}

async function mixClipAudio(
  rows: readonly { clip: TimelineClip; audio: InputAudioTrack; media: ExportMedia }[],
  Sink: typeof AudioBufferSink, duration: number,
) {
  if (typeof OfflineAudioContext === 'undefined') throw new Error('当前环境无法混合时间线音频');
  const rate = 48000;
  const context = new OfflineAudioContext(2, Math.ceil(duration * rate), rate);
  for (const { clip, audio, media } of rows) {
    if (!await audio.canDecode() || await audio.getNumberOfChannels() > 2) throw new Error('存在无法解码或超过双声道的时间线音频');
    const gain = context.createGain();
    gain.connect(context.destination);
    const volume = clip.volume ?? 1;
    const points = new Set([0, clip.duration]);
    const enter = clip.fade?.fadeInSec ?? 0;
    const leave = clip.fade?.fadeOutSec ?? 0;
    if (enter + leave > clip.duration) points.add(clip.duration * enter / (enter + leave));
    else { points.add(enter); points.add(clip.duration - leave); }
    for (const point of [...points].sort((a, b) => a - b)) {
      gain.gain.linearRampToValueAtTime(volume * clipFadeLevel(clip, point), clip.start + point);
    }
    const start = media.start + (clip.inPoint ?? 0);
    const end = media.start + Math.min(clip.outPoint ?? Infinity, sourceTime(clip, clipEnd(clip)));
    const sink = new Sink(audio);
    const schedule = ({ buffer, timestamp, duration: seconds }: { buffer: AudioBuffer; timestamp: number; duration: number }) => {
      const from = Math.max(start, timestamp);
      const until = Math.min(end, timestamp + seconds);
      if (until <= from) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = clipSpeed(clip);
      source.connect(gain);
      source.start(clip.start + (from - start) / clipSpeed(clip), from - timestamp, until - from);
    };
    const first = await sink.getBuffer(start);
    if (first) schedule(first);
    for await (const buffer of sink.buffers(start, end)) {
      if (!first || buffer.timestamp !== first.timestamp) schedule(buffer);
    }
  }
  return await context.startRendering();
}

function applyClipPicture(
  ctx: CanvasRenderingContext2D, dims: { width: number; height: number }, media: ExportMedia,
  sampled: VideoSample | null, clip: TimelineClip, time: number,
) {
  try {
    const grading = clip.colorGrading ?? DEFAULT_COLOR_GRADING;
    if (typeof ctx.filter !== 'string' && Object.entries(DEFAULT_COLOR_GRADING).some(([key, value]) =>
      grading[key as keyof typeof DEFAULT_COLOR_GRADING] !== value)) throw new Error('当前环境无法渲染片段调色');
    drawClipFrame(ctx, dims, media, clip, time, (x, y, width, height) => {
      if (sampled) sampled.draw(ctx, x, y, width, height);
      else if (media.image) ctx.drawImage(media.image, x, y, width, height);
      else throw new Error('片段在指定位置没有可读画面');
    });
  } finally {
    sampled?.close();
  }
}

export async function exportTimelineAndDeliverToCanvas(
  project: ClipProject,
  options: {
    title?: string;
    onProgress?: (percent: number) => void;
  } = {},
): Promise<ClipDeliverToCanvasResult> {
  const settings = project.settings ?? createDefaultDraftSettings(project.name ?? '未命名主体');
  const exportTitle = options.title?.trim() || `${settings.draftName} - 导出成片.mp4`;
  const projectId = useProjectStore.getState().currentProjectId;
  if (!projectId) throw new Error('请先打开要交付成片的画布项目');
  const rows = getClipTrackRows(getVisibleClipTracks(project));
  const captions = rows.filter(({ track, clip }) => track.kind === 'subtitle' && clip.subtitleText?.trim()).map(({ clip }) => clip);
  const visual = rows.filter(({ track }) => track.kind !== 'audio' && track.kind !== 'subtitle');
  if (!visual.length) throw new Error('时间线没有可导出的画面');
  if (project.timeline.creationIntents?.some(intent => intent.status !== 'filled')) throw new Error('请先完成或移除待生成片段');
  if (settings.colorSpace !== 'Rec.709 SDR' || rows.some(({ clip }) => clip.transitionIn?.durationSec && clip.transitionIn.type !== 'none')) {
    throw new Error('成片暂不支持 HDR 或当前转场，请调整时间线或导出剪辑草稿');
  }
  const faceDetection = isTauri();
  if (!faceDetection && rows.some(({ clip }) => clip.subtitleText?.trim() && clip.subtitleStyle?.faceSafePlacement !== false)) {
    throw new Error('字幕避脸需要桌面版。关闭该字幕的避脸选项后可在此处导出。');
  }
  if (typeof VideoEncoder === 'undefined') throw new Error('当前环境无法编码成片');

  const bunny = await import('mediabunny');
  const target = new bunny.BufferTarget();
  const output = new bunny.Output({ format: new bunny.Mp4OutputFormat(), target });
  const dims = resolveDimensionsForAspectRatio(settings.aspectRatio);
  const frames = clipFrames(rows.reduce((end, { clip }) => Math.max(end, clipEnd(clip)), 0), settings.fps);
  const duration = frames / settings.fps;
  const screen = document.createElement('canvas');
  const sampleCanvas = document.createElement('canvas');
  screen.width = dims.width; screen.height = dims.height;
  sampleCanvas.width = 320; sampleCanvas.height = Math.round(320 * dims.height / dims.width);
  const ctx = screen.getContext('2d', { alpha: false });
  const sampleCtx = sampleCanvas.getContext('2d');
  if (!ctx || !sampleCtx) throw new Error('当前环境无法渲染时间线画面');
  const mediaById = new Map<string, ExportMedia>();
  const audioRows: { clip: TimelineClip; audio: InputAudioTrack; media: ExportMedia }[] = [];
  const videoRows: { clip: TimelineClip; media: ExportMedia; iterator?: ReturnType<VideoSampleSink['samplesAtTimestamps']> }[] = [];
  let previousFaceKey = '';
  let faces: DetectedFaceBox[] = [];
  const inputs: Input[] = [];
  let tasks: Promise<void>[] = [];
  const load = async (asset: ClipMediaItem): Promise<ExportMedia> => {
    if (!asset.url) throw new Error('片段缺少实际素材：' + (asset.title || asset.id));
    const blob = await readMediaBlob(asset.url, undefined, asset.kind === 'audio');
    if (asset.kind === 'image') {
      const image = await createImageBitmap(blob);
      return { image, start: 0, width: image.width, height: image.height };
    }
    const input = new bunny.Input({ source: new bunny.BlobSource(blob), formats: bunny.ALL_FORMATS });
    inputs.push(input);
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getAudioTracks()]);
    if (audio.length > 1) throw new Error('素材包含多个独立音频流，请先选择所需音轨：' + (asset.title || asset.id));
    return { video: video ? new bunny.VideoSampleSink(video) : undefined, audio: audio[0],
      start: Math.max(0, await input.getFirstTimestamp()), videoEnd: await video?.computeDuration(), width: video ? await video.getDisplayWidth() : 0,
      height: video ? await video.getDisplayHeight() : 0 };
  };
  try {
    for (const { track, clip } of orderClipPictureRows(rows)) {
      if (track.kind === 'subtitle') continue;
      const asset = project.mediaLibrary.items.find(item => item.id === clip.mediaId);
      if (!asset) throw new Error('片段缺少实际素材：' + (clip.label || clip.id));
      const media = mediaById.get(asset.id) ?? await load(asset);
      mediaById.set(asset.id, media);
      if (track.kind !== 'audio') {
        if (!media.image && !media.video) throw new Error('片段没有可读的画面：' + (asset.title || asset.id));
        if (media.videoEnd !== undefined && media.start + sourceTime(clip, clipEnd(clip)) > media.videoEnd + 1 / settings.fps) {
          throw new Error('片段超出了实际源素材的时长：' + (asset.title || asset.id));
        }
        videoRows.push({ clip, media, iterator: media.video?.samplesAtTimestamps(clipTimestamps(clip, settings.fps, media.start)) });
      } else {
        if (!media.audio) throw new Error('音频片段没有可读音轨：' + (asset.title || asset.id));
        media.audioEnd ??= await media.audio.computeDuration();
        const sourceEnd = Math.min(media.audioEnd - media.start, clip.outPoint ?? Infinity);
        if (sourceTime(clip, clipEnd(clip)) > sourceEnd + 1 / settings.fps) {
          throw new Error('音频片段超出了实际源素材的时长：' + (asset.title || asset.id));
        }
      }
      if (media.audio && !track.muted && (clip.volume ?? 1) > 0) audioRows.push({ clip, audio: media.audio, media });
    }
    const video = new bunny.CanvasSource(screen, { codec: 'avc', quality: new bunny.Quality('high') });
    output.addVideoTrack(video, { frameRate: settings.fps });
    const audio = audioRows.length ? new bunny.AudioBufferSource({ codec: 'aac', quality: new bunny.Quality('high') }) : null;
    if (audio && !await bunny.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 })) throw new Error('当前环境无法编码 AAC 音轨');
    if (audio) output.addAudioTrack(audio);
    await output.start();
    const render = async () => {
      for (let frame = 0; frame < frames; frame++) {
        const time = frame / settings.fps;
        const active = videoRows.filter(row => frame >= clipFrames(row.clip.start, settings.fps) && frame < clipFrames(clipEnd(row.clip), settings.fps));
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, screen.width, screen.height);
        for (const row of active) {
          const sampled = await row.iterator?.next();
          applyClipPicture(ctx, dims, row.media, sampled?.value ?? null, row.clip, time);
        }
        const cues = captions.filter(clip => time >= clip.start && time < clipEnd(clip));
        const topClip = active.at(-1)?.clip;
        if (!cues.length && topClip?.subtitleText?.trim()) cues.push(topClip);
        if (faceDetection && active.length && cues.some(clip => clip.subtitleStyle?.faceSafePlacement !== false)) {
          const key = active.map(row => row.clip.id).join('/') + ':' + Math.floor(time * 4);
          if (previousFaceKey !== key) {
            sampleCtx.drawImage(screen, 0, 0, sampleCanvas.width, sampleCanvas.height);
            ({ faces } = await detectImageFacesNative({ source: sampleCanvas.toDataURL('image/jpeg', 0.75) }));
            previousFaceKey = key;
          }
        } else { previousFaceKey = ''; faces = []; }
        for (const cue of cues) {
          const style = cue.subtitleStyle;
          const band = resolveFaceSafeSubtitlePlacement(style?.position ?? 'bottom', faces, style?.faceSafePlacement !== false).resolvedBand;
          const line = band === 'top' ? 6 : band === 'center' ? 50 : band === 'bottom-low' ? 98 : 92;
          drawCaption(ctx, { id: cue.id, text: cue.subtitleText!, startTime: cue.start, endTime: clipEnd(cue),
            style: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif', fontSize: style?.fontSize ?? 26,
              color: style?.color ?? '#fff', backgroundColor: 'rgba(0,0,0,' + (style?.bgOpacity ?? 0.55) + ')', position: style?.position ?? 'bottom' },
            cueSettings: { line, snapToLines: false, lineAlign: band === 'top' ? 'start' : band === 'center' ? 'center' : 'end', size: 86 } },
          dims.width, dims.height);
        }
        await video.add(time, 1 / settings.fps);
        options.onProgress?.(Math.round((frame + 1) * 95 / frames));
      }
      video.close();
    };
    tasks = [render()];
    if (audio) tasks.push(mixClipAudio(audioRows, bunny.AudioBufferSink, duration).then(async mixed => {
      await audio.add(mixed);
      audio.close();
    }));
    await Promise.all(tasks);
    await output.finalize();
  } catch (error) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => undefined);
    await Promise.allSettled(tasks);
    throw error;
  } finally {
    for (const row of videoRows) await row.iterator?.return();
    inputs.forEach(input => input.dispose());
    mediaById.forEach(media => media.image?.close());
  }
  if (!target.buffer?.byteLength) throw new Error('成片没有可用的文件内容');
  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  const resultMedia = new bunny.Input({ source: new bunny.BlobSource(blob), formats: bunny.ALL_FORMATS });
  const durationSeconds = await (async () => {
    const track = await resultMedia.getPrimaryVideoTrack();
    const length = await resultMedia.computeDuration();
    if (!track || await track.getDisplayWidth() !== dims.width || await track.getDisplayHeight() !== dims.height
      || audioRows.length && !await resultMedia.getPrimaryAudioTrack()
      || !Number.isFinite(length) || Math.abs(length - duration) > 1 / settings.fps) throw new Error('实际成片的画幅、时长或音轨校验失败');
    return length;
  })().finally(() => resultMedia.dispose());
  const videoUrl = await persistAssetBlob(blob);
  const projectStore = useProjectStore.getState();
  if (projectStore.currentProjectId !== projectId) throw new Error('原画布已关闭，未将成片写入其他项目');
  const canvas = useCanvasStore.getState();
  const maxX = canvas.nodes.reduce((max, node) => Math.max(max, node.position.x + (node.measured?.width ?? node.width ?? 360)), 120);
  const cardW = settings.aspectRatio === '9:16' ? 240 : 384;
  const sourceClipIds = rows.map(({ clip }) => clip.id);
  const [deliveredNodeId] = canvas.addNodesBatch([{
    type: CANVAS_NODE_TYPES.video,
    position: { x: maxX + 64, y: canvas.nodes[0]?.position.y ?? 140 },
    dimensions: { width: cardW, height: Math.round(cardW * dims.height / dims.width) },
    data: { displayName: exportTitle, videoUrl, aspectRatio: settings.aspectRatio, durationSeconds, sourceClipIds },
  }]);
  if (!deliveredNodeId) throw new Error('成片未写入画布');
  await projectStore.waitForProjectPersistence(projectId, true);
  options.onProgress?.(100);
  const exportDescriptor: ClipExportDescriptor = { title: exportTitle, sourceClipIds };

  const result: ClipDeliverToCanvasResult = {
    exportDescriptor,
    deliveredNodeId,
    videoUrl,
    durationSeconds,
    title: exportTitle,
  };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('clip-studio.deliver', { detail: result }));
  }

  return result;
}
