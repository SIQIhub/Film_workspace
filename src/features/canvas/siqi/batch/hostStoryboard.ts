import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from '../../application/canvasServices';
import { validateCanvasConnection } from '../../application/canvasConnectionRules';
import { collectInputReferences } from '../../application/graphReferenceResolver';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasEdge, type StoryboardGenFrameItem } from '../../domain/canvasNodes';
import { batchData } from './hostGraph';
import { storyboardRowsFromBatchTable } from './canvas-batch-storyboard';
import type { StoryboardRow } from './storyboard-model';
import type { CanvasBatchTableData } from './types';

export type BatchStoryboardFrame = StoryboardGenFrameItem & { sourceBatchRowId: string; storyboard: StoryboardRow };
const FIELDS = [
 ['plotDescription','画面描述'],['dialogue','台词'],['narrativeIntent','叙事目的'],['viewerPOV','观看视角'],
 ['performanceBlocking','表演调度'],['shotSize','景别'],['emotion','情绪'],['lightingAndAtmosphere','光影氛围'],
 ['audioEffects','音效'],['camera','机位'],['motion','运镜'],['timeBeats','时间节拍'],
 ['imageGenerationPrompt','首帧提示词'],['videoMotionPrompt','视频提示词'],['mustHave','必须包含'],
 ['optionalDetails','可选细节'],['continuityOut','衔接'],['negativePrompt','负面提示词'],
] as const;

/** Source row aliases/fallbacks are retained; unknown imported rows are validated before conversion. */
export function mapBatchStoryboardRows(table: CanvasBatchTableData): StoryboardRow[] {
  const ids = new Set<string>();
  for (const row of table.rows.filter(row => row.enabled !== false)) {
    if (!row.id || ids.has(row.id)) throw new Error('分镜行 ID 缺失或重复');
    ids.add(row.id);
  }
  const base = table.storyboardRows?.filter((row): row is Partial<StoryboardRow> => Boolean(row && typeof row === 'object' && !Array.isArray(row))) ?? [];
  return storyboardRowsFromBatchTable({ ...table, storyboardRows: base });
}

export function mapBatchStoryboardFrame(row: StoryboardRow): BatchStoryboardFrame {
  const detail = FIELDS.flatMap(([key,label]) => {
    const raw = row[key]; const text = Array.isArray(raw) ? raw.join('、') : String(raw ?? '').trim();
    return text ? [`${label}：${text}`] : [];
  });
  return { id: row.id, sourceBatchRowId: row.id, storyboard: structuredClone(row),
    description: [`镜头 ${row.shotNumber} · ${row.durationSeconds} 秒`, ...detail].join('\n') };
}

/** Exact grid sizes avoid padding with invented empty shots; large tables stay in current grid limits. */
export function batchStoryboardPages(rows: readonly StoryboardRow[]) {
  const pages: { rows: StoryboardRow[]; gridRows: number; gridCols: number }[] = [];
  let offset = 0;
  while (offset < rows.length) {
    let count = Math.min(81, rows.length - offset);
    let shape: { rows: number; cols: number } | undefined;
    while (!shape) {
      for (let cols = 1; cols <= 9; cols++) {
        const height = count / cols;
        if (Number.isInteger(height) && height <= 9 && (!shape || Math.abs(height-cols) < Math.abs(shape.rows-shape.cols))) shape = { rows: height, cols };
      }
      if (!shape) count--;
    }
    pages.push({ rows: rows.slice(offset, offset + count), gridRows: shape.rows, gridCols: shape.cols });
    offset += count;
  }
  return pages;
}

/** B11 adapts to the existing storyboard IMAGE board, not SIQI's independent video-script executor. */
export function createBatchStoryboard(nodeId: string): string[] {
  const state = useCanvasStore.getState();
  const source = state.nodes.find(node => node.id === nodeId);
  const table = batchData(source)?.batchTable;
  if (!source || !table || table.contentKind !== 'storyboard') throw new Error('当前表格不是结构化分镜表');
  const rows = mapBatchStoryboardRows(table);
  if (!rows.length) throw new Error('当前表格没有启用的分镜行');
  const sourceIds = [...new Set([...(table.storyboardSourceNodeIds ?? []), ...state.edges.filter(edge => edge.target === nodeId).map(edge => edge.source)])]
    .filter(id => state.nodes.some(node => node.id === id));
  const actualReferences = collectInputReferences(nodeId, state.nodes, state.edges).filter(ref => ref.kind === 'image').map(ref => ref.sourceNodeId);
  const imageIds = [...new Set([...actualReferences, ...rows.flatMap(row => row.imageNodeId ? [row.imageNodeId] : [])])];
  const pages = batchStoryboardPages(rows);
  const positions = state.findNodePositions(nodeId, pages.length, 480, 340);
  const additions: CanvasNode[] = pages.map((page,index) => canvasNodeFactory.createNode(CANVAS_NODE_TYPES.storyboardGen, positions[index], {
    displayName: `${table.storyboardTitle || '分镜'}${pages.length > 1 ? ` · ${index+1}` : ''}`,
    gridRows: page.gridRows, gridCols: page.gridCols, frames: page.rows.map(mapBatchStoryboardFrame),
    sourceBatchTableId: nodeId, sourceBatchRowIds: page.rows.map(row=>row.id), storyboardSourceNodeIds: sourceIds,
  }));
  let edges: CanvasEdge[] = [...state.edges];
  const nodes = [...state.nodes.map(node => node.selected ? {...node,selected:false} : node), ...additions.map((node,index)=>({...node,selected:index===0}))];
  for (const board of additions) {
    const sourceRowIds = Array.isArray(board.data.sourceBatchRowIds)
      ? board.data.sourceBatchRowIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    edges.push({id:crypto.randomUUID(),source:nodeId,target:board.id,sourceHandle:'source',targetHandle:'target',type:'disconnectableEdge',data:{relation:'batch-storyboard',sourceRowIds}});
    for (const imageId of imageIds) {
      if (!validateCanvasConnection(imageId,board.id,nodes,edges).valid) continue;
      edges.push({id:crypto.randomUUID(),source:imageId,target:board.id,sourceHandle:'source',targetHandle:'target',type:'disconnectableEdge'});
    }
  }
  if (state.commitGraphTransaction({expectedRevision:state.revision,nodes,edges,selectedNodeId:additions[0].id})===null) throw new Error('画布已更新，请重试');
  const saved=useCanvasStore.getState();useProjectStore.getState().saveCurrentProject(saved.nodes,saved.edges,saved.currentViewport,saved.history);
  return additions.map(node=>node.id);
}
