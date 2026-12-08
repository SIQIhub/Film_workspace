import { describe, expect, it } from 'vitest';
import type { CanvasEdge, CanvasNode } from '../../domain/canvasNodes';
import { bindingForConnectedNode, normalizeStoryboardAssetBindings, selectableStoryboardAssets, storyboardAssetMedia } from './storyboard-assets';

const image = (id: string, extra = {}): CanvasNode => ({ id, type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: `${id}.png`, aspectRatio: '1:1', ...extra } });
const media = (id: string, type: CanvasNode['type'], data: Record<string, unknown>) => ({ id, type, position: { x: 0, y: 0 }, data }) as CanvasNode;

describe('storyboard asset host adapter', () => {
  it('keeps source usage priorities, deduplicates identities and rejects invalid saved bindings', () => {
    const photo = image('photo'), character = media('character', 'textAnnotationNode', { content: '', variant: 'character', characterId: 'person' });
    expect(bindingForConnectedNode(character)).toEqual({ nodeId: 'character', role: 'character', priority: 100 });
    expect(bindingForConnectedNode(image('scene', { assetCategory: 'environment' }))?.priority).toBe(90);
    expect(normalizeStoryboardAssetBindings([
      { nodeId: ' photo ', role: 'wardrobe', priority: 50.7 },
      { nodeId: 'photo', role: 'style', priority: 100 },
      { nodeId: 'character', role: 'character', priority: 999 },
      { nodeId: 'missing', role: 'audio' }, { nodeId: 'photo', role: 'toString' }, null,
    ], [photo, character])).toEqual([{ nodeId: 'character', role: 'character', priority: 100 }, { nodeId: 'photo', role: 'wardrobe', priority: 51 }]);
  });
  it('uses only owned ready generator outputs, while preview images stay previews', () => {
    const generator = media('generate', 'imageNode', { imageUrl: '' });
    const result = media('output', 'exportImageNode', { imageUrl: 'original.png', previewImageUrl: 'preview.png', generationJobState: 'succeeded' });
    const nodes = [generator, result];
    const edge: CanvasEdge = { id: 'edge', source: 'generate', target: 'output' };
    expect(storyboardAssetMedia(generator, nodes, [edge])).toBeNull();
    const owned: CanvasEdge = { ...edge, data: { provenance: 'generationResult' } };
    expect(storyboardAssetMedia(generator, nodes, [owned])).toEqual({ source: 'original.png', preview: 'preview.png', kind: 'image' });
    result.data.generationJobState = 'unknown';
    expect(storyboardAssetMedia(generator, nodes, [owned])).toBeNull();
  });
  it('uses playable local media and excludes pending/failed/disabled originals', () => {
    const video = media('video', 'videoNode', { videoUrl: 'remote.mp4', localVideoUrl: 'asset-media://video', thumbnailUrl: 'poster.png' });
    const audio = media('audio', 'audioNode', { audioUrl: 'remote.mp3', localAudioUrl: 'asset-media://audio' });
    expect(storyboardAssetMedia(video)).toEqual({ source: 'asset-media://video', preview: 'poster.png', kind: 'video' });
    expect(storyboardAssetMedia(audio)?.source).toBe('asset-media://audio');
    video.data.generationJobState = 'running';
    audio.data.generationError = '读取失败';
    expect(storyboardAssetMedia(video)).toBeNull();
    expect(storyboardAssetMedia(audio)).toBeNull();
    expect(storyboardAssetMedia(image('disabled', { enabled: false }))).toBeNull();
  });
  it('filters by type, source role and text; retained missing outputs remain removable', () => {
    const nodes = [image('scene', { displayName: '街道', assetCategory: 'environment', assetTags: ['夜景'] }), image('shot', { workflowKind: 'shot' }),
      media('empty', 'videoNode', { videoUrl: '' }), media('character', 'textAnnotationNode', { variant: 'character', characterId: 'person', content: '', displayName: '角色' }),
      media('text', 'textAnnotationNode', { content: 'text' })];
    expect(selectableStoryboardAssets(nodes, [], []).map(node => node.id)).toEqual(['scene', 'character']);
    expect(selectableStoryboardAssets(nodes, [], [], '夜景', 'environment').map(node => node.id)).toEqual(['scene']);
    expect(selectableStoryboardAssets(nodes, [], [{ nodeId: 'empty', role: 'motion' }]).map(node => node.id)).toContain('empty');
  });
});
