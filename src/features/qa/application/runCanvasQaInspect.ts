import { ensureBibleStore } from '@/features/bible/bibleRepository';
import { useCanvasStore } from '@/stores/canvasStore';
import type { QaReport } from '../domain/types';
import { inspect } from './canvasQaService';

/** Run QA on selected nodes, or the whole project when nothing is selected. */
export async function runCanvasQaInspect(explicitNodeIds?: string[]): Promise<QaReport> {
  await ensureBibleStore().catch(() => undefined);
  const nodes = useCanvasStore.getState().nodes;
  const selectedIds = nodes.filter((node) => node.selected).map((node) => node.id);
  const nodeIds = explicitNodeIds?.length
    ? explicitNodeIds
    // selection scope wins; otherwise whole-project storyboard tables
    : selectedIds.length
      ? selectedIds
      : undefined;
  const scope = nodeIds?.length ? 'nodes' : 'project';
  return inspect({ scope, ...(nodeIds?.length ? { nodeIds } : {}) });
}