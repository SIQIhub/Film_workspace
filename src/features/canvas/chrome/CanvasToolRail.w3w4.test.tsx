// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QaReport } from '@/features/qa/domain/types';
import { CanvasAgentHeader } from '../agent/ui/CanvasAgentHeader';
import { CanvasToolRail } from './CanvasToolRail';

const mocks = vi.hoisted(() => ({
  runCanvasQaInspect: vi.fn<() => Promise<QaReport>>(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => ({
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x, y }),
    fitBounds: vi.fn(),
    fitView: vi.fn(),
  }),
}));

vi.mock('@/features/qa/application/runCanvasQaInspect', () => ({
  runCanvasQaInspect: mocks.runCanvasQaInspect,
}));

vi.mock('@/features/clip/ui/ClipWorkspacePanel', () => ({
  ClipWorkspacePanel: ({ variant, onClose }: { variant?: string; onClose?: () => void }) => (
    <div data-testid="canvas-clip-drawer" data-variant={variant}>
      <button type="button" onClick={onClose}>关闭剪辑</button>
    </div>
  ),
}));

const stubReport: QaReport = {
  id: 'r-rail-1',
  createdAt: 100,
  scope: 'project',
  nodeIds: ['table-1'],
  dimensions: ['continuity'],
  summary: { error: 0, warning: 1, info: 0, findingCount: 1 },
  findings: [
    {
      id: 'f-1',
      ruleId: 'continuity.adjacent-shot-size',
      dimension: 'continuity',
      severity: 'warning',
      message: '侧栏触发的分镜连续性提醒',
      nodeId: 'table-1',
    },
  ],
};

describe('CanvasToolRail W3 & W4 buttons', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('opens a report from the assistant and a clip drawer from the canvas', async () => {
    mocks.runCanvasQaInspect.mockResolvedValue(stubReport);

    render(
      <>
        <CanvasAgentHeader activeView="conversation" taskCount={0} isRunning={false}
          showCompletedTools={false} onToggleCompletedTools={vi.fn()} onNewConversation={vi.fn()}
          onViewChange={vi.fn()} onOpenExternalConnection={vi.fn()} onClose={vi.fn()} closeRef={{ current: null }} />
        <CanvasToolRail onOpenAddMenu={vi.fn()} onQuickAdd={vi.fn()} onOpenAssets={vi.fn()} />
      </>,
    );

    const qaButton = screen.getByRole('button', { name: '质检' });
    const clipButton = within(screen.getByTestId('canvas-top-left-clip-entry')).getByRole('button', { name: '剪辑' });

    fireEvent.click(qaButton);
    await waitFor(() => {
      expect(mocks.runCanvasQaInspect).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('质检报告')).toBeTruthy();
      expect(screen.getByText('侧栏触发的分镜连续性提醒')).toBeTruthy();
    });

    fireEvent.click(clipButton);
    await waitFor(() => {
      expect(screen.queryByLabelText('质检报告')).toBeNull();
      expect(screen.getByTestId('canvas-clip-drawer').getAttribute('data-variant')).toBe('drawer');
    });

    fireEvent.click(qaButton);
    await waitFor(() => {
      expect(screen.getByLabelText('质检报告')).toBeTruthy();
      expect(screen.queryByTestId('canvas-clip-drawer')).toBeNull();
    });
  });
});
