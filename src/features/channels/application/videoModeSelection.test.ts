import { describe, expect, it } from 'vitest';
import { listModelModes } from './modelModes';
import { assignVideoReferenceSlots, resolveVideoMode, videoSlotRole } from './videoModeSelection';
import type { ModelSpec } from '../domain/profile';

const model: ModelSpec = { id: 'video', operations: ['video.generate'], params: [], modes: [
  { id: 'text', label: 'Text', operation: 'video.generate', slots: [] },
  { id: 'frames', label: 'Frames', operation: 'video.generate', slots: [
    { key: 'first_frame', label: 'First', kind: 'image', min: 1, max: 1 },
    { key: 'last_frame', label: 'Last', kind: 'image', max: 1 },
  ] },
  { id: 'reference', label: 'Reference', operation: 'video.generate', slots: [
    { key: 'images', label: 'Images', kind: 'image', max: 3 },
    { key: 'video', label: 'Video', kind: 'video', min: 1, max: 2 },
    { key: 'audio', label: 'Audio', kind: 'audio', max: 1 },
  ] },
] };
const modes = listModelModes(model);
describe('video modes and reference projection', () => {
  it('selects the compatible mode rather than the first text mode', () => {
    expect(resolveVideoMode(modes, { image: 1, video: 1, audio: 1 }).mode.id).toBe('reference');
    expect(resolveVideoMode(modes, { image: 2, video: 0, audio: 0 }, undefined, 'frames').mode.id).toBe('frames');
    expect(resolveVideoMode(modes, { image: 0, video: 0, audio: 0 }).mode.id).toBe('text');
    const firstOnly = { ...modes[1], mode: { ...modes[1].mode, id: 'first' }, slots: [modes[1].slots[0]] };
    expect(resolveVideoMode([...modes, firstOnly], { image: 1, video: 0, audio: 0 }, undefined, 'frames').mode.id).toBe('first');
  });
  it('preserves explicit selections and refuses ambiguous automatic choices', () => {
    expect(resolveVideoMode(modes, { image: 0, video: 1, audio: 0 }, 'text').mode.id).toBe('text');
    expect(() => resolveVideoMode(modes, { image: 0, video: 0, audio: 0 }, 'missing')).toThrow('未声明模式');
    expect(() => resolveVideoMode([...modes, { ...modes[2], mode: { ...modes[2].mode, id: 'other' } }], { image: 0, video: 1, audio: 0 })).toThrow('多个模式');
  });
  it('binds selected frame order to declared roles without guessing arbitrary same-kind slots', () => {
    expect(videoSlotRole(modes[1].slots[1])).toBe('lastFrame');
    expect(assignVideoReferenceSlots(modes[1], { image: ['b.png', 'a.png'], video: [], audio: [] })).toEqual({ first_frame: ['b.png'], last_frame: ['a.png'] });
    expect(() => assignVideoReferenceSlots({ ...modes[1], slots: [
      { key: 'subject', label: 'Subject', kind: 'image', max: 1 }, { key: 'mask', label: 'Mask', kind: 'image', max: 1 },
    ] }, { image: ['a.png'], video: [], audio: [] })).toThrow('手动分配');
  });
  it('never discards an unsupported reference kind', () => {
    expect(() => assignVideoReferenceSlots(modes[0], { image: ['a.png'], video: [], audio: [] })).toThrow('不接受');
  });
});
