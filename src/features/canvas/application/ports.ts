import type { XYPosition } from '@xyflow/react';

import type {
  CanvasEdge,
  CanvasNode,
  CanvasNodeData,
  CanvasNodeType,
  NodeToolType,
  StoryboardFrameItem,
} from '../domain/canvasNodes';
import type { CanvasNodeDefinition } from '../domain/nodeRegistry';
import type { GenerationJobResult, GenerationJobStatus } from '@/commands/ai';

export interface IdGenerator {
  next: () => string;
}

export interface NodeCatalog {
  getDefinition: (type: CanvasNodeType) => CanvasNodeDefinition;
  getMenuDefinitions: () => CanvasNodeDefinition[];
}

export interface NodeFactory {
  createNode: (
    type: CanvasNodeType,
    position: XYPosition,
    data?: Partial<CanvasNodeData>
  ) => CanvasNode;
}

export interface GraphImageResolver {
  collectInputImages: (nodeId: string, nodes: CanvasNode[], edges: CanvasEdge[]) => string[];
}

export interface GenerateImagePayload {
  prompt: string;
  model: string;
  size: string;
  aspectRatio: string;
  referenceImages?: string[];
  channelModeId?: string;
  referenceSlots?: Record<string, string[]>;
  extraParams?: Record<string, unknown>;
}

export interface GenerateVideoPayload {
  prompt: string;
  model: string;
  size: string;
  aspectRatio?: string;
  seconds?: number;
  inputReference?: string;
  referenceImages?: string[];
  referenceVideos?: string[];
  referenceAudios?: string[];
  channelModeId?: string;
  referenceSlots?: Record<string, string[]>;
  extraParams?: Record<string, unknown>;
}

export interface GenerationJobPollStatus extends Pick<GenerationJobStatus, 'progress' | 'current_node' | 'step' | 'total_steps' | 'progress_transport' | 'local_result_missing'> {
  job_id: string;
  status:
    | 'queued'
    | 'submitting'
    | 'running'
    | 'recoverable_wait'
    | 'materializing'
    | 'succeeded'
    | 'failed'
    | 'not_found'
    | 'unknown'
    | 'canceled';
  result?: string | null;
  results?: GenerationJobResult[];
  error?: string | null;
  warning?: string | null;
  phase?: string;
  external_task_id?: string | null;
  result_url?: string | null;
  error_category?: string | null;
  error_status?: number;
  error_raw?: string;
  network_route?: 'system' | 'direct' | 'custom-proxy';
  resumable?: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface GenerationJobBinding {
  onCreated(jobId: string): Promise<void>;
  beforeSubmit(): void;
}

export interface AiGateway {
  setApiKey: (provider: string, apiKey: string) => Promise<void>;
  generateImage: (payload: GenerateImagePayload) => Promise<string>;
  submitGenerateImageJob: (payload: GenerateImagePayload, binding?: GenerationJobBinding) => Promise<string>;
  getGenerateImageJob: (jobId: string) => Promise<GenerationJobPollStatus>;
  submitGenerateVideoJob: (payload: GenerateVideoPayload, binding?: GenerationJobBinding) => Promise<string>;
  getGenerateVideoJob: (jobId: string) => Promise<GenerationJobPollStatus>;
  retryGenerationJob?: (jobId: string) => Promise<boolean>;
  retryGenerateVideoJob?: (jobId: string) => Promise<boolean>;
}

export interface ImageSplitGateway {
  split: (
    imageSource: string,
    rows: number,
    cols: number,
    lineThickness: number
  ) => Promise<string[]>;
}

export interface ToolProcessorResult {
  outputImageUrl?: string;
  storyboardFrames?: StoryboardFrameItem[];
  rows?: number;
  cols?: number;
  frameAspectRatio?: string;
}

export interface ToolProcessor {
  process: (
    toolType: NodeToolType,
    sourceImageUrl: string,
    options: Record<string, unknown>
  ) => Promise<ToolProcessorResult>;
}

export interface CanvasEventMap {
  'tool-dialog/open': {
    nodeId: string;
    toolType: NodeToolType;
  };
  'tool-dialog/close': undefined;
  'upload-node/reupload': {
    nodeId: string;
  };
  'upload-node/paste-material': {
    nodeId: string;
    file: File;
  };
  /** Selection toolbar "add to chat": open the canvas Agent with these nodes' images attached. */
  'agent/attach-nodes': {
    nodeIds: string[];
  };
  'director-studio/open': {
    nodeId: string;
  };
  'director-studio/record': {
    nodeId: string;
    resolution: '720p' | '1080p';
    fps: 24 | 30;
    addToCanvas: boolean;
    requestId: string;
  };
  'director-studio/record-result': {
    requestId: string;
    nodeId: string;
    resultNodeId?: string;
    error?: string;
  };
  'text-node/focus-edit': { nodeId: string };
  'script-node/maximize': { nodeId: string };
  'link-node/maximize': { nodeId: string };
  'canvas/link-screenshot': { nodeId: string; url: string };
  'canvas/content-parse': { nodeId: string };
  'canvas/image-to-video': { nodeId: string };
  'canvas/image-expand': { nodeId: string };
  'canvas/add-to-film': { nodeId: string };
  'canvas/video-extend': { nodeId: string };
  'canvas/video-dubbing-mode': { nodeId: string };
  'canvas/panorama-capture': { nodeId: string; mode: 'current' | 'four' | 'twelve' };
  'canvas/duplicate-container': { nodeId: string };
  'canvas/asset-to-storyboard-prompts': { nodeId: string };
  'canvas/storyboard-reorder': { nodeId: string };
  'canvas/open-clip-editor': { nodeId: string };
  'canvas/film-apply-compare': { nodeId: string };
  'canvas/film-detect-recipe': { nodeId: string };
  'canvas/film-edit': { nodeId: string };
  'canvas/film-export': { nodeId: string };
  'canvas/replace-material': {
    nodeId: string;
    anchor?: { x: number; y: number } | null;
    kind?: 'image' | 'video' | 'audio' | 'character-group';
  };
}

export interface CanvasEventBus {
  publish: <TType extends keyof CanvasEventMap>(
    type: TType,
    payload: CanvasEventMap[TType]
  ) => void;
  subscribe: <TType extends keyof CanvasEventMap>(
    type: TType,
    handler: (payload: CanvasEventMap[TType]) => void
  ) => () => void;
}
