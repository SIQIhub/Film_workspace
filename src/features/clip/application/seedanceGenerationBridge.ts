import {
  CANVAS_NODE_TYPES,
  type AiAudioNodeData,
  type AiVideoNodeData,
  type CanvasNode,
  type ExportImageNodeData,
  type ImageEditNodeData,
  type TagGroupNodeData,
  type VideoNodeData,
} from '@/features/canvas/domain/canvasNodes';
import { getAssetDisplaySource, persistAssetMedia } from '@/features/assets/application/assetMediaStorage';
import { resolveImageDisplayUrl } from '@/features/canvas/application/imageData';
import { buildImageModelCatalog } from '@/features/canvas/application/modelCatalog';
import { buildVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';
import { readVideoSourceMetadata } from '@/features/canvas/application/videoUpload';
import { readAudioSourceMetadata } from '@/features/canvas/application/audioUpload';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { useSettingsStore } from '@/stores/settingsStore';
import { submitNodeGeneration } from '@/features/canvas/application/generation';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import type { ClipCreationIntent, ClipProject } from '../domain/clipProject';
import { updateCreationIntent } from '../domain/openreelEngineBridge';
import { getOscClipEditingHost } from './oscClipEditingHost';

export interface CanvasDiscoveredAsset {
  id: string;
  nodeId: string;
  title: string;
  kind: 'video' | 'image' | 'audio';
  url: string;
  thumbnailUrl?: string;
  assetId?: string;
  durationSeconds: number;
  groupLabel?: string;
}

export const SEEDANCE_REFERENCE_MODES = Object.freeze([
  { id: 'omni' as const, label: '全能参考' },
  { id: 'first-last' as const, label: '首尾帧参考' },
  { id: 'motion' as const, label: '动作参考' },
]);

/**
 * Discovers existing video, image, and storyboard assets on the active OSC canvas
 * (or the latest saved project if opened from the standalone `#/clip` view)
 * so the Clip Studio `导入 -> 素材` browser and `Seedance 2.0` `[+ 参考]` picker automatically sync with the canvas.
 */
export function discoverCanvasMediaCandidates(): CanvasDiscoveredAsset[] {
  try {
    const canvasNodes = useCanvasStore.getState().nodes;
    let sourceNodes: readonly CanvasNode[] = canvasNodes;
    if (sourceNodes.length === 0) {
      const currentProj = useProjectStore.getState().getCurrentProject?.();
      if (currentProj?.nodes?.length) {
        sourceNodes = currentProj.nodes;
      }
    }

    const groupMembership = new Map<string, string>();
    for (const node of sourceNodes) {
      if (node.type === CANVAS_NODE_TYPES.tagGroup) {
        const gData = node.data as TagGroupNodeData;
        for (const memberId of gData.memberNodeIds ?? []) {
          groupMembership.set(memberId, gData.label || node.data.displayName || '画布分组');
        }
      }
    }

    const slots = getOscClipEditingHost().getProject().timeline.creationIntents ?? [];
    const results: CanvasDiscoveredAsset[] = [];
    for (const node of sourceNodes) {
      if (node.hidden || slots.some((slot) => slot.generationNodeId === node.id)) continue;
      const asset = extractMediaFromCanvasNode(node, groupMembership.get(node.id));
      if (asset) results.push(asset);
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Automatically imports any newly discovered canvas media nodes into the ClipProject mediaLibrary
 * and places initial canvas clips onto the main timeline track when the timeline is still empty.
 */
export function autoImportCanvasMediaToClipProject(candidates: CanvasDiscoveredAsset[]): void {
  const host = getOscClipEditingHost();
  let project = host.getProject();
  const existing = new Set(project.mediaLibrary.items.flatMap(item => [item.sourceNodeId, item.assetId, item.url]));
  const timelineWasEmpty = project.timeline.tracks.every((t) => t.clips.length === 0);
  for (const candidate of candidates) {
    if (!candidate.durationSeconds || existing.has(candidate.nodeId) || existing.has(candidate.url)
      || (candidate.assetId && existing.has(candidate.assetId))) continue;
    project = host.applyAction({
      type: 'import_from_canvas',
      nodeId: candidate.nodeId,
      assetId: candidate.assetId,
      url: candidate.url,
      title: candidate.title,
      durationSeconds: candidate.durationSeconds,
      kind: candidate.kind,
      thumbnailUrl: candidate.thumbnailUrl,
    });
    const newest = project.mediaLibrary.items.at(-1);
    existing.add(candidate.nodeId);
    existing.add(candidate.url);
    if (candidate.assetId) existing.add(candidate.assetId);
    if (newest && timelineWasEmpty && candidate.kind !== 'audio') {
      host.applyAction({ type: 'add_clip', mediaId: newest.id, duration: candidate.durationSeconds });
    }
  }
}

export async function readClipMediaDuration(url: string, kind: CanvasDiscoveredAsset['kind']): Promise<number> {
  if (kind === 'image') return 4;
  const source = await getAssetDisplaySource(url);
  const metadata = await (kind === 'audio' ? readAudioSourceMetadata(source) : readVideoSourceMetadata(source));
  if (!metadata.durationSeconds) throw new Error('无法读取素材时长');
  return metadata.durationSeconds;
}

function extractMediaFromCanvasNode(
  node: CanvasNode,
  groupLabel?: string,
): CanvasDiscoveredAsset | null {
  if (node.type === CANVAS_NODE_TYPES.video || node.type === CANVAS_NODE_TYPES.aiVideo) {
    const data = node.data as VideoNodeData & AiVideoNodeData;
    const url = data.localVideoUrl || data.videoUrl;
    if (!url) return null;
    const rawName =
      data.displayName ||
      data.generatedFileName ||
      data.sourceFileName ||
      `视频节点 ${node.id.slice(0, 4)}.mp4`;
    const title = /\.(mp4|mov|webm|mkv)$/i.test(rawName) ? rawName : `${rawName}.mp4`;
    return {
      id: `canvas:${node.id}`,
      nodeId: node.id,
      title,
      kind: 'video',
      url,
      thumbnailUrl: data.thumbnailUrl ?? undefined,
      assetId: data.assetId,
      durationSeconds: data.durationSeconds && data.durationSeconds > 0 ? data.durationSeconds : 0,
      groupLabel,
    };
  }

  if (
    node.type === CANVAS_NODE_TYPES.exportImage ||
    node.type === CANVAS_NODE_TYPES.imageEdit ||
    node.type === CANVAS_NODE_TYPES.upload
  ) {
    const data = node.data as ExportImageNodeData & ImageEditNodeData;
    const url = data.previewImageUrl || data.imageUrl;
    if (!url) return null;
    return {
      id: `canvas:${node.id}`,
      nodeId: node.id,
      title: data.displayName || data.generatedFileName || `图片节点 ${node.id.slice(0, 4)}`,
      kind: 'image',
      url,
      thumbnailUrl: url,
      assetId: data.assetId,
      durationSeconds: 0,
      groupLabel,
    };
  }

  if (node.type === CANVAS_NODE_TYPES.audio || node.type === CANVAS_NODE_TYPES.aiAudio) {
    const raw = node.data as Record<string, unknown> & Partial<AiAudioNodeData>;
    const url =
      (typeof raw.localAudioUrl === 'string' && raw.localAudioUrl) ||
      (typeof raw.audioUrl === 'string' && raw.audioUrl) ||
      '';
    if (!url) return null;
    return {
      id: `canvas:${node.id}`,
      nodeId: node.id,
      title: (typeof raw.displayName === 'string' && raw.displayName) || `音频节点 ${node.id.slice(0, 4)}.mp3`,
      kind: 'audio',
      url,
      assetId: typeof raw.assetId === 'string' ? raw.assetId : undefined,
      durationSeconds: typeof raw.durationSeconds === 'number' && raw.durationSeconds > 0 ? raw.durationSeconds : 0,
      groupLabel,
    };
  }

  return null;
}

export interface RunSeedanceSlotGenerationInput {
  creationId: string;
  prompt: string;
  genMediaType: 'video' | 'image';
  genMode: 'free' | 'local-edit';
  referenceMode: 'omni' | 'first-last' | 'motion';
  modelId: string;
  referenceAssetIds: string[];
  onProgress?: (percent: number) => void;
}

export interface RunSeedanceSlotGenerationResult {
  project: ClipProject;
  clipId: string;
  mediaId: string;
}

function findSlot(project: ClipProject, id: string): ClipCreationIntent | undefined {
  return project.timeline.creationIntents?.find((slot) => slot.id === id);
}

function markSlot(slotId: string, patch: Partial<ClipCreationIntent>): void {
  const host = getOscClipEditingHost();
  host.commitProject(updateCreationIntent(host.getProject(), slotId, patch), { recordHistory: false });
}

const waitingSlots = new Map<string, Promise<RunSeedanceSlotGenerationResult>>();

function completeSlot(
  slot: ClipCreationIntent,
  nodeId: string,
  jobId: string,
  projectId: string | null,
): Promise<RunSeedanceSlotGenerationResult> {
  const key = JSON.stringify([projectId, slot.id, nodeId, jobId]);
  const pending = waitingSlots.get(key);
  if (pending) return pending;
  const host = getOscClipEditingHost();
  const clipProjectId = host.getProject().id;
  const current = () => {
    const project = host.getProject();
    const intent = findSlot(project, slot.id);
    return useProjectStore.getState().currentProjectId === projectId && project.id === clipProjectId
      && intent?.generationNodeId === nodeId && (!intent.generationJobId || intent.generationJobId === jobId);
  };
  const kind = slot.genMediaType ?? 'video';
  const pendingMedia = new Promise<string>((resolve, reject) => {
    const stop = () => {
      stopCanvas();
      stopProject();
      stopClip();
    };
    const inspect = () => {
      const node = useCanvasStore.getState().nodes.find((item) => item.id === nodeId);
      if (!current() || !node) {
        stop();
        reject(new Error('原剪辑槽位或项目已切换，停止回填。'));
        return;
      }
      const data = node.data as VideoNodeData & ExportImageNodeData;
      if ((data.generationJobId ?? data.generationLastJobId ?? jobId) !== jobId) {
        stop();
        reject(new Error('此画布节点已换任务，原槽位未回填。'));
      } else if (data.generationJobState === 'succeeded' && data.generationLastJobId === jobId) {
        stop();
        resolve(kind === 'video' ? data.localVideoUrl || data.videoUrl || '' : data.imageUrl || '');
      } else if (data.generationJobState === 'failed' || data.generationJobState === 'canceled' || data.generationJobState === 'not_found' || !data.isGenerating && data.generationError && !data.generationJobId) {
        stop();
        reject(new Error(data.generationError || '生成未取得结果，原槽位未回填。'));
      }
    };
    const stopCanvas = useCanvasStore.subscribe(inspect);
    const stopProject = useProjectStore.subscribe(inspect);
    const stopClip = host.subscribe(inspect);
    inspect();
  });
  const done = pendingMedia.then(async (source) => {
    if (!source || /(?:data:image\/svg|asset-media:image%2fsvg|\.svg(?:[?#]|$))/i.test(source)) {
      throw new Error('任务未返回有效媒体，原槽位未回填。');
    }
    const url = await persistAssetMedia(source, true, kind);
    const display = resolveImageDisplayUrl(await getAssetDisplaySource(url));
    let duration = slot.duration;
    if (kind === 'video') {
      const video = await readVideoSourceMetadata(display);
      if (!video.durationSeconds) throw new Error('生成视频无法读取，原槽位未回填。');
      duration = Math.min(duration, video.durationSeconds);
    } else {
      const image = new Image();
      image.src = display;
      await image.decode();
    }
    if (!current() || findSlot(host.getProject(), slot.id)?.status !== 'generating') {
      throw new Error('原剪辑槽位已变化，停止回填。');
    }
    const project = host.applyAction({
      type: 'fill_creation',
      input: { creationId: slot.id, mediaUrl: url, kind, durationSeconds: duration, prompt: slot.prompt, modelId: slot.modelId },
    });
    const clipId = findSlot(project, slot.id)?.filledClipId;
    const mediaId = project.timeline.tracks.flatMap((track) => track.clips).find((clip) => clip.id === clipId)?.mediaId;
    if (!clipId || !mediaId) throw new Error('未取得槽位回填记录。');
    await host.flush();
    return { project, clipId, mediaId };
  }).catch(async (error) => {
    if (current() && findSlot(host.getProject(), slot.id)?.status === 'generating') {
      const data = useCanvasStore.getState().nodes.find((node) => node.id === nodeId)?.data as VideoNodeData | undefined;
      const original = data && (data.generationJobId === jobId || data.generationLastJobId === jobId);
      const terminalFailure = original && ['failed', 'canceled', 'not_found'].includes(data.generationJobState ?? '');
      markSlot(slot.id, {
        status: original ? 'error' : 'generating',
        ...(terminalFailure ? { generationJobId: undefined } : {}),
        progressPercent: 0,
        errorMessage: String(error.message ?? error),
      });
      await host.flush();
    }
    throw error;
  }).finally(() => waitingSlots.delete(key));
  waitingSlots.set(key, done);
  return done;
}

export function recoverSeedanceSlot(slot: ClipCreationIntent): Promise<RunSeedanceSlotGenerationResult> {
  const node = useCanvasStore.getState().nodes.find(item => item.id === slot.generationNodeId);
  const data = node?.data as VideoNodeData | undefined;
  const jobId = slot.generationJobId || data?.generationJobId || data?.generationLastJobId;
  if (!node || !jobId || slot.status === 'filled') return Promise.reject(new Error('没有可取回的原生成任务，原槽位未回填。'));
  if (slot.status !== 'generating') markSlot(slot.id, { status: 'generating', errorMessage: undefined });
  return completeSlot(slot, node.id, jobId, useProjectStore.getState().currentProjectId);
}

export function resumeSeedanceSlotGeneration(slot: ClipCreationIntent): void {
  if (slot.status === 'generating' && slot.generationNodeId) void recoverSeedanceSlot(slot).catch(() => undefined);
}

/** Only the original canvas result can complete the original timeline slot. */
export async function runSeedanceSlotGeneration(input: RunSeedanceSlotGenerationInput): Promise<RunSeedanceSlotGenerationResult> {
  const host = getOscClipEditingHost();
  const project = host.getProject();
  const slot = findSlot(project, input.creationId);
  if (!slot || slot.status === 'filled') throw new Error('该待生成槽位已不存在或已回填。');
  if (slot.status === 'generating') throw new Error('原任务仍在生成，正在等待结果。');
  const projectId = useProjectStore.getState().currentProjectId;
  if (slot.generationNodeId && slot.generationJobId) {
    markSlot(slot.id, { status: 'generating', errorMessage: undefined });
    return completeSlot(slot, slot.generationNodeId, slot.generationJobId, projectId);
  }
  const current = () => useProjectStore.getState().currentProjectId === projectId && host.getProject().id === project.id;
  const prompt = input.prompt.trim();
  const { dreaminaStatus } = useSettingsStore.getState();
  const providers = getChannelCatalogProviders();
  const videos = input.genMediaType === 'video' ? buildVideoModelCatalog(providers, dreaminaStatus) : [];
  const models = input.genMediaType === 'image' ? buildImageModelCatalog({ customProviders: providers, dreaminaStatus }) : videos;
  const candidates = models.filter((model) => model.usable && (model.id === input.modelId || model.modelId === input.modelId));
  const selected = candidates.find((model) => model.id === input.modelId) ?? (candidates.length === 1 ? candidates[0] : undefined);
  try {
    if (!selected) throw new Error('请选择已配置且可用的生成模型。');
    if (!prompt) throw new Error('请填写生成提示词。');
    const canvas = useCanvasStore.getState();
    const references = input.referenceAssetIds.map((id) => {
      const source = project.mediaLibrary.items.find((item) => item.id === id || item.assetId === id)?.sourceNodeId;
      return canvas.nodes.find((node) => node.id === (source ?? id) || node.data.assetId === id)?.id;
    });
    if (references.some((id) => !id)) throw new Error('参考素材尚未连接到画布，请重新选择。');
    const video = videos.find((item) => item.id === selected.id);
    const [nodeId] = canvas.addNodesBatch([{
      type: video ? CANVAS_NODE_TYPES.aiVideo : CANVAS_NODE_TYPES.imageEdit,
      position: canvas.findNodePosition(canvas.selectedNodeId ?? '', 320, 240),
      data: {
        prompt,
        ...(video ? {
          modelConfig: { entryId: selected.id, duration: video.supportedDurations[0], resolution: video.supportedResolutions[0], aspectRatio: video.supportedAspectRatios[0] },
          videoReferenceMode: references.length ? (input.referenceMode === 'first-last' ? 'frames' : 'all') : 'text',
        } : { modelConfig: { entryId: selected.id, ratio: '16:9' } }),
      },
    }]);
    if (!nodeId) throw new Error('无法创建画布生成节点。');
    for (const reference of references) if (reference) canvas.addEdge(reference, nodeId);
    markSlot(slot.id, {
      prompt, genMediaType: input.genMediaType, genMode: input.genMode, referenceMode: input.referenceMode,
      referenceAssetIds: input.referenceAssetIds, status: 'generating', generationNodeId: nodeId, generationJobId: undefined, progressPercent: undefined, errorMessage: undefined, modelId: selected.id });
    await host.flush();
    if (!current() || findSlot(host.getProject(), slot.id)?.generationNodeId !== nodeId) throw new Error('原槽位已变化，未提交。');
    const outcome = await submitNodeGeneration(nodeId, { count: 1 });
    if (!current() || findSlot(host.getProject(), slot.id)?.generationNodeId !== nodeId) throw new Error('原槽位已变化，停止回填。');
    const data = useCanvasStore.getState().nodes.find((node) => node.id === nodeId)?.data as VideoNodeData | undefined;
    const jobId = outcome.ok ? outcome.jobIds[0] : data?.generationJobId;
    if (!jobId && data?.generationJobState === 'unknown') throw new Error('任务受理状态未知，原槽位保留，避免重复提交。');
    if (!jobId) throw new Error(outcome.ok ? '任务未返回可查询的任务编号。' : outcome.message);
    markSlot(slot.id, { generationJobId: jobId });
    return completeSlot(findSlot(host.getProject(), slot.id)!, nodeId, jobId, projectId);
  } catch (error) {
    if (current()) {
      const pending = findSlot(host.getProject(), slot.id);
      const node = useCanvasStore.getState().nodes.find((node) => node.id === pending?.generationNodeId);
      if (pending?.status !== 'filled') markSlot(slot.id, {
        status: node?.data.generationJobState === 'unknown' ? 'generating' : 'error',
        progressPercent: 0, errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
    throw error;
  }
}
