import { describe, expect, it } from 'vitest';
import { normalizeBatchTableData } from './persistence';
import { mapBatchStoryboardRows } from './hostStoryboard';
import { STORYBOARD_EDITABLE_FIELDS } from './source-storyboard-import';

describe('legacy saved storyboard column repair', () => {
  it('restores truncated fields by stable ID while preserving column order, user cells, empty values and custom fields', () => {
    const oldColumns = [{ id: 'custom', label: '我的备注' }, ...STORYBOARD_EDITABLE_FIELDS.slice(0, 10).map(field => ({ id: `storyboard-${field}`, label: field }))];
    const raw = { batchTable: { operation: 'creative', concurrency: 1, contentKind: 'storyboard', textColumns: oldColumns,
      rows: [{ id: 'shot', enabled: true, inputNodeIds: [], prompt: '原文', cells: { custom: '保留', 'storyboard-dialogue': '', 'storyboard-negativePrompt': '用户改过' } }],
      storyboardRows: [{ id: 'shot', durationSeconds: 4, plotDescription: '原画面', dialogue: '旧对白不可恢复', negativePrompt: '旧负面词', emotion: '高兴', sourceStartMs: 0, keyframeTimeMs: 500,
        characters: [{ name: '主角' }], videoPromptTemplateVariables: { action: '挥手' } }] } };
    const table = normalizeBatchTableData(raw, 'table').batchTable;
    expect(table.textColumns?.slice(0, oldColumns.length)).toEqual(oldColumns);
    expect(new Set(table.textColumns?.map(column => column.id)).size).toBe(27);
    expect(table.rows[0].cells).toMatchObject({ custom: '保留', 'storyboard-dialogue': '', 'storyboard-negativePrompt': '用户改过', 'storyboard-emotion': '高兴', 'storyboard-sourceStartMs': '0' });
    expect(mapBatchStoryboardRows(table)[0]).toMatchObject({ dialogue: '', negativePrompt: '用户改过', plotDescription: '原画面', characters: [{ name: '主角' }], videoPromptTemplateVariables: { action: '挥手' } });
    expect(normalizeBatchTableData(JSON.parse(JSON.stringify({ batchTable: table })), 'table').batchTable).toEqual(table);
  });
  it('retains alias-column edits rather than resurrecting older snapshot values', () => {
    const table = normalizeBatchTableData({ batchTable: { contentKind: 'storyboard', textColumns: [{ id: 'my-camera', label: '镜头设计' }],
      rows: [{ id: 'one', cells: { 'my-camera': '新机位' } }], storyboardRows: [{ id: 'one', camera: '旧机位' }] } }, 'table').batchTable;
    expect(table.rows[0].cells?.['storyboard-camera']).toBe('新机位');
  });
});
