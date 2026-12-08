import { describe, expect, it, vi } from 'vitest';
vi.mock('../../application/imageNodeResult', () => ({ resolveImageNodeResult: (id: string, nodes: { id: string }[]) => nodes.find(node => node.id === id) }));
import '../definitions';
import { pluginInputs, getPluginNodeOutput } from './graph';
import { mediaConversionSourceFingerprint } from '../media-conversion/contracts';
import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import type { CanvasPluginNodeData } from '../types';
const fixture = () => {
  const source = { id: 'source', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: 'asset:original', previewImageUrl: 'asset:thumb' } } as CanvasNode;
  const conversion = { id: 'convert', type: 'media-conversion', position: { x: 0, y: 0 }, data: { pluginId: 'media-conversion', pluginNodeId: 'media-conversion' } } as CanvasNode;
  const edges = [{ id: 'edge', source: 'source', target: 'convert' }] as CanvasEdge[];
  const nodes = [source, conversion];
  (conversion.data as CanvasPluginNodeData).mediaConversion = { schemaVersion: 1, operation: 'grayscale', status: 'completed', sourceFingerprint: mediaConversionSourceFingerprint(pluginInputs('convert', nodes, edges)[0]), resultStorageKey: 'asset:result' };
  return { nodes, edges, source, conversion };
};
describe('conversion output qualification', () => {
  it('returns original-backed completed output and rejects input changes and disconnection', () => {
    const { nodes, edges, source, conversion } = fixture();
    expect(getPluginNodeOutput(conversion, nodes, edges)?.source).toBe('asset:result');
    source.data.imageUrl = 'asset:changed'; expect(getPluginNodeOutput(conversion, nodes, edges)).toBeNull();
    expect(getPluginNodeOutput(conversion, nodes, [])).toBeNull();
  });
  it.each(['idle', 'processing', 'stale', 'skipped', 'unavailable', 'error'] as const)('rejects %s even if an old result remains', status => {
    const { nodes, edges, conversion } = fixture(); (conversion.data as CanvasPluginNodeData).mediaConversion!.status = status;
    expect(getPluginNodeOutput(conversion, nodes, edges)).toBeNull();
  });
  it('rejects a second unreadable input and preview-only source', () => {
    const { nodes, edges, source, conversion } = fixture();
    expect(getPluginNodeOutput(conversion, nodes, [...edges, { id: 'bad', source: 'unavailable', target: 'convert' }])).toBeNull();
    source.data.imageUrl = null; expect(pluginInputs('convert', nodes, edges)).toHaveLength(0);
  });
});
