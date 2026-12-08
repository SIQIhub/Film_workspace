// @vitest-environment jsdom
import { useLayoutEffect, useRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Position, ReactFlowProvider, useStoreApi, type EdgeProps, type Node } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useCanvasUiStore } from '../state/canvasUiStore';
import { batchCellHandle } from '../siqi/batch/canvas-batch-references';
import { DisconnectableEdge } from './DisconnectableEdge';
import { CanvasConnectionPreviewStroke } from './CanvasConnectionPreview';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const INITIAL: EdgeProps = { id: 'edge', source: 'source', target: 'target', sourceX: 0, sourceY: 0, targetX: 200, targetY: 100, sourcePosition: Position.Right, targetPosition: Position.Left, selected: true };
function Surface({ edge }: { edge: EdgeProps }) {
  const root = useRef<HTMLDivElement>(null);
  const store = useStoreApi();
  useLayoutEffect(() => { store.setState({ domNode: root.current, width: 800, height: 600 }); }, [store]);
  return <div ref={root}><div className="react-flow__edgelabel-renderer" /><svg><g><DisconnectableEdge {...edge} /></g></svg></div>;
}
function mount(nodes?: Node[]) {
  const surface = (edge: EdgeProps) => <ReactFlowProvider initialNodes={nodes}><Surface edge={edge} /></ReactFlowProvider>;
  const mounted = render(surface(INITIAL));
  return { ...mounted, move: (edge: EdgeProps) => mounted.rerender(surface(edge)) };
}
function paths(container: HTMLElement) {
  return [...container.querySelectorAll<SVGPathElement>(
    '.react-flow__edge-path, .react-flow__edge-interaction, .canvas-wire-light path, .canvas-edge__hit',
  )];
}

