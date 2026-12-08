import type { ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { NodeDisplayData } from '../domain/canvasNodes';
import type { MediaConversionNodeState } from './media-conversion/contracts';
import type { ArtCritiqueNodeState } from './ai-art-critique/source/contracts';

export const PLUGIN_API_VERSION = 'yingce.plugin/v1' as const;
export type CanvasPluginNodeType = 'media-conversion' | 'ai-art-critique';
export interface CanvasPluginNodeData extends NodeDisplayData {
  pluginId: string;
  pluginNodeId: string;
  pluginEnabled?: boolean;
  pluginModelId?: string;
  mediaConversion?: MediaConversionNodeState;
  artCritique?: ArtCritiqueNodeState;
  imageUrl?: string | null;
  previewImageUrl?: string | null;
  aspectRatio?: string;
}
export type PluginPermission = 'canvas.read' | 'canvas.write' | 'media.read' | 'media.write' | 'ai.text';
export interface PluginNodeContribution {
  id: CanvasPluginNodeType;
  label: string;
  defaultTitle: string;
  defaultSize: { width: number; height: number };
  acceptsInputKind: readonly ('image' | 'video')[];
  maxInputCount: number;
  showOutputConnection: boolean;
  renderer: 'declarative';
}
export interface PluginManifest {
  apiVersion: typeof PLUGIN_API_VERSION;
  id: string;
  name: string;
  version: string;
  author?: string;
  publishedAt?: string;
  updatedAt?: string;
  surfaces?: readonly ('node' | 'fullscreen')[];
  trusted?: boolean;
  runtime?: { web: 'declarative'; backend?: 'trusted-backend' };
  permissions: readonly PluginPermission[];
  contributes: { canvasNodes?: readonly PluginNodeContribution[]; transforms?: readonly PluginNodeContribution[] };
}
export interface PluginNodeDefinition {
  type: CanvasPluginNodeType;
  menuLabelKey: string;
  menuIcon: 'sparkles';
  visibleInMenu: boolean;
  defaultSize: { width: number; height: number };
  capabilities: { toolbar: boolean; selectionToolbar: 'full'; promptInput: false };
  connectivity: { sourceHandle: boolean; targetHandle: boolean; manualSource: boolean; connectMenu: { fromSource: boolean; fromTarget: boolean } };
  createDefaultData(): CanvasPluginNodeData;
}
export interface RegisteredPlugin {
  manifest: PluginManifest;
  nodes: readonly { contribution: PluginNodeContribution; createDefaultData(): CanvasPluginNodeData; component?: ComponentType<NodeProps> }[];
}
