import { readMediaBlob } from '@/features/canvas/application/media/resources';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { MEDIAKIT_CHANNEL_ID, MEDIAKIT_TIMEOUT_MINUTES } from '@/features/mediakit/catalog';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useCanvasStore, type CanvasNode, type CanvasNodeData } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import {
  canvasAiGateway,
  canvasVideoGateway,
  materializeProviderAwareImageResult,
} from '@/features/canvas/application/canvasServices';
import { prepareNodeImage } from '@/features/canvas/application/imageData';
import {
  buildGenerationErrorReport,
  CURRENT_RUNTIME_SESSION_ID,
  sanitizeGenerationDiagnosticText,
} from '@/features/canvas/application/generationErrorReport';
import { isLightweightGenerationRetryResultUrl } from '@/features/canvas/application/generationRetry';
import { showErrorDialog } from '@/features/canvas/application/errorDialog';
import {
  embedStoryboardImageMetadata,
  persistVideoSource,
  renameLocalMediaFiles,
} from '@/commands/image';
import {
  extractFileNameFromPath,
  getLocalDateStamp,
  resolveDefaultGeneratedImageDisplayName,
  resolveDefaultGeneratedImageFileStem,
  resolveDefaultGeneratedVideoDisplayName,
  resolveDefaultGeneratedVideoFileStem,
  resolveNextGeneratedMediaSequence,
  resolveCustomGeneratedImageName,
  resolveCustomGeneratedVideoName,
} from '@/features/canvas/application/generatedMediaNaming';
import { checkPublishedAssetFaces, publishGenerationJobResults } from '@/features/canvas/application/generation/publishJobResults';
import { prepareEmotionResult } from '@/features/canvas/application/generation/prepareEmotionResult';
import { captureGenerationContext, generationCanvasMutations } from '@/features/canvas/application/generation/canvasMutations';
import { isCanvasAudioJobActive } from '@/features/canvas/application/generation/channelAudioGeneration';

interface GenerationStoryboardMetadata {
  gridRows: number;
  gridCols: number;
  frameNotes: string[];
}

const GENERATION_JOB_POLL_INTERVAL_MS = 1000;
/**
 * Hard ceiling on how long we keep polling a single job. The Tauri
 * backend's image providers all complete (or surface an error) well
 * within ten minutes; a longer poll loop almost certainly indicates the
 * provider hung or the network is broken. Surfacing a timeout instead of
 * polling forever lets the user retry instead of staring at an
 * indefinitely-spinning node.
 */
const GENERATION_JOB_TIMEOUT_MS = 10 * 60 * 1000;
// Custom video providers may spend the full 15 minutes in their own async
// poll loop after the initial submit request; keep the UI guard slightly
// longer so it does not fail the node just before the gateway resolves.
const VIDEO_GENERATION_JOB_TIMEOUT_MS = 16 * 60 * 1000;
/**
 * Soft cap on how often we re-issue `set_api_key` for the same provider
 * per polling-loop iteration. The original code re-issued it on every
 * poll tick (1 Hz) which produced a steady 1 RPS keychain write per
 * in-flight node. One write per minute is plenty — the only reason to
 * re-set is if the user changes their key in settings mid-generation.
 */
const API_KEY_RESET_INTERVAL_MS = 60 * 1000;
// Only retry fetching a known result. Never submit a replacement generation task.
const MEDIA_PREPARE_ATTEMPTS = 3;

function isPollableNode(node: CanvasNode): boolean {
  if (
    node.type !== CANVAS_NODE_TYPES.exportImage
    && node.type !== CANVAS_NODE_TYPES.imageEdit
    && node.type !== CANVAS_NODE_TYPES.panorama
    && node.type !== CANVAS_NODE_TYPES.video
    && node.type !== CANVAS_NODE_TYPES.aiVideo
    && !(node.type === CANVAS_NODE_TYPES.aiAudio && !isCanvasAudioJobActive(node.data.generationJobId))
    && !(node.data.generationProviderId === MEDIAKIT_CHANNEL_ID
      && (node.type === CANVAS_NODE_TYPES.audio || node.type === CANVAS_NODE_TYPES.jsonCard))
  ) {
    return false;
  }
  const data = node.data as Record<string, unknown>;
  const hasJobId = typeof data.generationJobId === 'string' && (data.generationJobId as string).trim().length > 0;
  const hasRetryResultUrl = isLightweightGenerationRetryResultUrl(data.generationRetryResultUrl);
  return (
    data.isGenerating === true &&
    (hasJobId || hasRetryResultUrl)
  );
}

