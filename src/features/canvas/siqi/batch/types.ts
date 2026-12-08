import type { NodeDisplayData, ImageEditNodeData } from '../../domain/canvasNodes';

export type BatchVideoOperation = 'enhance-video-generative' | 'erase-video-subtitle' | 'erase-video-subtitle-pro' | 'martencode-video' | 'segment-scenes' | 'matte-greenscreen-video' | 'matte-portrait-video' | 'face-swap-video' | 'lip-sync';
export type CanvasBatchOperation = 'try_on' | 'creative' | BatchVideoOperation;
export type BatchMediaOptions = Record<string, import('@/features/channels/runtime/types').JsonValue>;
type BatchExtras = Partial<Record<'audio' | 'image', string>>;
export type VideoBatchSnapshot = {
  tool: BatchVideoOperation; values: BatchMediaOptions; target: import('@/features/mediakit/execution').MediaKitTarget;
  extra?: import('@/features/mediakit/execution').MediaKitTarget; input: import('@/features/channels/runtime/types').JobInput;
};
export type CanvasBatchReferenceColumn = { id: string; label: string; type?: 'image' | 'text' };
export type CanvasBatchRow = {
  mediaKitVideoNodeId?: string; mediaKitVideoEdgeId?: string; mediaKitExtras?: BatchExtras;
  id: string; enabled: boolean; inputNodeIds: string[]; referenceOverrides?: string[];
  textNodeIds?: string[]; prompt: string; outputNodeId?: string;
  generatedInputSignature?: string; inputChanged?: boolean; cells?: Record<string, string>;
};
export type CanvasBatchTableData = {
  mediaKitValues?: BatchMediaOptions; mediaKitCommon?: BatchExtras;
  operation: CanvasBatchOperation; concurrency: number; globalPrompt?: string;
  contentKind?: 'content' | 'storyboard'; storyboardRows?: unknown[]; storyboardTitle?: string;
  storyboardSourceNodeIds?: string[]; referenceColumns?: CanvasBatchReferenceColumn[];
  textColumns?: CanvasBatchReferenceColumn[]; rows: CanvasBatchRow[]; aiGenerated?: boolean;
  referenceMode?: 'cells'; referenceColumnInputs?: Record<string, string[]>;
};
export type BatchInputSnapshot = {
  video?: VideoBatchSnapshot;
  operation?: CanvasBatchOperation;
  request?: import('../../application/ports').GenerateImagePayload;
  modelEntryId?: string;
  data: ImageEditNodeData;
  references: import('../../application/graphReferenceResolver').GraphReferenceItem[];
  signature: string;
};
export type CanvasGenerationBatchItem = {
  id: string; rowId: string; nodeId: string; taskId?: string;
  status: 'waiting' | 'submitting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  retryCount: number; errorDetails?: string; costUncertain?: boolean; inputSnapshot?: BatchInputSnapshot;
};
export type CanvasGenerationBatch = {
  id: string; projectId: string; sourceNodeId: string; mode: 'batch_image' | 'batch_video';
  status: 'queued' | 'running' | 'partial_failed' | 'completed' | 'cancelled';
  items: CanvasGenerationBatchItem[]; concurrency?: number; createdAt: string; updatedAt: string;
};
export interface ScriptOverviewFields {
  visualStyle?: string;
  aspectRatio?: string;
  musicStyle?: string;
  requirements?: string;
}

export interface BatchTableNodeData extends NodeDisplayData {
  batchTable: CanvasBatchTableData;
  generationBatches?: CanvasGenerationBatch[];
  modelConfig?: ImageEditNodeData['modelConfig'];
  channelModeId?: string;
  extraParams?: Record<string, unknown>;
  visualStyle?: string;
  aspectRatio?: string;
  musicStyle?: string;
  requirements?: string;
}

// Original component DTO; the host graph remains the sole persisted graph.
export interface CanvasNodeMetadata {
  characterSignature?: string;
  content?: string; storageKey?: string; previewContent?: string; prompt?: string;
  status?: string; fileUpload?: unknown; errorDetails?: string; locked?: boolean;
  batchTable?: CanvasBatchTableData; generationBatches?: CanvasGenerationBatch[];
  batchSourceNodeId?: string; batchRowId?: string; batchInputSignature?: string;
  batchResultInputSignature?: string;
}
export type CanvasNodeData = {
  id: string; type: string; title?: string; width: number; height: number;
  position: { x: number; y: number }; metadata?: CanvasNodeMetadata;
};
export type CanvasConnection = {
  id: string; fromNodeId: string; toNodeId: string; fromHandleId?: string; toHandleId?: string;
  relation?: string;
};
