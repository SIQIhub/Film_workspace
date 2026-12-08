import { describe, expect, it } from 'vitest';

import { CANVAS_NODE_TYPES, type CanvasEdge, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { unpackCharacterGroupReferences } from './characterGroupUnpackReferences';

function node(id: string, type: CanvasNode['type'], data: Record<string, unknown> = {}, parentId?: string): CanvasNode {
  return { id, type, position: { x: 0, y: 0 }, data: data as CanvasNode['data'], ...(parentId ? { parentId, extent: 'parent' as const } : {}) };
}

describe('characterGroupUnpackReferences', () => {
  it('unpacks description, image, and voice slots from a character group edge', () => {
    const group = node('hero-group', CANVAS_NODE_TYPES.group, {
      containerKind: 'character-group',
      label: 'Hero',
      characterGroupSlots: {
        description: 'hero-desc',
        image: 'hero-image',
        voice: 'hero-voice',
      },
    });
    const description = node('hero-desc', CANVAS_NODE_TYPES.textAnnotation, { content: '银发剑客，左脸有疤' }, 'hero-group');
    const image = node('hero-image', CANVAS_NODE_TYPES.upload, { imageUrl: '/hero.png', previewImageUrl: '/hero-thumb.png' }, 'hero-group');
    const voice = node('hero-voice', CANVAS_NODE_TYPES.audio, {
      audioUrl: '/hero-voice.wav',
      characterVoiceId: 'voice-origin',
      voiceAssociation: { sourceAudioNodeId: 'shared-voice' },
    }, 'hero-group');
    const sharedVoice = node('shared-voice', CANVAS_NODE_TYPES.audio, { audioUrl: '/shared-voice.wav' });
    const consumer = node('generator', CANVAS_NODE_TYPES.imageEdit, {});
    const nodes = [group, description, image, voice, sharedVoice, consumer];
    const edges: CanvasEdge[] = [{
      id: 'edge-hero',
      source: 'hero-group',
      target: 'generator',
      data: { provenance: 'reference' },
    }];

    const unpacked = unpackCharacterGroupReferences(nodes, edges, 'generator', []);
    expect(unpacked.map((item) => item.kind).sort()).toEqual(['audio', 'audio', 'image', 'text']);
    expect(unpacked.find((item) => item.kind === 'text')?.content).toContain('银发剑客');
    expect(unpacked.find((item) => item.kind === 'image')?.imageUrl).toBe('/hero.png');
    expect(unpacked.find((item) => item.title.includes('共享音色'))?.audioUrl).toBe('/shared-voice.wav');
  });

  it('follows voiceAssociation.sourceAudioNodeId chain for linked voice material', () => {
    const group = node('set-group', CANVAS_NODE_TYPES.group, {
      containerKind: 'character-set',
      label: 'Set',
      characterGroupSlots: { voice: 'slot-voice' },
    });
    const voice = node('slot-voice', CANVAS_NODE_TYPES.audio, {
      audioUrl: '/slot.wav',
      sourceReferenceAudioId: 'chain-audio',
    }, 'set-group');
    const chainAudio = node('chain-audio', CANVAS_NODE_TYPES.audio, { audioUrl: '/chain.wav' });
    const linkedImage = node('linked-image', CANVAS_NODE_TYPES.upload, {
      imageUrl: '/linked.png',
      characterVoiceId: 'chain-audio',
    });
    const consumer = node('video-gen', CANVAS_NODE_TYPES.aiVideo, {});
    const nodes = [group, voice, chainAudio, linkedImage, consumer];
    const edges: CanvasEdge[] = [{ id: 'e1', source: 'set-group', target: 'video-gen', data: { provenance: 'reference' } }];

    const unpacked = unpackCharacterGroupReferences(nodes, edges, 'video-gen', []);
    const audioRefs = unpacked.filter((item) => item.kind === 'audio');
    expect(audioRefs.some((item) => item.sourceNodeId === 'chain-audio')).toBe(true);
    expect(nodes.find((item) => item.id === 'linked-image')?.data.characterVoiceId).toBe('chain-audio');
  });

  it('recursively unpacks nested character groups and scene cards from AssetOrganizer and plain Group edges', () => {
    const organizer = node('org-1', CANVAS_NODE_TYPES.group, { containerKind: 'asset-organizer', label: '资产整理' });
    const cg1 = node('cg-1', CANVAS_NODE_TYPES.group, { containerKind: 'character-group', label: '简宁' }, 'org-1');
    const cg1Img = node('cg-1-img', CANVAS_NODE_TYPES.imageEdit, { imageUrl: '/jianning.png', containerSlot: 'image' }, 'cg-1');
    const cg1Voice = node('cg-1-voice', CANVAS_NODE_TYPES.aiAudio, { audioUrl: '/jianning.wav', containerSlot: 'voice' }, 'cg-1');
    const cg2 = node('cg-2', CANVAS_NODE_TYPES.group, { containerKind: 'character-group', label: '陆沉' }, 'org-1');
    const cg2Img = node('cg-2-img', CANVAS_NODE_TYPES.imageEdit, { imageUrl: '/luchen.png', containerSlot: 'image' }, 'cg-2');
    const scene1 = node('scene-1', CANVAS_NODE_TYPES.imageEdit, { displayName: '场景_总裁办公室', imageUrl: '/office.png' }, 'org-1');
    const consumer = node('video-target', CANVAS_NODE_TYPES.aiVideo, {});
    const nodes = [organizer, cg1, cg1Img, cg1Voice, cg2, cg2Img, scene1, consumer];
    const edges: CanvasEdge[] = [{ id: 'e-org', source: 'org-1', target: 'video-target', data: { provenance: 'reference' } }];

    const unpacked = unpackCharacterGroupReferences(nodes, edges, 'video-target', []);
    expect(unpacked.some((ref) => ref.sourceNodeId === 'cg-1-img' && ref.title.includes('简宁'))).toBe(true);
    expect(unpacked.some((ref) => ref.sourceNodeId === 'cg-1-voice' && ref.title.includes('简宁'))).toBe(true);
    expect(unpacked.some((ref) => ref.sourceNodeId === 'cg-2-img' && ref.title.includes('陆沉'))).toBe(true);
    expect(unpacked.some((ref) => ref.sourceNodeId === 'scene-1' && ref.title === '场景_总裁办公室')).toBe(true);
  });
});