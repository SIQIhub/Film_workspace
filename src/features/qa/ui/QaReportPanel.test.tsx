// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { createStoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import { useCanvasStore } from '@/stores/canvasStore';
import type { QaReport } from '../domain/types';
import { QaReportPanel } from './QaReportPanel';

const mocks = vi.hoisted(() => ({
  runCanvasQaInspect: vi.fn<() => Promise<QaReport>>(),
  focusNodeIds: vi.fn(async () => true),
}));

vi.mock('../application/runCanvasQaInspect', () => ({
  runCanvasQaInspect: mocks.runCanvasQaInspect,
}));

vi.mock('@/features/canvas/application/canvasNavigationFacade', () => ({
  canvasNavigationFacade: {
    isAvailable: () => true,
    focusNodeIds: mocks.focusNodeIds,
  },
}));

const sampleReport: QaReport = {
  id: 'qa-report-1',
  createdAt: 1_000,
  scope: 'nodes',
  nodeIds: ['table-1'],
  dimensions: ['continuity', 'prompt-quality'],
  summary: { error: 0, warning: 1, info: 1, findingCount: 2 },
  findings: [
    {
      id: 'f-warn',
      ruleId: 'continuity.adjacent-shot-size',
      dimension: 'continuity',
      severity: 'warning',
      message: '镜头 1→2 景别跳变较大',
      nodeId: 'table-1',
      shotNumber: 2,
    },
    {
      id: 'f-info',
      ruleId: 'prompt-quality.image-generation-prompt',
      dimension: 'prompt-quality',
      severity: 'info',
      message: '镜头 2 首帧提示词偏短',
      nodeId: 'table-1',
      shotNumber: 2,
    },
  ],
};

describe('QaReportPanel', () => {
  afterEach(() => {
    cleanup();
    useCanvasStore.getState().setCanvasData([], []);
    vi.clearAllMocks();
  });

  it('lists findings, filters by severity, focuses node, and refreshes without paid regen', async () => {
    const onClose = vi.fn();
    mocks.runCanvasQaInspect.mockResolvedValue({
      ...sampleReport,
      id: 'qa-report-2',
      findings: [sampleReport.findings[0]],
      summary: { error: 0, warning: 1, info: 0, findingCount: 1 },
    });

    render(<QaReportPanel isOpen initialReport={sampleReport} onClose={onClose} />);

    expect(screen.getByLabelText('质检报告')).toBeTruthy();
    expect(screen.getByText('镜头 1→2 景别跳变较大')).toBeTruthy();
    expect(screen.getByText('镜头 2 首帧提示词偏短')).toBeTruthy();
    expect(screen.getByText(/不自动付费重生成/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '提出修复' })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: '警告' }));
    expect(screen.getByText('镜头 1→2 景别跳变较大')).toBeTruthy();
    expect(screen.queryByText('镜头 2 首帧提示词偏短')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '定位节点' }));
    expect(mocks.focusNodeIds).toHaveBeenCalledWith(['table-1'], { select: true, padding: 0.3 });

    fireEvent.click(screen.getByRole('button', { name: '重新质检' }));
    await waitFor(() => expect(mocks.runCanvasQaInspect).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls proposeFix per finding, displays structured proposal, and applies safe text edit on user confirm without paid regen', async () => {
    const row1 = createStoryboardRow(1, {
      id: 'row-1',
      shotSize: '大远景',
      plotDescription: '雪夜山门远眺',
      imageGenerationPrompt: '大远景，雪夜山门远眺，冷调月光',
    });
    const row2 = createStoryboardRow(2, {
      id: 'row-2',
      shotSize: '特写',
      plotDescription: '主角拔剑凝视前方',
      imageGenerationPrompt: '短',
    });
    useCanvasStore.getState().setCanvasData([
      {
        id: 'table-1',
        type: CANVAS_NODE_TYPES.batchTable,
        position: { x: 0, y: 0 },
        data: {
          batchTable: {
            operation: 'creative',
            concurrency: 1,
            contentKind: 'storyboard',
            rows: [
              { id: 'row-1', enabled: true, inputNodeIds: [], prompt: row1.imageGenerationPrompt },
              { id: 'row-2', enabled: true, inputNodeIds: [], prompt: row2.imageGenerationPrompt },
            ],
            storyboardRows: [row1, row2],
          },
        },
      },
    ], []);

    render(<QaReportPanel isOpen initialReport={sampleReport} onClose={vi.fn()} />);

    const proposeButtons = screen.getAllByRole('button', { name: '提出修复' });
    fireEvent.click(proposeButtons[0]);

    await waitFor(() => expect(screen.getByText('过渡桥接')).toBeTruthy());
    expect(screen.getByText(/建议桥接景别：大远景 → 中景 → 特写/)).toBeTruthy();
    expect(screen.getByText(/需确认执行 · 不触发付费重生成/)).toBeTruthy();

    fireEvent.click(proposeButtons[1]);
    await waitFor(() => expect(screen.getByText('提示词修订')).toBeTruthy());
    expect(screen.getByText(/主角拔剑凝视前方/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '应用文本修改' }));
      await vi.dynamicImportSettled();
    });
    await waitFor(() => expect(screen.getByText(/已写入分镜表文本\/参数（未触发付费生成）/)).toBeTruthy());

    const updatedNode = useCanvasStore.getState().nodes.find((node) => node.id === 'table-1');
    const updatedRows = (updatedNode?.data.batchTable as { storyboardRows?: Array<{ id: string; imageGenerationPrompt: string }> })?.storyboardRows ?? [];
    const updatedRow2 = updatedRows.find((row) => row.id === 'row-2');
    expect(updatedRows.find((row) => row.id === 'row-1')?.imageGenerationPrompt).toBe(row1.imageGenerationPrompt);
    expect(updatedRow2?.imageGenerationPrompt).toBe('特写，主角拔剑凝视前方，画面要素：短，自然电影布光，景深层次清晰，高细节分镜首帧构图');
  });
});