function buildPollableNodesSignature(nodes: CanvasNode[]): string {
  return nodes
    .filter(isPollableNode)
    .map((node) => {
      const data = node.data as Record<string, unknown>;
      return [
        node.id,
        typeof data.generationJobId === 'string' ? data.generationJobId : '',
        typeof data.generationProviderId === 'string' ? data.generationProviderId : '',
        typeof data.generationRetryResultUrl === 'string' ? data.generationRetryResultUrl : '',
        data.generationClientSessionId === CURRENT_RUNTIME_SESSION_ID ? CURRENT_RUNTIME_SESSION_ID : '',
      ].join(':');
    })
    .join('|');
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

/** Poll accepted jobs only while the originating project, node and attempt are current. */
export function useCanvasGenerationPolling(nodes: CanvasNode[], apiKeys: Record<string, string>): void {
  const { t } = useTranslation();
  const projectId = useProjectStore((state) => state.currentProjectId);
  const activePollsRef = useRef(new Map<string, symbol>());
  const pollableNodesSignature = buildPollableNodesSignature(nodes);

  useEffect(() => {
    const active = activePollsRef.current;
    return () => active.clear();
  }, [projectId]);

  useEffect(() => {
    const active = activePollsRef.current;
    for (const { id, data } of useCanvasStore.getState().nodes.filter(isPollableNode)) {
      const key = JSON.stringify([id, data.generationJobId || data.generationRetryResultUrl, data.generationStartedAt]);
      if (active.has(key)) continue;
      const attempt = Symbol();
      active.set(key, attempt);
      const context = captureGenerationContext(id);
      const isCurrent = () => {
        if (active.get(key) !== attempt || !context.isCurrent()) return false;
        const current = useCanvasStore.getState().nodes.find((node) => node.id === id)?.data;
        return Boolean(current && (current.isGenerating === true
          ? current.generationJobId === data.generationJobId && current.generationStartedAt === data.generationStartedAt
            && (Boolean(data.generationJobId) || current.generationRetryResultUrl === data.generationRetryResultUrl)
          : data.generationJobId && current.generationJobState === 'succeeded' && !current.generationJobId
            && current.generationLastJobId === data.generationJobId));
      };
      void pollSingleJob({
        nodeId: id,
        isCurrent,
        startedAt: Date.now(),
        apiKeys,
        updateNodeData: generationCanvasMutations(
          typeof data.generationAgentTurnId === 'string' ? data.generationAgentTurnId : undefined,
          { isCurrent },
        ).updateNodeData,
        finalize: () => {
          context.dispose();
          if (active.get(key) === attempt) active.delete(key);
        },
        translateError: (key) => t(key),
      });
    }
  }, [apiKeys, pollableNodesSignature, projectId, t]);
}

interface PollContext {
  nodeId: string;
  isCurrent: () => boolean;
  startedAt: number;
  apiKeys: Record<string, string>;
  updateNodeData: (id: string, patch: Partial<CanvasNodeData>) => void;
  finalize: () => void;
  translateError: (key: string) => string;
}

function formatGenerationErrorForLog(error: unknown): string {
  if (!(error instanceof Error)) return sanitizeGenerationDiagnosticText(String(error));
  const details = (error as Error & { details?: unknown }).details;
  return sanitizeGenerationDiagnosticText(typeof details === 'string' && details.trim()
    ? `${error.message}\n${details}` : error.message);
}

function resolveGenerationElapsedMs(currentData: Record<string, unknown>, endedAt = Date.now()): number | null {
  const startedAt = typeof currentData.generationStartedAt === 'number'
    ? currentData.generationStartedAt
    : null;
  if (startedAt === null || !Number.isFinite(startedAt)) {
    return null;
  }
  return Math.max(0, endedAt - startedAt);
}

function isRetriableVideoPollingError(errorMessage: string): boolean {
  const normalized = errorMessage.trim();
  return normalized === '视频任务轮询超时，未获取到结果'
    || normalized.toLowerCase().includes('video task polling timed out');
}

function resolveExistingGeneratedSequence(currentData: Record<string, unknown>): number | null {
  const value = currentData.generatedSequence;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.max(1, Math.floor(value));
}

function resolveGeneratedSourcePrompt(currentData: Record<string, unknown>): string {
  const sourcePrompt = typeof currentData.sourcePrompt === 'string' ? currentData.sourcePrompt.trim() : '';
  if (sourcePrompt) {
    return sourcePrompt;
  }
  const debugContext = currentData.generationDebugContext;
  if (debugContext && typeof debugContext === 'object' && !Array.isArray(debugContext)) {
    const prompt = (debugContext as { prompt?: unknown }).prompt;
    if (typeof prompt === 'string' && prompt.trim()) {
      return prompt.trim();
    }
  }
  return typeof currentData.displayName === 'string' ? currentData.displayName.trim() : '';
}

async function prepareJobMedia<T>(
  ctx: PollContext, data: Record<string, unknown>, url: string, kind: 'image' | 'video', read: () => Promise<T>,
): Promise<T | null> {
  let failure: unknown = null;
  for (let attempt = 1; attempt <= MEDIA_PREPARE_ATTEMPTS && ctx.isCurrent(); attempt++) {
    try {
      const value = await read();
      if (!ctx.isCurrent()) return null;
      if (value) return value;
      break;
    } catch (error) {
      failure = error;
      console.warn('[GenerationJob] failed to prepare media', { nodeId: ctx.nodeId, kind, attempt, error: formatGenerationErrorForLog(error) });
      if (attempt < MEDIA_PREPARE_ATTEMPTS && ctx.isCurrent()) await sleep(500 * 2 ** (attempt - 1));
    }
  }
  if (!ctx.isCurrent()) return null;
  const message = kind === 'video'
    ? translateOrFallback(ctx.translateError, 'node.videoNode.fetchResultFailed', '获取视频生成结果失败')
    : ctx.translateError('node.imageNode.fetchResultFailed') || '获取生成结果失败';
  const details = formatGenerationErrorForLog(failure);
  if (data.generationClientSessionId === CURRENT_RUNTIME_SESSION_ID) {
    const report = buildGenerationErrorReport({ errorMessage: message, errorDetails: details, context: data.generationDebugContext });
    void showErrorDialog(message, ctx.translateError('common.error'), details, report);
  }
  markGenerationFailed(ctx.nodeId, message, details, ctx.updateNodeData, { preserveRetryMetadata: true, retryResultUrl: url });
  return null;
}

const mediaNaming = {
  image: {
    custom: resolveCustomGeneratedImageName,
    fileStem: resolveDefaultGeneratedImageFileStem,
    display: resolveDefaultGeneratedImageDisplayName,
  },
  video: {
    custom: resolveCustomGeneratedVideoName,
    fileStem: resolveDefaultGeneratedVideoFileStem,
    display: resolveDefaultGeneratedVideoDisplayName,
  },
};

async function nameCompletedMedia(
  ctx: PollContext,
  data: Record<string, unknown>,
  kind: keyof typeof mediaNaming,
  primaryPath: string,
  previewPath = primaryPath,
) {
  const naming = mediaNaming[kind];
  const sequence = resolveExistingGeneratedSequence(data)
    ?? resolveNextGeneratedMediaSequence(kind, useCanvasStore.getState().nodes, [ctx.nodeId]);
  const storedDate = typeof data.generatedDateStamp === 'string' ? data.generatedDateStamp.trim() : '';
  const dateStamp = storedDate || getLocalDateStamp();
  const sourcePrompt = resolveGeneratedSourcePrompt(data);
  const customName = data.generatedNamingMode === 'custom' && typeof data.displayName === 'string' ? naming.custom(data.displayName) : null;
  let generatedFileName = extractFileNameFromPath(primaryPath);
  if (isTauri()) {
    try {
      const renamed = await renameLocalMediaFiles({
        mediaKind: kind, primaryPath, previewPath: previewPath !== primaryPath ? previewPath : undefined,
        desiredFileName: customName ?? naming.fileStem(sequence, dateStamp),
      });
      primaryPath = renamed.primaryPath;
      previewPath = renamed.previewPath ?? primaryPath;
      generatedFileName = renamed.fileName;
    } catch (error) {
      console.warn(`[GenerationJob] renameLocalMediaFiles failed for ${kind} result`, {
        nodeId: ctx.nodeId, error: formatGenerationErrorForLog(error),
      });
    }
  }
  const patch = {
    displayName: customName ?? naming.display(sequence, sourcePrompt),
    generatedFileName,
    generatedNamingMode: customName ? 'custom' : 'default',
    generatedSequence: sequence,
    generatedDateStamp: dateStamp,
    sourcePrompt,
    isGenerating: false,
    generationJobState: 'succeeded',
    generationStartedAt: null,
    generationElapsedMs: resolveGenerationElapsedMs(data),
    generationLastJobId: data.generationJobId ?? null,
    generationJobId: null,
    generationProviderId: null,
    generationClientSessionId: null,
    generationError: null,
    generationErrorDetails: null,
    generationDebugContext: undefined,
    generationRetryResultUrl: null,
    generationRetryRequestedAt: null,
  } as const;
  return { primaryPath, previewPath, patch };
}

async function prepareCompletedImageResult(
  ctx: PollContext, resultUrl: string, currentData: Record<string, unknown>, generationWarning?: string | null,
): Promise<boolean> {
  const { nodeId, updateNodeData } = ctx;
  const providerId = typeof currentData.generationProviderId === 'string' ? currentData.generationProviderId.trim() : '';
  const prepared = await prepareJobMedia(ctx, currentData, resultUrl, 'image', async () =>
    prepareNodeImage(providerId ? await materializeProviderAwareImageResult(providerId, resultUrl) : resultUrl));
  if (!prepared) return false;

  const storyboardMetadataRaw = currentData.generationStoryboardMetadata as
    | GenerationStoryboardMetadata
    | undefined;
  const hasStoryboardMetadata = Boolean(
    storyboardMetadataRaw &&
      Number.isFinite(storyboardMetadataRaw.gridRows) &&
      Number.isFinite(storyboardMetadataRaw.gridCols) &&
      Array.isArray(storyboardMetadataRaw.frameNotes),
  );

  let imageWithMetadata = prepared.imageUrl;
  if (hasStoryboardMetadata && storyboardMetadataRaw) {
    imageWithMetadata = await embedStoryboardImageMetadata(prepared.imageUrl, {
      gridRows: Math.max(1, Math.round(storyboardMetadataRaw.gridRows)),
      gridCols: Math.max(1, Math.round(storyboardMetadataRaw.gridCols)),
      frameNotes: storyboardMetadataRaw.frameNotes,
    }).catch((error) => {
      console.warn('[GenerationJob] embed storyboard metadata failed', {
        nodeId,
        error: formatGenerationErrorForLog(error),
      });
      return prepared.imageUrl;
    });
  }
  const previewWithMetadata =
    prepared.previewImageUrl === prepared.imageUrl ? imageWithMetadata : prepared.previewImageUrl;
  const named = await nameCompletedMedia(ctx, currentData, 'image', imageWithMetadata, previewWithMetadata);
  if (!ctx.isCurrent()) return false;
  const currentGenerationWarning = typeof currentData.generationWarning === 'string'
    ? currentData.generationWarning.trim()
    : '';
  const resolvedGenerationWarning = generationWarning === undefined
    ? (currentGenerationWarning || null)
    : (typeof generationWarning === 'string' && generationWarning.trim()
      ? generationWarning.trim()
      : null);

  updateNodeData(nodeId, {
    ...named.patch,
    imageUrl: named.primaryPath,
    previewImageUrl: named.previewPath,
    aspectRatio: prepared.aspectRatio,
    generationStoryboardMetadata: undefined,
    generationWarning: resolvedGenerationWarning,
  });
  void checkPublishedAssetFaces(nodeId, named.primaryPath);
  return true;
}

function translateOrFallback(
  translateError: (key: string) => string,
  key: string,
  fallback: string,
): string {
  const translated = translateError(key);
  return translated && translated !== key ? translated : fallback;
}

async function prepareCompletedVideoResult(
  ctx: PollContext, resultUrl: string, currentData: Record<string, unknown>,
): Promise<boolean> {
  const { nodeId, updateNodeData } = ctx;
  const trimmedResultUrl = resultUrl.trim();
  const localVideoUrl = await prepareJobMedia(ctx, currentData, trimmedResultUrl, 'video', () => persistVideoSource(trimmedResultUrl));
  if (!localVideoUrl) return false;

  const named = await nameCompletedMedia(ctx, currentData, 'video', localVideoUrl);
  if (!ctx.isCurrent()) return false;
  updateNodeData(nodeId, {
    ...named.patch,
    videoUrl: isLightweightGenerationRetryResultUrl(trimmedResultUrl) ? trimmedResultUrl : named.primaryPath,
    localVideoUrl: named.primaryPath,
  });
  return true;
}

/**
 * One self-contained poll loop for a single in-flight job. Runs until
 * the job resolves, the user cancels (`isGenerating` flips false), the
 * node disappears, or we hit the per-job timeout. Always calls
 * `finalize` so the caller's "active" set drops the node ID.
 */
async function pollSingleJob(ctx: PollContext): Promise<void> {
  const { nodeId, isCurrent, startedAt, apiKeys, updateNodeData, finalize, translateError } = ctx;
  let lastApiKeyResetAt = 0;
  let lastApiKeyResetProvider: string | null = null;
  let handledRetryRequestedAt: number | null = null;
  let clearedGenerationWarning = false;
  let latestGenerationWarning: string | null = null;

  try {
    while (isCurrent()) {
      const currentNode = useCanvasStore.getState().nodes.find((node) => node.id === nodeId);
      if (!currentNode) {
        return;
      }

      const currentData = currentNode.data as Record<string, unknown>;
      const isVideoNode = currentNode.type === CANVAS_NODE_TYPES.video || currentNode.type === CANVAS_NODE_TYPES.aiVideo;
      const isMediaKit = currentData.generationProviderId === MEDIAKIT_CHANNEL_ID;
      const timeoutMs = isMediaKit ? MEDIAKIT_TIMEOUT_MINUTES * 60000 : isVideoNode ? VIDEO_GENERATION_JOB_TIMEOUT_MS : GENERATION_JOB_TIMEOUT_MS;
      if (Date.now() - startedAt > timeoutMs) {
        markGenerationFailed(
          nodeId,
          isMediaKit ? `MediaKit 查询已超过 ${MEDIAKIT_TIMEOUT_MINUTES} 分钟` : isVideoNode ? 'video generation timed out after 16 minutes' : 'generation timed out after 10 minutes',
          null,
          updateNodeData,
          { preserveRetryMetadata: true },
        );
        return;
      }
      const jobId =
        typeof currentData.generationJobId === 'string' ? currentData.generationJobId.trim() : '';
      const retryResultUrlRaw =
        typeof currentData.generationRetryResultUrl === 'string'
          ? currentData.generationRetryResultUrl.trim()
          : '';
      const retryResultUrl = isLightweightGenerationRetryResultUrl(retryResultUrlRaw)
        ? retryResultUrlRaw
        : '';
      const isGenerating = currentData.isGenerating === true;
      if (!isGenerating) {
        return;
      }
      if (!clearedGenerationWarning) {
        // A reused result node must not show the previous provider warning
        // while a new request is still in flight. A warning received from the
        // current job is written after this one-time reset below.
        clearedGenerationWarning = true;
        if (currentData.generationWarning) {
          updateNodeData(nodeId, { generationWarning: null });
        }
      }
      const prepareMedia = (source: string, video: boolean, warning: string | null) => video
        ? prepareCompletedVideoResult(ctx, source, currentData)
        : prepareCompletedImageResult(ctx, source, currentData, warning);
      if (!jobId && retryResultUrl) {
        if (currentNode.type === CANVAS_NODE_TYPES.aiAudio) {
          const blob = await readMediaBlob(retryResultUrl, undefined, true);
          if (blob.type && !blob.type.startsWith('audio/') && blob.type !== 'application/octet-stream') throw new Error('原任务返回的内容不是音频');
          const audioUrl = await persistAssetBlob(blob);
          if (isCurrent()) updateNodeData(nodeId, {
            audioUrl, localAudioUrl: audioUrl, isGenerating: false, generationJobState: 'succeeded',
            generationElapsedMs: resolveGenerationElapsedMs(currentData), generationStartedAt: null,
            generationRetryResultUrl: null, generationError: null, generationErrorDetails: null,
          });
        } else await prepareMedia(retryResultUrl, isVideoNode, latestGenerationWarning);
        return;
      }
      if (!jobId) {
        return;
      }

      const generationRetryRequestedAt =
        typeof currentData.generationRetryRequestedAt === 'number'
          && Number.isFinite(currentData.generationRetryRequestedAt)
          ? currentData.generationRetryRequestedAt
          : null;
      const generationJobState = typeof currentData.generationJobState === 'string'
        ? currentData.generationJobState
        : '';
      const retryGenerationJob = canvasAiGateway.retryGenerationJob
        ?? (isVideoNode ? canvasVideoGateway.retryGenerateVideoJob : undefined);
      if (
        (generationJobState === 'recoverable_wait' || generationJobState === 'unknown')
        && generationRetryRequestedAt !== null
        && generationRetryRequestedAt !== handledRetryRequestedAt
        && typeof retryGenerationJob === 'function'
      ) {
        handledRetryRequestedAt = generationRetryRequestedAt;
        const restarted = await retryGenerationJob(jobId).catch((error) => {
          console.warn('[GenerationJob] safe recovery restart failed', {
            nodeId,
            jobId,
            error: formatGenerationErrorForLog(error),
          });
          return false;
        });
        if (!restarted && !retryResultUrl) {
          const message = '缺少任务信息，无法重新获取';
          void showErrorDialog(message, translateError('common.error'));
          markGenerationFailed(
            nodeId,
            message,
            null,
            updateNodeData,
            {
              preserveRetryMetadata: true,
              jobState: generationJobState === 'unknown' ? 'unknown' : 'recoverable_wait',
            },
          );
          return;
        }
      }

      // Refresh the provider's API key — but only once per minute per
      // provider. The original loop re-issued every poll tick.
      const generationProviderId =
        typeof currentData.generationProviderId === 'string' ? currentData.generationProviderId : '';
      if (generationProviderId && !isVideoNode) {
        const sinceLastReset = Date.now() - lastApiKeyResetAt;
        const providerChanged = lastApiKeyResetProvider !== generationProviderId;
        if (providerChanged || sinceLastReset > API_KEY_RESET_INTERVAL_MS) {
          const providerApiKey = apiKeys[generationProviderId] ?? '';
          if (providerApiKey) {
            await canvasAiGateway.setApiKey(generationProviderId, providerApiKey).catch((error) => {
              console.warn('[GenerationJob] set_api_key failed before poll', {
                nodeId,
                generationProviderId,
                error: formatGenerationErrorForLog(error),
              });
            });
            lastApiKeyResetAt = Date.now();
            lastApiKeyResetProvider = generationProviderId;
          }
        }
      }

      if (!isCurrent()) return;
      let status = await (isVideoNode
        ? canvasVideoGateway.getGenerateVideoJob(jobId)
        : canvasAiGateway.getGenerateImageJob(jobId)
      ).catch((error) => {
        console.warn('[GenerationJob] poll failed', {
          nodeId,
          jobId,
          error: formatGenerationErrorForLog(error),
        });
        return null;
      });
      if (!isCurrent()) return;
      if (!status) {
        await sleep(GENERATION_JOB_POLL_INTERVAL_MS);
        continue;
      }
      status = await prepareEmotionResult(nodeId, status);
      if (!isCurrent()) return;

      const providerWarning = typeof status.warning === 'string'
        ? sanitizeGenerationDiagnosticText(status.warning.trim())
        : '';
      if (providerWarning) {
        console.warn('[GenerationJob] provider warning', {
          nodeId,
          jobId,
          warning: providerWarning,
        });
        if (!isVideoNode && providerWarning) {
          latestGenerationWarning = providerWarning;
          updateNodeData(nodeId, { generationWarning: providerWarning });
        }
      }

      const currentStatusWarning: string | null = providerWarning || latestGenerationWarning;
      if (currentStatusWarning) {
        latestGenerationWarning = currentStatusWarning;
      }
      const metadataPatch: Partial<CanvasNodeData> = {};
      const localState = status.status === 'succeeded' ? 'materializing' : status.status;
      if (currentData.generationJobState !== localState) {
        metadataPatch.generationJobState = localState;
      }
      if (currentData.generationJobPhase !== status.phase) {
        metadataPatch.generationJobPhase = status.phase ?? null;
      }
      if (currentData.generationNetworkRoute !== status.network_route) {
        metadataPatch.generationNetworkRoute = status.network_route ?? null;
      }
      const safeRecoveryAvailable = status.resumable === true && Boolean(
        (typeof status.external_task_id === 'string' && status.external_task_id.trim())
        || (typeof status.result_url === 'string'
          && isLightweightGenerationRetryResultUrl(status.result_url)),
      );
      if (currentData.generationSafeRecoveryAvailable !== safeRecoveryAvailable) {
        metadataPatch.generationSafeRecoveryAvailable = safeRecoveryAvailable;
      }
      if (
        typeof status.updated_at === 'number'
        && currentData.generationJobUpdatedAt !== status.updated_at
      ) {
        metadataPatch.generationJobUpdatedAt = status.updated_at;
      }
      if (Object.keys(metadataPatch).length > 0) updateNodeData(nodeId, metadataPatch);

      if (
        status.status === 'queued'
        || status.status === 'submitting'
        || status.status === 'running'
        || status.status === 'materializing'
      ) {
        await sleep(GENERATION_JOB_POLL_INTERVAL_MS);
        continue;
      }

      if (status.status === 'recoverable_wait') {
        const message = sanitizeGenerationDiagnosticText(
          status.error ?? '任务已暂停，可使用已保存的上游任务信息安全恢复。',
        );
        markGenerationFailed(nodeId, message, status.error ? message : null, updateNodeData, {
          preserveRetryMetadata: true,
          jobState: 'recoverable_wait',
        });
        return;
      }

      if (status.status === 'succeeded' && status.results?.length) {
        const resultNodeIds = await publishGenerationJobResults(nodeId, status, true);
        const output = status.results[resultNodeIds.indexOf(nodeId)];
        if (!output) {
          markGenerationFailed(nodeId, '上游返回的结果数量少于请求数量', null, updateNodeData);
          return;
        }
        // Keep the existing primary preparation contract (storyboard metadata,
        // measured aspect ratio and generated file naming); extra outputs are
        // already durable and visible through their own typed result nodes.
        if (output.kind === 'video' || output.kind === 'image') {
          await prepareMedia(output.source, output.kind === 'video', currentStatusWarning);
        }
        return;
      }

      if (status.status === 'succeeded' && typeof status.result === 'string' && status.result.trim()) {
        await prepareMedia(status.result.trim(), isVideoNode, currentStatusWarning);
        return;
      }

      if (status.status === 'succeeded') {
        markGenerationFailed(
          nodeId,
          isVideoNode ? 'video generation succeeded without a result URL' : 'generation succeeded without a result URL',
          null,
          updateNodeData,
          isVideoNode ? { preserveRetryMetadata: true } : undefined,
        );
        return;
      }

      if (status.status === 'not_found' && retryResultUrl) {
        await prepareMedia(retryResultUrl, isVideoNode, currentStatusWarning);
        return;
      }

      // Failure / not_found / canceled / unknown.
      const errorMessage = sanitizeGenerationDiagnosticText(
        status.error
          ?? (status.status === 'not_found'
            ? 'generation job not found'
            : status.status === 'unknown'
              ? '提交结果未知：上游可能已经开始计费，系统不会自动重复提交。'
              : 'generation failed'),
      );
      const errorDetails = status.error
        ? sanitizeGenerationDiagnosticText(status.error)
        : null;
      const generationClientSessionId =
        typeof currentData.generationClientSessionId === 'string'
          ? currentData.generationClientSessionId
          : '';
      const shouldShowDialog = generationClientSessionId === CURRENT_RUNTIME_SESSION_ID;
      if (shouldShowDialog) {
        const reportText = buildGenerationErrorReport({
          errorMessage,
          errorDetails: errorDetails ?? undefined,
          context: currentData.generationDebugContext,
        });
        void showErrorDialog(
          errorMessage,
          translateError('common.error'),
          errorDetails ?? undefined,
          reportText,
        );
      }
      const statusRetryResultUrl =
        typeof status.result === 'string' && isLightweightGenerationRetryResultUrl(status.result)
          ? status.result.trim()
          : null;
      markGenerationFailed(
        nodeId,
        errorMessage,
        errorDetails,
        updateNodeData,
        statusRetryResultUrl
          ? { preserveRetryMetadata: true, retryResultUrl: statusRetryResultUrl, clearJobMetadata: true }
          : status.status === 'canceled' ? { jobState: 'canceled' }
          : status.status === 'unknown' || status.status === 'not_found'
            ? { preserveRetryMetadata: true, jobState: 'unknown' }
          : safeRecoveryAvailable
            ? { preserveRetryMetadata: true, jobState: 'recoverable_wait' }
          : isVideoNode && isRetriableVideoPollingError(errorMessage)
            ? { preserveRetryMetadata: true }
          : undefined,
      );
      return;
    }
  } catch (error) {
    if (isCurrent()) markGenerationFailed(nodeId, '生成结果尚未保存，可重新获取', formatGenerationErrorForLog(error), updateNodeData, { preserveRetryMetadata: true });
  } finally {
    finalize();
  }
}

function markGenerationFailed(
  nodeId: string,
  errorMessage: string,
  errorDetails: string | null,
  updateNodeData: (id: string, patch: Partial<CanvasNodeData>) => void,
  options?: {
    preserveRetryMetadata?: boolean;
    retryResultUrl?: string | null;
    clearJobMetadata?: boolean;
    jobState?: 'recoverable_wait' | 'unknown' | 'canceled';
  },
): void {
  const currentNode = useCanvasStore.getState().nodes.find((node) => node.id === nodeId);
  const currentData = (currentNode?.data ?? {}) as Record<string, unknown>;
  const patch: Partial<CanvasNodeData> = {
    isGenerating: false,
    generationStartedAt: null,
    generationElapsedMs: resolveGenerationElapsedMs(currentData),
    generationStoryboardMetadata: undefined,
    generationError: errorMessage,
    generationErrorDetails: errorDetails,
    generationJobState: options?.jobState
      ?? (options?.preserveRetryMetadata ? currentData.generationJobState : 'failed'),
  };

  if (options?.preserveRetryMetadata) {
    if (options.clearJobMetadata) {
      patch.generationJobId = null;
      patch.generationClientSessionId = null;
    }
    const retryResultUrl = typeof options.retryResultUrl === 'string'
      ? options.retryResultUrl.trim()
      : '';
    if (isLightweightGenerationRetryResultUrl(retryResultUrl)) {
      patch.generationRetryResultUrl = retryResultUrl;
    } else if (retryResultUrl) {
      patch.generationRetryResultUrl = null;
    }
  } else {
    patch.generationJobId = null;
    patch.generationProviderId = null;
    patch.generationClientSessionId = null;
    patch.generationRetryResultUrl = null;
    patch.generationRetryRequestedAt = null;
  }
  if (patch.generationJobId === null && typeof currentData.generationJobId === 'string') {
    patch.generationLastJobId = currentData.generationJobId;
  }

  updateNodeData(nodeId, patch);
}
