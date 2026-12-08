// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CanvasBatchTableNodeContent } from './canvas-batch-table-node';
import { canvasThemes } from '../siqi-theme';
import { createStoryboardRow } from './storyboard-model';
import { STORYBOARD_EDITABLE_FIELDS, storyboardCells, storyboardColumnLabel } from './source-storyboard-import';
import { mapBatchStoryboardRows } from './hostStoryboard';
import type { CanvasBatchTableData } from './types';
vi.mock('@xyflow/react', () => ({ Handle: () => null, Position: { Left: 'left', Right: 'right' }, useUpdateNodeInternals: () => () => {} }));
vi.mock('../canvas-resource-mention-textarea', () => ({ CanvasResourceMentionTextarea: ({ value, onChange, 'aria-label': label }: { value: string; onChange(value: string): void; 'aria-label': string }) => <textarea aria-label={label} value={value} onChange={event => onChange(event.target.value)} /> }));
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('renders and edits all imported script fields even on legacy tables, and exposes the real video-script action', () => {
  const capture = vi.fn();
  function Surface() {
    const original = createStoryboardRow(1, { id: 'shot', videoMotionPrompt: '原动作', narrativeIntent: '原意图' });
    const [table, setTable] = useState<CanvasBatchTableData>({ operation: 'creative', concurrency: 1, contentKind: 'storyboard',
      storyboardRows: [original], textColumns: STORYBOARD_EDITABLE_FIELDS.map(key => ({ id: `storyboard-${key}`, label: storyboardColumnLabel(key) })),
      rows: [{ id: 'shot', enabled: true, inputNodeIds: [], prompt: '原动作', cells: storyboardCells(original) }] });
    const node = { id: 'table', type: 'batch-table', position: { x: 0, y: 0 }, width: 1280, height: 560, metadata: { batchTable: table } };
    return <CanvasBatchTableNodeContent node={node} nodes={[node]} connections={[]} theme={canvasThemes.dark}
      onPatchTable={patch => setTable(current => ({ ...current, ...patch }))} onAddRow={() => {}} onRemoveRow={() => {}}
      onUpdateRow={(id, patch) => setTable(current => ({ ...current, rows: current.rows.map(row => row.id === id ? { ...row, ...patch } : row) }))}
      onFillRows={() => {}} onGenerate={() => {}} onCreateStoryboard={() => capture(mapBatchStoryboardRows(table))} onRetryItem={() => {}} onAddReferenceColumn={() => {}}
      renderStoryboardAssets={() => <button>选择镜头素材</button>} />;
  }
  render(<Surface />);
  for (const field of STORYBOARD_EDITABLE_FIELDS) expect((screen.getByRole('textbox', { name: `任务 1 ${storyboardColumnLabel(field)}` }) as HTMLTextAreaElement).readOnly).toBe(false);
  fireEvent.change(screen.getByRole('textbox', { name: '任务 1 叙事目的' }), { target: { value: '新的意图' } });
  fireEvent.change(screen.getByRole('textbox', { name: '任务 1 视频模板变量' }), { target: { value: '{"action":"跳跃"}' } });
  fireEvent.change(screen.getByRole('textbox', { name: '任务 1 关键帧时间（毫秒）' }), { target: { value: '1800' } });
  fireEvent.click(screen.getByRole('button', { name: '创建视频脚本' }));
  expect(capture).toHaveBeenCalledWith([expect.objectContaining({ id: 'shot', narrativeIntent: '新的意图', videoPromptTemplateVariables: { action: '跳跃' }, keyframeTimeMs: 1800 })]);
  expect(screen.getByRole('button', { name: '选择镜头素材' })).toBeTruthy();
});
