// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { ReactFlowProvider, useStoreApi } from '@xyflow/react';
import { useEffect } from 'react';
import { afterEach, expect, it } from 'vitest';

import { useCanvasStore } from '@/stores/canvasStore';
import { CanvasBackground } from './CanvasBackground';

afterEach(() => {
  cleanup();
  useCanvasStore.getState().setCanvasData([], []);
});

it('keeps the pointer layer available with nodes and through zoom', () => {
  let zoomTo: (zoom: number) => void = () => { throw new Error('Flow store was not mounted'); };
  function ZoomProbe() {
    const flow = useStoreApi();
    useEffect(() => {
      zoomTo = (zoom) => flow.setState({ transform: [0, 0, zoom] });
    }, [flow]);
    return null;
  }
  const { container } = render(
    <ReactFlowProvider>
      <div className="react-flow">
        <ZoomProbe />
        <CanvasBackground gridStep={16} />
      </div>
    </ReactFlowProvider>
  );
  const references = () => [...container.querySelectorAll('pattern')].map((pattern) => pattern.getAttribute('width'));
  expect(references()).toEqual(['16']);
  expect(container.querySelector('.canvas-pointer-grid')).not.toBeNull();

  act(() => zoomTo(0.25));
  expect(references()).toEqual(['4']);
  expect(container.querySelector('.canvas-pointer-grid')).not.toBeNull();

  act(() => {
    useCanvasStore.getState().addNode('textAnnotationNode', { x: 0, y: 0 });
  });
  expect(container.querySelector('.canvas-pointer-grid')).not.toBeNull();
  expect(references()).toEqual(['4']);

  act(() => zoomTo(1));
  expect(references()).toEqual(['16']);
});
