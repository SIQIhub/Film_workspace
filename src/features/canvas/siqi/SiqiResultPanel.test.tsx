// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiqiResultPanel } from './SiqiResultPanel';
import { placePanelAnchor } from '../ui/overlayPlacement';

function open(kind: 'multiAngle' | 'lighting' | 'panorama', anchor = new DOMRect(8, 8, 30, 24)) {
  const onSubmit = vi.fn();
  render(<SiqiResultPanel kind={kind} nodes={[]} source="/original.png" display={{ url: '/preview.png', error: null }}
    anchor={anchor} onClose={() => {}} onCopyPrompt={() => {}} onSubmit={onSubmit} />);
  return onSubmit;
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('SIQI result tool panels', () => {
  it('fits the angle panel above a trigger on the lower right using the host placement', () => {
    const size = { width: 640, height: 540 };
    const viewport = { width: 900, height: 650 };
    const placement = placePanelAnchor(new DOMRect(860, 601, 35, 30), size, viewport);
    open('multiAngle', new DOMRect(placement.x, placement.y, placement.width, placement.height));
    const panel = screen.getByRole('button', { name: '关闭多角度编辑器' }).closest<HTMLElement>('.siqi-result-panel')!;
    expect(parseFloat(panel.style.left) + size.width).toBeLessThan(viewport.width);
    expect(parseFloat(panel.style.top) + size.height).toBeLessThan(601);
    expect(parseFloat(panel.style.top)).toBeGreaterThanOrEqual(8);
  });

  it('submits the selected camera angle and lens using the bound original', () => {
    const submit = open('multiAngle');
    fireEvent.click(screen.getAllByRole('button', { name: '左侧' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '广角' }));
    fireEvent.click(screen.getByRole('button', { name: '生成新角度' }));
    expect(submit).toHaveBeenCalledWith({ id: 'multiAngle', prompt: expect.stringContaining('向左旋转 90 度'),
      params: { horizontalAngle: -90, pitchAngle: 0, cameraDistance: 4.8, wideAngle: true, referenceImages: ['/original.png'] } });
  });

  it('applies the source lighting preset to the same original image', () => {
    const submit = open('lighting');
    fireEvent.click(screen.getByRole('button', { name: '伦勃朗光' }));
    fireEvent.click(screen.getByRole('button', { name: '生成打光效果' }));
    expect(submit).toHaveBeenCalledWith({ id: 'lighting', prompt: expect.stringContaining('Rembrandt lighting'),
      params: expect.objectContaining({ stylePreset: 'rembrandt', referenceImages: ['/original.png'] }) });
  });

  it('uses local panorama conversion by default, and switches to the chosen AI projection', () => {
    const submit = open('panorama');
    fireEvent.click(screen.getByRole('button', { name: '创建全景图' }));
    expect(submit).toHaveBeenLastCalledWith({ id: 'panorama', prompt: '', params: {
      projection: 'spherical', sourceMode: 'image', smartBase: true, referenceImages: ['/original.png'], directImageUrl: '/original.png',
    } });
    fireEvent.click(screen.getByRole('button', { name: /AI 生成/ }));
    fireEvent.click(screen.getByRole('button', { name: /环绕全景/ }));
    fireEvent.click(screen.getByRole('button', { name: '生成全景图' }));
    expect(submit).toHaveBeenLastCalledWith({ id: 'panorama', prompt: expect.stringContaining('比例4:1'), params: {
      projection: 'cylindrical', sourceMode: 'text', smartBase: true, referenceImages: ['/original.png'], directImageUrl: null,
    } });
  });
});
