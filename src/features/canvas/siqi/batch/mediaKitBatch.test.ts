import { describe, expect, it } from 'vitest';
import { appendVideoRows, mediaKitRowInputs } from './mediaKitBatch';
import { normalizeBatchTableData } from './persistence';

describe('MediaKit batch rows', () => {
  it('preserves ordered duplicate videos, common audio and row overrides through reload', () => {
    const rows = appendVideoRows([], ['video-b', 'video-a', 'video-b']);
    expect(new Set(rows.map(row => row.id)).size).toBe(3);
    rows[1].mediaKitExtras = { audio: 'audio-override' };
    const { batchTable } = normalizeBatchTableData({batchTable: {operation: 'lip-sync', rows, mediaKitCommon: {audio: 'audio-common'}}}, 'table');
    expect(batchTable.operation).toBe('lip-sync');
    expect(batchTable.rows.map(row => mediaKitRowInputs(batchTable, row))).toEqual([
      {video: 'video-b', audio: 'audio-common'}, {video: 'video-a', audio: 'audio-override'}, {video: 'video-b', audio: 'audio-common'}
    ]);
  });
});
