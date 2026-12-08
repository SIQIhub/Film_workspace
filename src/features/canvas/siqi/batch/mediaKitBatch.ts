import { MEDIAKIT_TOOLS, mediaKitTool } from '@/features/mediakit/catalog';
import type { BatchVideoOperation, CanvasBatchRow, CanvasBatchTableData } from './types';

export function isBatchVideoOperation(value: unknown): value is BatchVideoOperation {
  return value === 'erase-video-subtitle-pro' || MEDIAKIT_TOOLS.some(tool => tool.batch && tool.id === value);
}

export function isFormerBatchOperation(value: unknown) {
  return value === 'enhance-video-generative' || value === 'martencode-video' || value === 'segment-scenes';
}

export function appendVideoRows(rows: CanvasBatchRow[], ids: string[], edgeIds: string[] = []): CanvasBatchRow[] {
  let index = 0;
  const filled = rows.map(row => !row.mediaKitVideoNodeId && row.enabled && ids[index]
    ? {...row, mediaKitVideoEdgeId: edgeIds[index], mediaKitVideoNodeId: ids[index++]} : row);
  return [...filled, ...ids.slice(index).map((mediaKitVideoNodeId, offset) => ({ mediaKitVideoEdgeId: edgeIds[index + offset], id: crypto.randomUUID(), enabled: true, prompt: '', inputNodeIds: [], mediaKitVideoNodeId }))];
}

export function mediaKitRowInputs(table: CanvasBatchTableData, row: CanvasBatchRow): Partial<Record<'video' | 'image' | 'audio', string>> {
  const role = mediaKitTool(table.operation).extra;
  const extra = role === 'audio' || role === 'image' ? row.mediaKitExtras?.[role] || table.mediaKitCommon?.[role] : undefined;
  return { video: row.mediaKitVideoNodeId, ...(role === 'audio' || role === 'image' ? { [role]: extra } : {}) };
}
