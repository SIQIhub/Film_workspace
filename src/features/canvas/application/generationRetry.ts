import {
  CANVAS_NODE_TYPES,
  type CanvasNode,
  type CanvasNodeData,
} from '@/features/canvas/domain/canvasNodes';
import { CURRENT_RUNTIME_SESSION_ID } from '@/features/canvas/application/generationErrorReport';

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function isLocalFilesystemResultSource(value: unknown): boolean {
  const source = nonEmptyString(value);
  if (!source) {
    return false;
  }

  return (
    source.startsWith('/')
    || /^file:\/\//i.test(source)
    || /^[a-zA-Z]:[\\/]/.test(source)
    || source.startsWith('\\\\')
  );
}

export function isLightweightGenerationRetryResultUrl(value: unknown): boolean {
  const url = nonEmptyString(value);
  if (!url) {
    return false;
  }
  const normalizedPrefix = url.slice(0, 16).toLowerCase();
  return (
    !normalizedPrefix.startsWith('data:')
    && !normalizedPrefix.startsWith('blob:')
    && !isLocalFilesystemResultSource(url)
  );
}

export function isRetryableResultNodeType(node: Pick<CanvasNode, 'type'>): boolean {
  return (
    node.type === CANVAS_NODE_TYPES.exportImage
    || node.type === CANVAS_NODE_TYPES.imageEdit
    || node.type === CANVAS_NODE_TYPES.panorama
    || node.type === CANVAS_NODE_TYPES.video
    || node.type === CANVAS_NODE_TYPES.aiVideo
    || node.type === CANVAS_NODE_TYPES.aiAudio
  );
}

export function canRetryGenerationFetch(node: CanvasNode | null | undefined): boolean {
  if (!node || !isRetryableResultNodeType(node)) {
    return false;
  }

  const data = node.data as Record<string, unknown>;
  const hasError = nonEmptyString(data.generationError).length > 0;
  const retryResultUrl = isLightweightGenerationRetryResultUrl(data.generationRetryResultUrl);
  const hasJobId = nonEmptyString(data.generationJobId).length > 0;
  const jobState = nonEmptyString(data.generationJobState);
  const safeRecoveryAvailable = data.generationSafeRecoveryAvailable === true;
  const requiresSafeRecoveryEvidence = jobState === 'unknown' || jobState === 'recoverable_wait';
  const hasRetrySource = Boolean(
    retryResultUrl
    || (hasJobId && (!requiresSafeRecoveryEvidence || safeRecoveryAvailable))
  );

  return data.isGenerating !== true && hasError && hasRetrySource;
}

export function buildRetryGenerationFetchPatch(node: CanvasNode): Partial<CanvasNodeData> {
  const data = node.data as Record<string, unknown>;
  const currentDuration = typeof data.generationDurationMs === 'number' && Number.isFinite(data.generationDurationMs)
    ? data.generationDurationMs
    : node.type === CANVAS_NODE_TYPES.video || node.type === CANVAS_NODE_TYPES.aiVideo
      ? 15 * 60 * 1000
      : 60 * 1000;

  const patch: Partial<CanvasNodeData> = {
    isGenerating: true,
    generationStartedAt: Date.now(),
    generationDurationMs: Math.max(1000, Math.round(currentDuration)),
    generationClientSessionId: CURRENT_RUNTIME_SESSION_ID,
    generationError: null,
    generationErrorDetails: null,
    generationFailure: null,
    generationRetryRequestedAt: Date.now(),
  };
  return patch;
}
