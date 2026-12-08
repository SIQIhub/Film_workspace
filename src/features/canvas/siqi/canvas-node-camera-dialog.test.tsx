// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CanvasNodeCameraPanel } from './canvas-node-camera-dialog';
import { CAMERA_PROFILES, LENS_PROFILES } from './camera-prompt-library';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('keeps equipment help in the canvas theme after portalling and applies the chosen camera', () => {
  const onConfirm = vi.fn();
  const initial = { enabled: true, camera: CAMERA_PROFILES[0].id, lens: LENS_PROFILES[0].id, focalLength: 50, aperture: 2.8 };
  const { container } = render(<CanvasNodeCameraPanel cameraControl={initial} onClose={() => {}} onConfirm={onConfirm} />);
  fireEvent.click(screen.getAllByRole('button', { name: '下一项' })[0]);
  const cameraCard = screen.getByText('相机').parentElement!;
  fireEvent.mouseEnter(cameraCard);
  act(() => { vi.advanceTimersByTime(899); });
  expect(document.querySelector('.canvas-node-camera-tooltip')).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  const tooltip = document.querySelector<HTMLElement>('.canvas-node-camera-tooltip')!;
  expect(tooltip.parentElement).toBe(document.body);
  expect(container.contains(tooltip)).toBe(false);
  expect(tooltip.classList.contains('canvas-themed-surface')).toBe(true);
  expect(tooltip.classList.contains('siqi-components')).toBe(true);
  expect(tooltip.textContent).toContain(CAMERA_PROFILES[1].description);
  expect(screen.queryByText('为当前图片生成设置镜头、焦距与光圈')).toBeNull();
  fireEvent.mouseLeave(cameraCard);
  expect(document.querySelector('.canvas-node-camera-tooltip')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '应用' }));
  expect(onConfirm).toHaveBeenCalledWith({ ...initial, camera: CAMERA_PROFILES[1].id }, expect.any(String));
  expect(onConfirm.mock.calls[0][1].length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('switch', { name: '启用摄像机控制' }));
  fireEvent.click(screen.getByRole('button', { name: '应用' }));
  expect(onConfirm).toHaveBeenLastCalledWith({ ...initial, camera: CAMERA_PROFILES[1].id, enabled: false }, '');
});
