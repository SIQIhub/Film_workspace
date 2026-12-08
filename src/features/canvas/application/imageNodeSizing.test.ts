import { expect, it } from 'vitest';
import { fitImageResultBox } from './imageNodeSizing';

it('fits square, portrait, landscape and extreme results without cropping or repeated size drift', () => {
  const limits = { minWidth: 360, minHeight: 220, maxWidth: 1400, maxHeight: 1000 };
  let box = { width: 480, height: 280 };
  for (const ratio of ['1:1', '2:3', '16:9', '1:16', '16:1']) {
    box = fitImageResultBox(ratio, box, limits);
    const [w, h] = ratio.split(':').map(Number);
    expect(Math.min(Math.abs(box.width - box.height * w / h), Math.abs(box.height - box.width * h / w))).toBeLessThanOrEqual(1);
    expect(box.width).toBeLessThanOrEqual(limits.maxWidth);
    expect(box.height).toBeLessThanOrEqual(limits.maxHeight);
    expect(fitImageResultBox(ratio, box, limits)).toBe(box);
  }
});
