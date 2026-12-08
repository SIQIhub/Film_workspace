import { describe, expect, it } from 'vitest';
import { assignImageLayerPixels, parseImageLayerContours } from './imageLayerExtraction';

function box(x: number, y: number, right: number, bottom: number): number[][] {
  return [[x, y], [right, y], [right, bottom], [x, bottom]];
}

describe('source image layer extraction', () => {
  it('partitions overlapping shapes, internal holes and background at original pixel centers', () => {
    const layers = parseImageLayerContours(JSON.stringify({ layers: [
      { label: '画框', contours: [box(0, 0, 800, 1000), box(200, 200, 600, 800)] },
      { label: '人物', contours: [box(200, 0, 1000, 600)] },
    ] }));
    const ownership = assignImageLayerPixels(5, 5, layers);
    expect(Array.from(ownership)).toEqual([
      1, 1, 1, 1, 2,
      1, 2, 2, 1, 2,
      1, 2, 2, 1, 2,
      1, 0, 0, 1, 0,
      1, 1, 1, 1, 0,
    ]);
    expect(() => assignImageLayerPixels(10000, 10000, layers)).toThrow('处理上限');
  });

  it('rejects missing outlines and malformed coordinates instead of generating blank layers', () => {
    expect(() => parseImageLayerContours('{"layers":[]}')).toThrow('未识别');
    expect(() => parseImageLayerContours(JSON.stringify({ layers: [{ label: '人物', contours: [box(0, -1, 1000, 1000)] }] }))).toThrow('坐标无效');
    expect(() => parseImageLayerContours('not JSON')).toThrow('JSON');
  });
});
