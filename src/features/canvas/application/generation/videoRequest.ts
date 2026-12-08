import { t } from 'i18next';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { isAiVideoNode, isVideoNode } from '../../domain/canvasNodes';
import { videoReferenceDurationError } from '../../siqi/video/video-reference-validation';
import { buildVideoModelCatalog, resolveVideoModelConfig, resolveVideoCatalogMode, resolveVideoCatalogInputSchema, type VideoCatalogEntry, type VideoModelConfigValue } from '../videoModelCatalog';
import { assignVideoReferenceSlots, videoReferenceCounts } from '@/features/channels/application/videoModeSelection';
import { coerceVideoConfigToMode } from '../videoModelSelection';
import { collectInputReferences, normalizeReferenceTokensForSubmission, buildReferenceContextPrompt } from '../graphReferenceResolver';
import { buildCameraPrompt } from '../cameraPromptLibrary';
import { DEFAULT_VIDEO_INPUT_SCHEMA, normalizeVideoInputSchema, getVideoReferenceOverflow, type VideoInputSchema } from '../videoInputSchema';
import { parseDreaminaTransitionSegments, validateDreaminaVideoRequest } from '../dreaminaCapabilities';
import { GenerationInputError } from './types';
import { selectVideoComposerReferences, videoComposerToolPrompt } from '../videoComposerRequest';
function resolveConfigEntry(
  catalog: readonly VideoCatalogEntry[],
  config?: VideoModelConfigValue
): VideoCatalogEntry | undefined {
  return config ? catalog.find((entry) => entry.id === config.entryId) : undefined;
}

