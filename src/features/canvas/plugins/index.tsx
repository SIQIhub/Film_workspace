import type { NodeProps } from '@xyflow/react';
import './definitions';
import './plugins.css';
import { getRegisteredPluginNode, usePluginRegistryRevision } from './registry';
import { MediaConversionNode } from './media-conversion/MediaConversionNode';
import { ArtCritiqueNode } from './ai-art-critique/ArtCritiqueNode';
import { MissingPluginNode } from './MissingPluginNode';
import { registerLocalConversionRuntime } from './media-conversion/execution';
import { localConversionRuntime } from './media-conversion/runtime/adapter';
registerLocalConversionRuntime(localConversionRuntime);

export function PluginNode(props: NodeProps) {
  usePluginRegistryRevision();
  const registered = getRegisteredPluginNode(props.type);
  if (!registered) return <MissingPluginNode {...props} />;
  if (registered.component) { const Component = registered.component; return <Component {...props} />; }
  if (props.type === 'media-conversion') return <MediaConversionNode {...props} />;
  if (props.type === 'ai-art-critique') return <ArtCritiqueNode {...props} />;
  return <MissingPluginNode {...props} />;
}
export const canvasPluginNodeTypes = { 'media-conversion': PluginNode, 'ai-art-critique': PluginNode };
export { MissingPluginNode, MediaConversionNode, ArtCritiqueNode };
export { registerPlugin, unregisterPlugin, setPluginEnabled, isPluginEnabled } from './registry';
export { getPluginNodeOutput } from './shared/graph';
export { cancelMediaConversion, runMediaConversion, registerLocalConversionRuntime } from './media-conversion/execution';
export { cancelArtCritique, runArtCritique } from './ai-art-critique/execution';
export type { CanvasPluginNodeData } from './types';
