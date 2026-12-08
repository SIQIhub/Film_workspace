// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolOptions } from '@/features/canvas/tools';
import { cropToolPlugin } from '@/features/canvas/tools/builtInTools';
import { CropToolEditor } from './CropToolEditor';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function CropAndApply({ apply }: { apply: (options: ToolOptions) => void }) {
  const [options, setOptions] = useState<ToolOptions>({ aspectRatio: 'free' });
  return <>
    <CropToolEditor plugin={cropToolPlugin} sourceImageUrl="data:image/png;base64,AA=="
      options={options} onOptionsChange={setOptions} />
    <button onClick={() => apply(options)}>应用</button>
  </>;
}

it.each([
  [320, 180, 180],
  [180, 320, 158],
  [7, 5, 5],
  [4000, 3000, 3000],
])('applies a square in original pixels on the first click pair for a %i by %i image', (width, height, side) => {
  const apply = vi.fn();
  render(<CropAndApply apply={apply} />);
  const image = screen.getByAltText('Crop Source');
  Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  fireEvent.load(image);
  fireEvent.click(screen.getByRole('button', { name: '1:1' }));
  fireEvent.click(screen.getByRole('button', { name: '应用' }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({
    aspectRatio: '1:1',
    cropX: Math.round((width - side) / 2),
    cropY: Math.round((height - side) / 2),
    cropWidth: side,
    cropHeight: side,
  }));
});
