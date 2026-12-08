import { beforeEach, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import { prepareEmotionResult } from './prepareEmotionResult';

const calls = vi.hoisted(() => ({ composite: vi.fn(), persist: vi.fn() }));
vi.mock('../../siqi/canvas-emotion', () => ({ compositeEmotionImage: calls.composite }));
vi.mock(import('../imageData'), async load => ({ ...await load(), detectAspectRatio: async () => '3:2' }));
vi.mock('@/features/assets/application/assetMediaStorage', () => ({
  getAssetPortableSource: async (source: string) => `portable:${source}`, persistAssetMedia: calls.persist,
  externalizeAssetMedia: async <T,>(value: T) => value,
}));
beforeEach(() => {
  useCanvasStore.getState().setCanvasData([], []);
  calls.composite.mockReset().mockResolvedValue('data:image/png;base64,COMPOSITE');
  calls.persist.mockReset().mockResolvedValue('asset-media:complete');
});

it('composites the original SIQI face region once, durably, before returning any successful output', async () => {
  const recipe = { original: 'asset-media:original', region: { x: 4, y: 6, width: 100, height: 100 },
    faceBox: { id: 'face', x: 20, y: 30, width: 50, height: 60, source: 'manual' as const } };
  const id = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.exportImage, { x: 0, y: 0 }, {
    imageEmotionComposite: recipe, generationJobId: 'job',
  });
  const job = { job_id: 'job', status: 'succeeded' as const, result: 'crop.png',
    results: [{ kind: 'image' as const, source: 'crop.png' }] };
  for (let retry = 0; retry < 2; retry++) {
    expect(await prepareEmotionResult(id, job)).toMatchObject({ result: 'asset-media:complete', results: [{ source: 'asset-media:complete' }] });
  }
  expect(calls.composite).toHaveBeenCalledExactlyOnceWith('portable:asset-media:original', 'portable:crop.png', recipe.region, recipe.faceBox);
  expect(calls.persist).toHaveBeenCalledOnce();
  expect(job.results[0].source).toBe('crop.png');
  expect(useCanvasStore.getState().nodes.find(node => node.id === id)?.data.aspectRatio).toBe('3:2');
});

it('does not publish a crop if source composition fails', async () => {
  const id = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.exportImage, { x: 0, y: 0 }, {
    imageEmotionComposite: { original: 'missing', region: { x: 0, y: 0, width: 1, height: 1 }, faceBox: { id: 'f', x: 0, y: 0, width: 1, height: 1, source: 'manual' } },
  });
  calls.composite.mockRejectedValue(new Error('original unavailable'));
  await expect(prepareEmotionResult(id, { job_id: 'j', status: 'succeeded', result: 'crop.png' })).rejects.toThrow('original unavailable');
  expect(calls.persist).not.toHaveBeenCalled();
});
