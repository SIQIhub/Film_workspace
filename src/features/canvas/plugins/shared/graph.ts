import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import { resolveImageNodeResult } from '../../application/imageNodeResult';
import { mediaConversionSourceFingerprint } from '../media-conversion/contracts';
import type { CanvasPluginNodeData } from '../types';
import type { SourceNode } from './sourceNode';
import { isPluginEnabled } from '../registry';

const text = (value: unknown) => typeof value === 'string' ? value : '';
export function pluginInputs(nodeId: string, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], visited = new Set<string>()): SourceNode[] {
  if (visited.has(nodeId)) return [];
  const nextVisited = new Set(visited).add(nodeId);
  const ids = [...new Set(edges.filter(edge => edge.target === nodeId && edge.data?.provenance !== 'generationResult' && edge.data?.provenance !== 'process').map(edge => edge.source))];
  return ids.flatMap(id => {
    const node = nodes.find(item => item.id === id);
    if (!node || node.data.enabled === false) return [];
    const data = node.data as CanvasPluginNodeData;
    let original = '';
    let kind = 'image';
    if (node.type === 'media-conversion') original = getPluginNodeOutput(node, nodes, edges, nextVisited)?.source ?? '';
    else if (node.type === 'imageNode') original = resolveImageNodeResult(id, nodes, edges)?.data.imageUrl ?? '';
    else if (text(data.videoUrl)) { original = text(data.videoUrl); kind = 'video'; }
    else if (!data.isGenerating && !data.generationError && (!data.generationJobState || data.generationJobState === 'succeeded')) original = text(data.imageUrl);
    // No preview fallback: thumbnails never qualify as processing originals.
    if (!original) return [];
    return [{ id, type: kind, title: text(data.displayName), metadata: {
      storageKey: original, content: original, previewContent: text(data.previewImageUrl) || original,
      naturalWidth: typeof data.naturalWidth === 'number' ? data.naturalWidth : undefined,
      naturalHeight: typeof data.naturalHeight === 'number' ? data.naturalHeight : undefined,
    } }];
  });
}

/** Completed, current conversion results only; retained stale previews are not input assets. */
export function getPluginNodeOutput(node: CanvasNode, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], visited = new Set<string>()): { kind: 'image'; source: string; width?: number; height?: number } | null {
  if (node.type !== 'media-conversion' || node.data.enabled === false || node.data.pluginEnabled === false || !isPluginEnabled('media-conversion')) return null;
  const state = (node.data as CanvasPluginNodeData).mediaConversion;
  if (state?.status !== 'completed' || !state.resultStorageKey || visited.has(node.id)) return null;
  const inputs = pluginInputs(node.id, nodes, edges, visited);
  const incoming = new Set(edges.filter(edge => edge.target === node.id && edge.data?.provenance !== 'generationResult' && edge.data?.provenance !== 'process').map(edge => edge.source));
  if (incoming.size !== 1 || inputs.length !== 1 || state.sourceFingerprint !== mediaConversionSourceFingerprint(inputs[0])) return null;
  return { kind: 'image', source: state.resultStorageKey, width: state.resultWidth, height: state.resultHeight };
}
