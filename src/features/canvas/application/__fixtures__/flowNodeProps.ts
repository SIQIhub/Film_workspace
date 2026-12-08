import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';

export function renderFlow(ui: ReactElement) {
  return render(ui, { wrapper: ReactFlowProvider });
}

export function clickButton(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

export const flowNodeProps = {
  selected: true, dragging: false, zIndex: 1, selectable: true, deletable: true,
  draggable: true, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0,
};
