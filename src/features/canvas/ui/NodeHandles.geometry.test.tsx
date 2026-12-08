// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlow, ReactFlowProvider, useStoreApi, type NodeProps, type ReactFlowState } from '@xyflow/react';
import { ConnectionMode, getHandlePosition, Position, XYHandle } from '@xyflow/system';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasNode } from '../domain/canvasNodes';
import { getNodeDefinition } from '../domain/nodeRegistry';
import { TagNode } from '../nodes/TagNode';
import { GroupNode } from '../nodes/GroupNode';
import { useCanvasPickSessionStore } from '../state/canvasPickSessionStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { MEDIA_GENERATOR_RESIZE, NodeFrame, NodeHandles } from './NodeFrame';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let flow: { getState(): ReactFlowState<CanvasNode>; setState(patch: Partial<ReactFlowState<CanvasNode>>): void };
let queued: FrameRequestCallback[] = [];
const card = { width: 520, height: 300, zoom: 1, x: 700, y: 100 };
const portOffset = 19;
function Frame() { return <div style={{ width: card.width, height: card.height }}><NodeHandles type="imageNode" width={card.width} height={card.height} /></div>; }
const nodeTypes = { imageNode: Frame };
function Probe() { flow = useStoreApi<CanvasNode>(); return null; }
function flushFrames() {
  for (let round = 0; queued.length && round < 5; round++) {
    const frame = queued; queued = [];
    act(() => frame.forEach(callback => callback(0)));
  }
}
function geometry(rect: { x: number; y: number; width: number; height: number }): DOMRect {
  return { ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => rect };
}
beforeEach(() => {
  Object.assign(card, { width: 520, height: 300, zoom: 1, x: 700, y: 100 }); queued = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queued.push(callback); return queued.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = card.zoom; });
  document.elementFromPoint = vi.fn(() => null);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('react-flow__handle')) {
      const offset = this.hasAttribute('data-passive') ? 0 : portOffset;
      const screenX = this.classList.contains('source') ? (card.x + card.width) * card.zoom + offset : card.x * card.zoom - offset;
      return geometry({ x: screenX, y: (card.y + card.height / 2) * card.zoom, width: 0, height: 0 });
    }
    if (this.classList.contains('react-flow__node')) return geometry({ x: card.x * card.zoom, y: card.y * card.zoom, width: card.width * card.zoom, height: card.height * card.zoom });
    return geometry({ x: 0, y: 0, width: 1600, height: 1000 });
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('react-flow__handle') ? 0 : this.classList.contains('react-flow__node') ? card.width : 1600; });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('react-flow__handle') ? 0 : this.classList.contains('react-flow__node') ? card.height : 1000; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('node handle geometry and direction', () => {
  it('shows just the bottom-right resize control on selected tags and groups', () => {
    const nodes: CanvasNode[] = (['tagNode', 'groupNode'] as const).map((type) => ({
      id: type, type, position: { x: 0, y: 0 }, selected: true,
      width: 520, height: 300, measured: { width: 520, height: 300 }, data: getNodeDefinition(type).createDefaultData(),
    }));
    const { container } = render(
      <ReactFlowProvider>
        <ReactFlow<CanvasNode> nodes={[...nodes, { ...nodes[0], id: 'unselected', selected: false }]}
          nodeTypes={{ tagNode: TagNode, groupNode: GroupNode }} />
      </ReactFlowProvider>
    );

    expect(container.querySelectorAll('.react-flow__resize-control')).toHaveLength(2);
    for (const node of nodes) {
      expect(container.querySelector(`[data-id="${node.id}"] .react-flow__resize-control.bottom.right`)).not.toBeNull();
    }
  });

  it('locks the selected media card’s sole bottom-right control to its saved proportions, even with Shift held', () => {
    function MediaFrame({ selected }: NodeProps<CanvasNode>) {
      return <NodeFrame type="imageNode" title="Image" selected={selected} resize={MEDIA_GENERATOR_RESIZE} />;
    }
    const node: CanvasNode = {
      id: 'selected', type: 'imageNode', position: { x: 0, y: 0 }, selected: true,
      width: 520, height: 300, measured: { width: 520, height: 300 },
      data: { imageUrl: null, prompt: '', model: '', size: '2K', aspectRatio: '1:1' },
    };
    const changes = vi.fn();
    const { container } = render(
      <ReactFlowProvider>
        <ReactFlow<CanvasNode> nodes={[node, { ...node, id: 'unselected', selected: false }]}
          nodeTypes={{ imageNode: MediaFrame }} onNodesChange={changes} />
      </ReactFlowProvider>
    );
    const controls = container.querySelectorAll('.react-flow__resize-control');
    expect(controls).toHaveLength(1);
    expect(controls[0].matches('[data-id="selected"] .node-resize-corner .bottom.right')).toBe(true);
    vi.spyOn(UIEvent.prototype, 'view', 'get').mockReturnValue(window);
    const mouse = { button: 0, shiftKey: true };
    fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
    fireEvent.mouseDown(controls[0], { ...mouse, clientX: 520, clientY: 300 });
    fireEvent.mouseMove(window, { ...mouse, clientX: 624, clientY: 300 });
    fireEvent.mouseUp(window, { ...mouse, clientX: 624, clientY: 300 });
    expect(changes).toHaveBeenCalledWith([expect.objectContaining({
      type: 'dimensions', resizing: false, dimensions: { width: 624, height: 360 },
    })]);
  });

  it.each([1, 0.57, 0.71])('refreshes cached handle bounds at zoom %s after the actual card mounts and changes size', zoom => {
    card.zoom = zoom;
    const initial: CanvasNode = { id: 'generator', type: 'imageNode', position: { x: card.x, y: card.y }, width: 520, height: 300,
      measured: { width: 520, height: 300 }, data: { imageUrl: null, prompt: 'Fixture', model: '', size: '2K', aspectRatio: '1:1' } };
    const mounted = render(<ReactFlowProvider><ReactFlow<CanvasNode> nodes={[initial]} nodeTypes={nodeTypes} defaultViewport={{ x: 0, y: 0, zoom }}><Probe /></ReactFlow></ReactFlowProvider>);
    const current = flow.getState().nodeLookup.get('generator');
    if (!current) throw new Error('Mounted node is missing');
    current.internals.handleBounds = { target: [{ id: 'target', nodeId: 'generator', type: 'target', position: Position.Left, x: -1, y: 109, width: 2, height: 2 }], source: [] };
    flushFrames();
    const measured = flow.getState().nodeLookup.get('generator');
    if (!measured) throw new Error('Measured node is missing');
    const target = measured.internals.handleBounds?.target?.[0] ?? null;
    const source = measured.internals.handleBounds?.source?.[0] ?? null;
    const inputPoint = getHandlePosition(measured, target, Position.Left, true);
    const outputPoint = getHandlePosition(measured, source, Position.Right, true);
    expect(inputPoint.x).toBeCloseTo(card.x - portOffset / zoom);
    expect(outputPoint.x).toBeCloseTo(card.x + card.width + portOffset / zoom);
    expect(inputPoint.y).toBeCloseTo(250);
    expect(outputPoint.y).toBeCloseTo(250);
    expect(getHandlePosition(measured, target, Position.Left)).toEqual(inputPoint);
    expect(getHandlePosition(measured, source, Position.Right)).toEqual(outputPoint);
    const calls = vi.spyOn(flow.getState(), 'updateNodeInternals');
    act(() => flow.setState({ transform: [30, 50, zoom * 1.2] }));
    flushFrames();
    expect(calls).not.toHaveBeenCalled();
    card.height = 400;
    const resized = { ...initial, height: 400, measured: { width: 520, height: 400 } };
    mounted.rerender(<ReactFlowProvider><ReactFlow<CanvasNode> nodes={[resized]} nodeTypes={nodeTypes} defaultViewport={{ x: 0, y: 0, zoom }}><Probe /></ReactFlow></ReactFlowProvider>);
    flushFrames();
    const updated = flow.getState().nodeLookup.get('generator');
    if (!updated) throw new Error('Resized node is missing');
    const resizedPoint = getHandlePosition(updated, updated.internals.handleBounds?.target?.[0] ?? null, Position.Left, true);
    expect(resizedPoint.x).toBeCloseTo(card.x - portOffset / zoom);
    expect(resizedPoint.y).toBeCloseTo(300);
  });

  it('starts a connection at a manual input and keeps strict handle validation in source-to-target direction', () => {
    const image: CanvasNode = { id: 'image', type: 'imageNode', position: { x: 0, y: 0 }, width: 520, height: 300,
      measured: { width: 520, height: 300 }, data: { imageUrl: null, prompt: 'Fixture', model: '', size: '2K', aspectRatio: '1:1' } };
    const output = { ...image, id: 'output' };
    const mounted = render(<ReactFlowProvider><ReactFlow<CanvasNode> nodes={[image, output]} nodeTypes={nodeTypes}><Probe /></ReactFlow></ReactFlowProvider>);
    flushFrames();
    const input = mounted.container.querySelector<HTMLElement>('.react-flow__handle.target[data-nodeid="image"]');
    const source = mounted.container.querySelector<HTMLElement>('.react-flow__handle.source[data-nodeid="output"]');
    if (!input || !source) throw new Error('Expected native handles');
    expect(input.classList.contains('connectablestart')).toBe(true);
    expect(source.classList.contains('connectableend')).toBe(true);
    const start = vi.fn(); flow.setState({ onConnectStart: start });
    fireEvent.mouseDown(input, { button: 0, clientX: 700, clientY: 250 });
    fireEvent.mouseMove(document, { clientX: 690, clientY: 250 });
    expect(start).toHaveBeenCalledWith(expect.any(MouseEvent), { nodeId: 'image', handleId: 'target', handleType: 'target' });
    fireEvent.mouseUp(document, { clientX: 690, clientY: 250 });
    document.elementFromPoint = vi.fn(() => source);
    const inspect = (fromType: 'source' | 'target') => XYHandle.isValid(new MouseEvent('mousemove', { clientX: 700, clientY: 250 }), {
      handle: null, connectionMode: ConnectionMode.Strict, fromNodeId: 'image', fromHandleId: fromType,
      fromType, doc: document, lib: 'react', flowId: flow.getState().rfId, nodeLookup: flow.getState().nodeLookup,
    });
    expect(inspect('target')).toMatchObject({ isValid: true, connection: { source: 'output', sourceHandle: 'source', target: 'image', targetHandle: 'target' } });
    expect(inspect('source').isValid).toBe(false);
  });

  it('activates canvas transfer pick session across mounted NodeFrames without triggering React infinite update loop (#185)', () => {
    function PickNode({ selected }: NodeProps<CanvasNode>) {
      return <NodeFrame type="imageNode" title="Node" selected={selected} resize={MEDIA_GENERATOR_RESIZE} />;
    }
    const owner: CanvasNode = {
      id: 'owner-img', type: 'imageNode', position: { x: 0, y: 0 }, width: 320, height: 220,
      measured: { width: 320, height: 220 },
      data: { imageUrl: '/owner.png', prompt: '', model: '', size: '2K', aspectRatio: '1:1' },
    };
    const candidate: CanvasNode = {
      id: 'cand-img', type: 'imageNode', position: { x: 400, y: 0 }, width: 320, height: 220,
      measured: { width: 320, height: 220 },
      data: { imageUrl: '/cand.png', prompt: '', model: '', size: '2K', aspectRatio: '1:1' },
    };
    const blocked: CanvasNode = {
      id: 'blocked-vid', type: 'videoNode', position: { x: 800, y: 0 }, width: 320, height: 220,
      measured: { width: 320, height: 220 },
      data: { videoUrl: '/v.mp4' } as CanvasNode['data'],
    };
    useCanvasStore.setState({ nodes: [owner, candidate, blocked], edges: [] });
    useCanvasPickSessionStore.getState().exitSession(true);

    const { container } = render(
      <ReactFlowProvider>
        <ReactFlow<CanvasNode>
          nodes={[owner, candidate, blocked]}
          nodeTypes={{ imageNode: PickNode, videoNode: PickNode }}
        />
      </ReactFlowProvider>,
    );

    act(() => {
      useCanvasPickSessionStore.getState().startMaterialReplace({
        targetNodeId: 'owner-img',
        ownerRootNodeId: 'owner-img',
        kind: 'image',
        source: 'canvas',
      });
    });

    expect(container.querySelector('[data-id="owner-img"] .node-frame')?.hasAttribute('data-flow-owner')).toBe(true);
    expect(container.querySelector('[data-id="cand-img"] .node-frame')?.getAttribute('data-flow-source')).toBe('candidate');
    expect(container.querySelector('[data-id="blocked-vid"] .node-frame')?.getAttribute('data-flow-source')).toBe('blocked');
    act(() => {
      useCanvasPickSessionStore.getState().exitSession(true);
    });
  });
});
