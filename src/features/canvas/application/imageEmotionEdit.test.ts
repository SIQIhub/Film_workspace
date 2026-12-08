import { describe, expect, it, vi } from 'vitest';
import type { ChannelProfileV2, RefSlot, Template } from '@/features/channels/domain/profile';
import { channelJobFromRequest } from '@/features/channels/runtime/channelExecution';
import { renderRequest } from '@/features/channels/domain/template';
import { emotionModeInputs } from './imageEmotionEdit';
import { buildEmotionImageArtifacts, clampFaceBox, type CanvasFaceBox } from '../siqi/canvas-emotion';

const imageSlot: RefSlot = { key: 'source', label: '完整原图', kind: 'image', min: 1, max: 2 };
const maskSlot: RefSlot = { key: 'mask', label: '蒙版', kind: 'image', min: 1, max: 1 };
const face: CanvasFaceBox = { id: 'face', source: 'manual', x: 2, y: 3, width: 6, height: 4 };
function profile(template: Template, slots = [imageSlot, maskSlot]): ChannelProfileV2 {
  return { id: 'masked', version: 2, auth: { type: 'none' }, name: 'Masked', baseUrl: 'https://example.test',
    models: [{ id: 'm', operations: ['image.edit'], params: [], modes: [{ id: 'edit', label: 'Edit', operation: 'image.edit', slots }] }],
    operations: { 'image.edit': { method: 'POST', path: '/edit', body: 'json', template, response: { mode: 'sync', outputs: [] } } } };
}

describe('表情裁片和掩膜', () => {
  it('uses declared slots and reaches the rendered request with mask separate from both source images', async () => {
    const channel = profile({ image: '{{slot.source}}', mask: '{{slotFirst.mask}}' });
    const inputs = emotionModeInputs(channel, channel.models[0]);
    expect(inputs).toEqual({ modeId: 'edit', sourceKey: 'source', maskKey: 'mask', capacity: 2 });
    const refs = { [inputs.sourceKey!]: ['/original.png', '/face.png'], [inputs.maskKey!]: ['/mask.png'] };
    const job = channelJobFromRequest(channel, 'm', { model: 'm', prompt: 'smile', size: '', aspect_ratio: '',
      channel_mode_id: inputs.modeId, reference_slots: refs }, 'image');
    const wire = await renderRequest(channel, job, '', async ref => ref.path);
    expect(wire.request.body).toEqual({ mode: 'json', json: { image: ['/original.png', '/face.png'], mask: '/mask.png' } });
  });
  it('restricts reference count to what the wire template actually sends', () => {
    const one = profile({ image: '{{slotFirst.source}}' }, [imageSlot]);
    expect(emotionModeInputs(one, one.models[0])).toMatchObject({ capacity: 1 });
    const flattened = profile({ images: '{{images}}' });
    expect(emotionModeInputs(flattened, flattened.models[0])).toEqual({ capacity: 0 });
    const remoteOnly = profile({ image: '{{slot.source}}', mask: '{{slotFirst.mask}}' });
    remoteOnly.operations['image.edit']!.imageEncoding = 'url';
    expect(emotionModeInputs(remoteOnly, remoteOnly.models[0])).toEqual({ capacity: 0 });
  });
  it('clips a reversed or out-of-bounds drag to the original dimensions and rejects an empty region', () => {
    expect(clampFaceBox({ ...face, x: 7, width: -9, height: 32 }, 8, 8)).toEqual({ ...face, x: 0, width: 7, height: 5 });
    for (const invalid of [{ x: 50 }, { width: 0 }]) {
      expect(() => clampFaceBox({ ...face, ...invalid }, 8, 8)).toThrow('原图内');
    }
  });
  it('paints the full editing crop and cuts out the selected face in the workspace mask', async () => {
    const mask = { fillStyle: '', globalCompositeOperation: 'source-over', fillRect: vi.fn(), beginPath: vi.fn(), ellipse: vi.fn(), fill: vi.fn() };
    const crops = { drawImage: vi.fn(), fillRect: vi.fn() };
    const contexts = [crops, mask, crops];
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => contexts.shift(), toDataURL: (type: string) => `data:${type};base64,` }) });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 24, height: 16, close: vi.fn() }));
    try {
      const { editRegion, maskDataUrl } = await buildEmotionImageArtifacts('data:image/png;base64,', face, 24, 16);
      expect(editRegion).toEqual({ x: 0, y: 0, width: 14, height: 11 });
      expect(maskDataUrl).toContain('data:image/png');
      expect(mask.fillStyle).toBe('#fff');
      expect(mask.fillRect).toHaveBeenCalledWith(0, 0, editRegion.width, editRegion.height);
      expect(mask.globalCompositeOperation).toBe('destination-out');
      const [x, y, rx, ry, rotation, start, end] = mask.ellipse.mock.calls[0];
      expect([x, rotation, start, end]).toEqual([5, 0, 0, Math.PI * 2]);
      expect(y).toBeCloseTo(4.84);
      expect(rx).toBeCloseTo(4.32);
      expect(ry).toBeCloseTo(2.96);
      expect(mask.fill).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
