// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { pickFiles } from './pickFiles';

afterEach(() => vi.restoreAllMocks());
it('keeps the picker attached across menu unmount and removes it on selection or cancel', async () => {
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
  const picked = pickFiles({ accept: 'video/*' });
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const file = new File(['video'], 'video.mp4', { type: 'video/mp4' });
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new Event('change'));
  expect(await picked).toEqual([file]);
  expect(input.isConnected).toBe(false);
  const cancelled = pickFiles({ accept: 'image/*' });
  document.querySelector('input[type=file]')!.dispatchEvent(new Event('cancel'));
  expect(await cancelled).toEqual([]);
  expect(document.querySelector('input[type=file]')).toBeNull();
});