beforeEach(() => {
  useCanvasUiStore.getState().reset();
  useSettingsStore.setState({ canvasEdgeRoutingMode: 'spline' });
  useCanvasStore.getState().setCanvasData([
    { id: 'source', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: null, aspectRatio: '1:1' } },
    { id: 'target', type: 'aiTextNode', position: { x: 200, y: 100 }, data: { prompt: 'Fixture' } },
  ], [{ id: 'edge', source: 'source', target: 'target' }]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('edge artwork geometry transport', () => {
  it('ends batch lines at the cell and hides offscreen bindings without deleting them', () => {
    const handle = batchCellHandle('r0', 'ref');
    useCanvasStore.getState().setCanvasData([
      { id: 'source', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: 'image.png', aspectRatio: '1:1' } },
      { id: 'target', type: 'batch-table', position: { x: 260, y: 100 }, style: { width: 1000, height: 560 }, data: {
        batchTable: { operation: 'creative', concurrency: 1, referenceMode: 'cells', referenceColumns: [{ id: 'ref', label: '参考图' }], rows: Array.from({ length: 25 }, (_, i) => ({ id: `r${i}`, enabled: true, inputNodeIds: i === 0 ? ['source'] : [], prompt: '' })) },
      } },
    ], [{ id: 'edge', source: 'source', target: 'target', targetHandle: handle }]);
    const mounted = mount([{ id: 'source', position: { x: 0, y: 0 }, width: 100, data: {} }, { id: 'target', position: { x: 260, y: 100 }, width: 1000, data: {} }]);
    const cellEdge = { ...INITIAL, targetHandleId: handle, selected: false, targetX: 340, targetY: 318 };
    mounted.move(cellEdge);
    expect(paths(mounted.container)[0].getAttribute('d')).toMatch(/340,318\s*$/);
    const edges = useCanvasStore.getState().edges;
    act(() => useCanvasUiStore.getState().setBatchScroll('target', { top: 700, left: 0 }));
    expect(paths(mounted.container)).toHaveLength(0);
    expect(useCanvasStore.getState().edges).toBe(edges);
    mounted.move({ ...cellEdge, selected: true });
    expect(paths(mounted.container).length).toBeGreaterThan(0);
    mounted.move(cellEdge);
    act(() => useCanvasUiStore.getState().setBatchScroll('target', { top: 0, left: 0 }));
    expect(paths(mounted.container)[0].getAttribute('d')).toMatch(/340,318\s*$/);
  });
  it('runs one uninterrupted path from card to card through the floating handles', () => {
    const mounted = mount([
      { id: 'source', position: { x: 0, y: 0 }, width: 100, data: {} },
      { id: 'target', position: { x: 260, y: 100 }, width: 100, data: {} },
    ]);
    act(() => useCanvasStore.getState().setSelectedNode('source'));
    mounted.move({ ...INITIAL, selected: false, sourceX: 119, targetX: 241 });
    const attributed = paths(mounted.container);
    const line = attributed[0].getAttribute('d');
    expect(line).toMatch(/^M100,0 L119,0 C.*241,100 L260,100$/);
    expect(attributed.every((path) => path.getAttribute('d') === line)).toBe(true);
  });

  it('keeps the animated highlight aligned until the edge itself is selected', () => {
    const mounted = mount();
    mounted.move({ ...INITIAL, selected: false });
    const pulsePath = () => mounted.container.querySelector('.canvas-wire-light defs path');
    expect(pulsePath()).toBeNull();
    act(() => useCanvasStore.getState().setSelectedNode('source'));
    const track = pulsePath();
    expect(track).not.toBeNull();
    const motions = mounted.container.querySelectorAll('.canvas-wire-light animateMotion');
    expect(motions).toHaveLength(1);
    expect(motions[0].querySelector('mpath')?.getAttribute('href')).toBe(`#${track?.id}`);
    expect(motions[0].getAttribute('keyPoints')).toBe('0;1;1');
    const opacity = mounted.container.querySelector('.canvas-wire-light animate[attributeName="opacity"]');
    expect(opacity?.getAttribute('values')).toMatch(/;0;0$/);
    const darkStart = Number(opacity?.getAttribute('keyTimes')?.split(';').at(-2));
    const period = Number.parseFloat(opacity?.getAttribute('dur') ?? '');
    expect(period * darkStart).toBeCloseTo(1.9, 6);
    expect(period * (1 - darkStart)).toBeCloseTo(0.1, 6);
    mounted.move({ ...INITIAL, selected: false, targetX: 240 });
    const edgePath = mounted.container.querySelector('.react-flow__edge-path')?.getAttribute('d');
    expect(edgePath).toMatch(/240,100\s*$/);
    expect(pulsePath()?.getAttribute('d')).toBe(edgePath);
    act(() => useCanvasStore.getState().setSelectedNode('target'));
    expect(pulsePath()).toBe(track);
    mounted.move(INITIAL);
    expect(pulsePath()).toBeNull();
  });

  it('sweeps the preview in 1.55 seconds and pauses for 100 ms', () => {
    const { container } = render(<svg><CanvasConnectionPreviewStroke path="M0,0 L100,0" /></svg>);
    const opacity = container.querySelector('animate[attributeName="opacity"]');
    const period = Number.parseFloat(opacity?.getAttribute('dur') ?? '');
    const darkStart = Number(opacity?.getAttribute('keyTimes')?.split(';').at(-2));
    expect(period * darkStart).toBeCloseTo(1.55, 6);
    expect(period * (1 - darkStart)).toBeCloseTo(0.1, 6);
  });

  it('keeps visible, interaction and highlight paths aligned with both moved endpoints', () => {
    const mounted = mount();
    const initialPaths = paths(mounted.container);
    expect(initialPaths).toHaveLength(2);
    const oldPath = initialPaths[0].getAttribute('d');
    mounted.move({ ...INITIAL, sourceX: 20, sourceY: 30, targetX: 220, targetY: 130 });
    const movedPaths = paths(mounted.container);
    expect(movedPaths.every((path, index) => path === initialPaths[index])).toBe(true);
    const updatedPath = movedPaths[0].getAttribute('d');
    expect(updatedPath).not.toBe(oldPath);
    expect(updatedPath).toMatch(/^M20,30/);
    expect(updatedPath).toMatch(/220,130\s*$/);
    expect(movedPaths.every(path => path.getAttribute('d') === updatedPath)).toBe(true);
    expect(mounted.container.querySelector('.canvas-edge__cut')).toBeNull();
  });

  it('refreshes metadata and geometry together without restoring an obsolete cached path', () => {
    const mounted = mount();
    mounted.move({ ...INITIAL, sourceX: 20, sourceY: 30, targetX: 220, targetY: 130 });
    mounted.move({ ...INITIAL, sourceX: 40, sourceY: 60, targetX: 240, targetY: 160, markerEnd: 'url(#fixture-marker)', style: { stroke: 'red' }, selected: false });
    const artwork = paths(mounted.container);
    expect(artwork[0].getAttribute('marker-end')).toBe('url(#fixture-marker)');
    expect(artwork[0].style.stroke).toBe('red');
    expect(artwork.every(path => path.getAttribute('d')?.startsWith('M40,60'))).toBe(true);
    expect(artwork.every(path => /240,160\s*$/.test(path.getAttribute('d') ?? ''))).toBe(true);
    expect(mounted.container.querySelector('.canvas-edge__cut')).toBeNull();
  });

  it('shows scissors after a continuous second, supports the move onto the button and cuts only this edge', () => {
    vi.useFakeTimers();
    const mounted = mount();
    const hit = mounted.container.querySelector('.canvas-edge__hit')!;
    Object.assign(hit, {
      getTotalLength: () => 4096,
      getPointAtLength: (offset: number) => ({ x: offset, y: 50 }),
    });
    const cut = () => mounted.container.querySelector<HTMLButtonElement>('.canvas-edge__cut');
    const hover = { pointerType: 'mouse', clientX: 115, clientY: 52 };
    fireEvent.pointerOver(hit, hover);
    act(() => vi.advanceTimersByTime(999));
    expect(cut()).toBeNull();
    fireEvent.pointerOut(hit, { ...hover, relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(1000));
    expect(cut()).toBeNull();
    fireEvent.pointerOver(hit, hover);
    act(() => vi.advanceTimersByTime(700));
    fireEvent.pointerMove(hit, { ...hover, clientX: 173, clientY: 59 });
    act(() => vi.advanceTimersByTime(300));
    const button = cut();
    if (!button) throw new Error('Delayed scissors are missing');
    // The pointer is 9 px off a long wire. The button stays on the nearest point.
    expect(button.style.transform).toContain('translate(173px, 50px)');
    fireEvent.pointerOut(hit, { ...hover, relatedTarget: button });
    fireEvent.pointerOver(button, { ...hover, relatedTarget: hit });
    expect(cut()).toBe(button);
    fireEvent.click(button);
    expect(useCanvasStore.getState().edges).toEqual([]);
    act(() => useCanvasStore.getState().undo());
    expect(useCanvasStore.getState().edges.map(edge => edge.id)).toEqual([INITIAL.id]);
  });

  it('does not offer scissors for a protected edge', () => {
    vi.useFakeTimers();
    const mounted = mount();
    mounted.move({ ...INITIAL, deletable: false });
    fireEvent.pointerOver(mounted.container.querySelector('.canvas-edge__hit')!, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    expect(mounted.container.querySelector('.canvas-edge__cut')).toBeNull();
  });
});
