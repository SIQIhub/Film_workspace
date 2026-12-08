import { describe, expect, it } from 'vitest';

import { CANVAS_NODE_TYPES, type CanvasNode } from './canvasNodes';
import { countVoiceLinkedImages, inspectCharacterGroup, inspectContainerHealth } from './containerGroupInspector';

function group(id: string, data: Record<string, unknown> = {}): CanvasNode {
  return { id, type: CANVAS_NODE_TYPES.group, position: { x: 0, y: 0 }, data: { label: 'Group', ...data } };
}

function child(
  id: string,
  type: string,
  parentId: string,
  data: Record<string, unknown>,
): CanvasNode {
  return { id, type: type as CanvasNode['type'], parentId, position: { x: 0, y: 0 }, data: data as CanvasNode['data'] };
}

describe('inspectCharacterGroup', () => {
  it('accepts a complete three-slot character group', () => {
    const nodes: CanvasNode[] = [
      group('hero', { containerKind: 'character-group' }),
      child('hero-desc', CANVAS_NODE_TYPES.textAnnotation, 'hero', { content: 'A quiet hero.', containerSlot: 'description' }),
      child('hero-image', CANVAS_NODE_TYPES.upload, 'hero', {
        imageUrl: '/hero.png',
        previewImageUrl: '/hero-thumb.png',
        containerSlot: 'image',
        voiceAssociationSourceId: 'hero-voice',
      }),
      child('hero-voice', CANVAS_NODE_TYPES.audio, 'hero', {
        audioUrl: '/hero.wav',
        containerSlot: 'voice',
      }),
    ];

    const result = inspectCharacterGroup(nodes, 'hero');
    expect(result.ok).toBe(true);
    expect(result.description).toMatchObject({ nodeId: 'hero-desc', text: 'A quiet hero.' });
    expect(result.image).toMatchObject({ nodeId: 'hero-image', imageUrl: '/hero.png' });
    expect(result.voice).toMatchObject({ nodeId: 'hero-voice', audioUrl: '/hero.wav' });
    expect(result.voiceAssociation).toEqual({ sourceAudioNodeId: 'hero-voice', linkedImageCount: 1 });
    expect(result.issues.filter((issue) => issue.severity === 'error')).toHaveLength(0);
  });

  it('reports missing slots and empty media warnings', () => {
    const nodes: CanvasNode[] = [
      group('incomplete', { containerKind: 'character-group' }),
      child('incomplete-desc', CANVAS_NODE_TYPES.textAnnotation, 'incomplete', { content: '   ', containerSlot: 'description' }),
    ];

    const result = inspectCharacterGroup(nodes, 'incomplete');
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['empty_description', 'missing_image', 'missing_voice']),
    );
  });
});

describe('shared voice association', () => {
  it('counts linked images across the canvas for the canonical voice node', () => {
    const nodes: CanvasNode[] = [
      group('hero', { containerKind: 'character-group' }),
      child('hero-desc', CANVAS_NODE_TYPES.textAnnotation, 'hero', { content: 'Hero', containerSlot: 'description' }),
      child('hero-image', CANVAS_NODE_TYPES.upload, 'hero', { imageUrl: '/a.png', containerSlot: 'image', voiceAssociationSourceId: 'voice-a' }),
      child('voice-a', CANVAS_NODE_TYPES.audio, 'hero', { audioUrl: '/a.wav', containerSlot: 'voice' }),
      child('extra-image', CANVAS_NODE_TYPES.exportImage, 'other-group', {
        imageUrl: '/b.png',
        voiceAssociationSourceId: 'voice-a',
      }),
    ];

    expect(countVoiceLinkedImages(nodes, 'voice-a')).toBe(2);

    const result = inspectCharacterGroup(nodes, 'hero');
    expect(result.voiceAssociation).toEqual({ sourceAudioNodeId: 'voice-a', linkedImageCount: 2 });
  });

  it('routes character-group health through inspectContainerHealth', () => {
    const nodes: CanvasNode[] = [
      group('hero', { containerKind: 'character-group' }),
      child('hero-desc', CANVAS_NODE_TYPES.textAnnotation, 'hero', { content: 'Hero', containerSlot: 'description' }),
      child('hero-image', CANVAS_NODE_TYPES.upload, 'hero', { imageUrl: '/a.png', containerSlot: 'image' }),
      child('hero-voice', CANVAS_NODE_TYPES.audio, 'hero', { audioUrl: '/a.wav', containerSlot: 'voice' }),
    ];
    const health = inspectContainerHealth(nodes, 'hero');
    expect(health.kind).toBe('character-group');
    expect(health.ok).toBe(true);
  });
});