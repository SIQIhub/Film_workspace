// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Position } from '@xyflow/react';
import { SafeNodeToolbar } from './SafeNodeToolbar';

const fixture = vi.hoisted(() => ({
  root: null as HTMLDivElement | null,
  viewport: { x: 0, y: 0, zoom: 1 },
  node: {
    selected: true,
    internals: { positionAbsolute: { x: 400, y: 300 } },
    measured: { width: 400, height: 239 },
  },
  setViewport: vi.fn(),
}));

vi.mock('@xyflow/react', () => ({
  Position: { Top: 'top', Bottom: 'bottom' },
  useInternalNode: () => fixture.node,
  useViewport: () => fixture.viewport,
  useReactFlow: () => ({ setViewport: fixture.setViewport }),
  useStore: (selector: (state: { domNode: HTMLDivElement | null }) => unknown) => selector({ domNode: fixture.root }),
}));

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: (selector: (state: { selectedNodeId: string }) => unknown) => selector({ selectedNodeId: 'image-node' }),
}));

vi.mock('@/features/canvas/state/canvasUiStore', () => {
  const state = { preservePasteViewportFor: null };
  return {
    useCanvasUiStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
      getState: () => state,
      setState: vi.fn(),
    }),
  };
});

beforeEach(() => {
  fixture.viewport = { x: 0, y: 0, zoom: 1 };
  fixture.setViewport.mockReset().mockResolvedValue(undefined);
  fixture.root = document.createElement('div');
  Object.defineProperties(fixture.root, {
    clientWidth: { value: 1280 },
    clientHeight: { value: 720 },
  });
  document.body.append(fixture.root);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('canvas-safe-overlay__content')) return 0;
    return this.closest('[data-testid="toolbar"]') ? 480 : 640;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('canvas-safe-overlay__content')) return 0;
    return this.closest('[data-testid="toolbar"]') ? 36 : 250;
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  fixture.root?.remove();
  fixture.root = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SafeNodeToolbar composer anchoring', () => {
  it('keeps both bars centered on the node across the left, right and top canvas edges', () => {
    const bars = () => <>
      <SafeNodeToolbar nodeId="image-node" offset={25} data-testid="toolbar">Node actions</SafeNodeToolbar>
      <SafeNodeToolbar nodeId="image-node" position={Position.Bottom} isComposer data-testid="composer">Image controls</SafeNodeToolbar>
    </>;
    const { rerender } = render(bars());
    for (const viewport of [
      { x: -550, y: -280, zoom: 1 },
      { x: 700, y: 80, zoom: 1 },
      { x: -1200, y: -500, zoom: 2 },
    ]) {
      fixture.viewport = viewport;
      rerender(bars());
      const center = viewport.x + 600 * viewport.zoom;
      expect(parseFloat(screen.getByTestId('toolbar').style.left) + 240).toBe(center);
      expect(parseFloat(screen.getByTestId('composer').style.left) + 320).toBe(center);
      expect(parseFloat(screen.getByTestId('toolbar').style.top) + 36 + 25).toBe(viewport.y + 300 * viewport.zoom);
      expect(parseFloat(screen.getByTestId('composer').style.top)).toBe(viewport.y + 539 * viewport.zoom + 16);
    }
  });

  it('keeps the composer below its node when the bottom of the viewport is full, including after manual pan and zoom', () => {
    const composer = () => (
      <SafeNodeToolbar nodeId="image-node" position={Position.Bottom} offset={16} isComposer data-testid="composer">
        Image controls
      </SafeNodeToolbar>
    );
    const { rerender } = render(composer());

    // The node ends at y=539: its composer must start 16px below, even if clipped by the viewport.
    expect(screen.getByTestId('composer').style.top).toBe('555px');
    expect(fixture.setViewport).toHaveBeenCalledTimes(1);

    fixture.viewport = { x: 30, y: 100, zoom: 1 };
    rerender(composer());
    expect(screen.getByTestId('composer').style.top).toBe('655px');

    fixture.viewport = { x: 30, y: -40, zoom: 1.5 };
    rerender(composer());
    expect(screen.getByTestId('composer').style.top).toBe('784.5px');
    // Opening may reveal the composer once; manual navigation must not trigger another pan.
    expect(fixture.setViewport).toHaveBeenCalledTimes(1);
  });

  it('keeps a non-composer bottom panel inside the viewport when space below the node runs out', () => {
    render(
      <SafeNodeToolbar nodeId="image-node" position={Position.Bottom} offset={16} data-testid="tool-panel">
        Other tool controls
      </SafeNodeToolbar>,
    );

    expect(screen.getByTestId('tool-panel').style.top).toBe('394px');
    expect(fixture.setViewport).not.toHaveBeenCalled();
  });
});