function aspectRatioFromPixelResolution(resolution: string): string | null {
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(resolution.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}
function resolveEntryInputSchema(entry?: VideoCatalogEntry): VideoInputSchema {
  return normalizeVideoInputSchema(entry?.inputSchema, DEFAULT_VIDEO_INPUT_SCHEMA);
}
export function assembleVideoRequest(id: string) {
    const latestCanvasState = useCanvasStore.getState();
    const latestNode = latestCanvasState.nodes.find((candidate) => candidate.id === id);
    if (!latestNode || !isAiVideoNode(latestNode)) throw new GenerationInputError('unsupported', 'Not a video generation node');
    const latestData = latestNode.data;
    const latestPromptDraft = latestData.prompt ?? '';
    const latestSettings = useSettingsStore.getState();
    const latestCatalog = buildVideoModelCatalog(
      getChannelCatalogProviders(),
      latestSettings.dreaminaStatus
    );
    let latestModelConfig = resolveVideoModelConfig(latestCatalog, latestData.modelConfig);
    const latestEntry = resolveConfigEntry(latestCatalog, latestModelConfig);
    let latestInputSchema = resolveEntryInputSchema(latestEntry);
    let latestReferences;
    let selectedMode;
    let toolPrompt: string;
    try {
      latestReferences = selectVideoComposerReferences(latestData, collectInputReferences(id, latestCanvasState.nodes, latestCanvasState.edges), latestInputSchema);
      const refs = {
        image: latestReferences.flatMap(ref => ref.kind === 'image' && ref.imageUrl ? [ref.imageUrl] : []),
        video: latestReferences.flatMap(ref => ref.kind === 'video' && ref.videoUrl ? [ref.videoUrl] : []),
        audio: latestReferences.flatMap(ref => ref.kind === 'audio' && ref.audioUrl ? [ref.audioUrl] : []),
      };
      if (latestEntry) {
        selectedMode = resolveVideoCatalogMode(latestEntry, { modeId: latestData.channelModeId, referenceMode: latestData.videoReferenceMode,
          counts: videoReferenceCounts(latestEntry.modes ?? [], refs, latestData.videoReferenceMode === 'frames' || latestData.videoReferenceMode === 'text' ? undefined : latestData.referenceSlots) });
        latestInputSchema = resolveVideoCatalogInputSchema(latestEntry, selectedMode?.mode.id);
        if (selectedMode && latestModelConfig) latestModelConfig = { ...latestModelConfig, ...coerceVideoConfigToMode(latestModelConfig, selectedMode) };
        // Recheck frame roles against the selected mode, not the model-wide picker capability.
        selectVideoComposerReferences(latestData, latestReferences, latestInputSchema);
      }
      if (latestData.referenceSlots === undefined) {
        for (const [kind, schemaKind] of [['image', 'images'], ['video', 'video'], ['audio', 'audio']] as const) {
          if (refs[kind].length && !latestInputSchema[schemaKind].enabled) throw new Error(`当前模式不接受 ${kind} 参考素材，请切换模式或调整引用`);
        }
      }
      toolPrompt = videoComposerToolPrompt(latestData);
    } catch (error) {
      throw new GenerationInputError('invalid-input', error instanceof Error ? error.message : String(error));
    }
    const basePrompt = normalizeReferenceTokensForSubmission(latestPromptDraft, latestReferences);
    let sourcePrompt = '';
    if (latestData.selectedPromptPresetId) {
      const selectedPreset = latestSettings.promptPresets.find((preset) => preset.id === latestData.selectedPromptPresetId);
      if (!selectedPreset) {
        const message = t('node.imageEdit.promptPresetMissing');
        throw new GenerationInputError('invalid-input', message);
      }
      sourcePrompt = selectedPreset.prompt.trim();
    }
    let composedPrompt = sourcePrompt && basePrompt
      ? `${sourcePrompt}\n\n${t('node.imageEdit.userSupplementLabel')}${basePrompt}`
      : sourcePrompt || basePrompt;
    composedPrompt = [toolPrompt, composedPrompt].filter(Boolean).join('\n\n');
    const cc = latestData.cameraControl;
    if (cc?.enabled === true) {
      try {
        const cameraPrompt = buildCameraPrompt({
          cameraId: cc.camera,
          lensId: cc.lens,
          focalLengthMm: cc.focalLength,
          apertureF: cc.aperture,
        }, latestSettings);
        if (cameraPrompt) {
          composedPrompt = composedPrompt ? `${composedPrompt}, ${cameraPrompt}` : cameraPrompt;
        }
      } catch {
        // Keep the user's prompt if camera prompt assembly fails.
      }
    }
    const referenceContextPrompt = buildReferenceContextPrompt(latestReferences);
    const prompt = referenceContextPrompt
      ? `${referenceContextPrompt}\n\n${composedPrompt}`
      : composedPrompt;
    if (!prompt) {
      const message = t('node.aiVideo.promptRequired');
      throw new GenerationInputError('empty-prompt', message);
    }
    if (!latestModelConfig || !latestEntry) {
      const message = t('node.aiVideo.noVideoProvider');
      throw new GenerationInputError('missing-model', message);
    }
    if (!latestEntry.usable) {
      const message = latestEntry.notReadyReason ?? t('node.aiVideo.noVideoProvider');
      throw new GenerationInputError('missing-credentials', message);
    }
    const latestIncomingImages = latestInputSchema.images.enabled
      ? latestReferences
        .filter((reference) => reference.kind === 'image' && reference.imageUrl)
        .map((reference) => reference.imageUrl as string)
      : [];
    const latestIncomingVideos = latestInputSchema.video.enabled
      ? latestReferences
        .filter((reference) => reference.kind === 'video' && reference.videoUrl)
        .map((reference) => reference.videoUrl as string)
      : [];
    const latestIncomingAudios = latestInputSchema.audio.enabled
      ? latestReferences
        .filter((reference) => reference.kind === 'audio' && reference.audioUrl)
        .map((reference) => reference.audioUrl as string)
      : [];
    if (latestData.videoRemake && (!latestIncomingImages.length || !latestIncomingVideos.length)) {
      throw new GenerationInputError('invalid-input', '视频复刻需要原视频与参考图片，请完成图片生成或连接已有图片');
    }
    const overflow = getVideoReferenceOverflow(latestInputSchema, {
      images: latestIncomingImages.length,
      video: latestIncomingVideos.length,
      audio: latestIncomingAudios.length,
    });
    if (latestData.referenceSlots === undefined && overflow) {
      const message = t(`videoInputModes.limitErrors.${overflow.kind}`, { count: overflow.count, max: overflow.max });
      throw new GenerationInputError('invalid-input', message);
    }
    if (latestData.referenceSlots === undefined && latestIncomingImages.length < latestInputSchema.images.min) {
      const message = `当前模型至少需要 ${latestInputSchema.images.min} 张图片引用。`;
      throw new GenerationInputError('invalid-input', message);
    }
    if (latestData.referenceSlots === undefined && latestIncomingVideos.length < latestInputSchema.video.min) {
      const message = `当前模型至少需要 ${latestInputSchema.video.min} 个视频引用。`;
      throw new GenerationInputError('invalid-input', message);
    }
    if (latestData.referenceSlots === undefined && latestIncomingAudios.length < latestInputSchema.audio.min) {
      const message = `当前模型至少需要 ${latestInputSchema.audio.min} 个音频引用。`;
      throw new GenerationInputError('invalid-input', message);
    }
    const outputAspectRatio =
      aspectRatioFromPixelResolution(latestModelConfig.resolution)
      ?? latestModelConfig.aspectRatio
      ?? '16:9';
    const extraParams = { ...(latestModelConfig.extraParams ?? {}) };
    if (latestData.videoReferenceMode === 'frames') extraParams.imageMode = latestIncomingImages.length > 1 ? 'frames' : 'firstFrame';
    const selectedMedia = new Set([...latestIncomingImages, ...latestIncomingVideos, ...latestIncomingAudios]);
    const referenceSlots = selectedMode && latestData.videoReferenceMode === 'frames'
      ? assignVideoReferenceSlots(selectedMode, { image: latestIncomingImages, video: [], audio: [] })
      : latestData.videoReferenceMode === 'frames' || latestData.videoReferenceMode === 'text'
      ? latestData.referenceSlots && Object.fromEntries(Object.entries(latestData.referenceSlots)
        .map(([key, urls]) => [key, urls.filter(url => selectedMedia.has(url))]))
      : latestData.referenceSlots;
    const submittedVideos = selectedMode && referenceSlots !== undefined
      ? selectedMode.slots.filter(slot => slot.kind === 'video').flatMap(slot => referenceSlots[slot.key] ?? []) : latestIncomingVideos;
    if (submittedVideos.length) {
      const durations = submittedVideos.map(url => {
        const reference = latestReferences.find(ref => ref.kind === 'video' && ref.videoUrl === url);
        const node = latestCanvasState.nodes.find(candidate => candidate.id === reference?.sourceNodeId);
        return node && isVideoNode(node) && typeof node.data.durationSeconds === 'number' ? node.data.durationSeconds * 1000 : undefined;
      });
      const issue = videoReferenceDurationError(latestEntry, durations, selectedMode?.mode.id);
      if (issue) throw new GenerationInputError('invalid-input', issue);
    }
    extraParams.videoInputSchema = latestInputSchema;
    if (latestEntry.id === 'dreamina:multi-frame-video' && latestIncomingImages.length >= 3) {
      const transitions = parseDreaminaTransitionSegments(
        extraParams.dreaminaTransitionSegments ?? extraParams.transitionSegments,
      );
      const expectedCount = latestIncomingImages.length - 1;
      const transitionIssues = validateDreaminaVideoRequest({
        command: 'multiframe2video',
        resolution: latestModelConfig.resolution,
        duration: Number(latestModelConfig.duration) || undefined,
        ratio: latestModelConfig.aspectRatio,
        imageCount: latestIncomingImages.length,
        videoCount: 0,
        audioCount: 0,
        transitions,
      }).filter(({ field }) => field === 'transitions' || field.startsWith('transitions.'));
      if (transitions?.length !== expectedCount || transitionIssues.length > 0) {
        const message = t('node.aiVideo.multiframeIncomplete', { count: expectedCount });
        throw new GenerationInputError('invalid-input', message);
      }
    }

    return {
      prompt,
      latestModelConfig,
      latestEntry,
      latestIncomingImages,
      latestIncomingVideos,
      latestIncomingAudios,
      outputAspectRatio,
      gatewayPayload: {
        prompt,
        model: latestModelConfig.entryId,
        size: latestModelConfig.resolution,
        aspectRatio: latestModelConfig.aspectRatio,
        seconds: Number(latestModelConfig.duration) || undefined,
        referenceImages: latestIncomingImages,
        referenceVideos: latestIncomingVideos,
        referenceAudios: latestIncomingAudios,
        channelModeId: selectedMode?.mode.id ?? latestData.channelModeId,
        referenceSlots,
        extraParams,
      },
    };
}
