import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { withCanvasHistoryAgentTurn } from '@/stores/canvasHistory';
import { useCanvasStore } from '@/stores/canvasStore';
import { inspect } from './canvasQaService';

function relatedBatchTableNodeIds(nodeIds: readonly string[]): string[] {
  if (!nodeIds.length) return [];
  const state = useCanvasStore.getState();
  const requested = new Set(nodeIds);
  const tables = new Set<string>();
  for (const node of state.nodes) {
    if (node.type !== CANVAS_NODE_TYPES.batchTable) continue;
    const touched = state.edges.some((edge) => (
      (requested.has(edge.source) && edge.target === node.id)
      || (requested.has(edge.target) && edge.source === node.id)
    ));
    if (touched) tables.add(node.id);
  }
  for (const node of state.nodes) {
    if (node.type !== CANVAS_NODE_TYPES.batchTable) continue;
    const data = node.data as { batchTable?: { storyboardRows?: { imageNodeId?: string; videoNodeId?: string }[] } };
    const rows = data.batchTable?.storyboardRows ?? [];
    const linked = rows.some((row) => {
      if (!row || typeof row !== 'object') return false;
      const imageId = 'imageNodeId' in row && typeof row.imageNodeId === 'string' ? row.imageNodeId : '';
      const videoId = 'videoNodeId' in row && typeof row.videoNodeId === 'string' ? row.videoNodeId : '';
      return requested.has(imageId) || requested.has(videoId);
    });
    if (linked) tables.add(node.id);
  }
  return [...tables];
}

/** Fire-and-forget post-generation QA; updates node qaStatus metadata without paid side effects. */
export function onGenerationSucceeded(nodeIds: string[], agentTurnId?: string): void {
  if (!nodeIds.length) return;
  const batchTables = relatedBatchTableNodeIds(nodeIds);
  const targets = batchTables.length > 0 ? batchTables : nodeIds;
  void inspect({
    scope: 'nodes',
    nodeIds: targets,
    dimensions: ['continuity', 'asset-consistency', 'prompt-quality'],
  })
    .then((report) => {
      const applyQaPatches = () => {
        const currentNodes = useCanvasStore.getState().nodes;
        for (const targetId of targets) {
          const targetNode = currentNodes.find((n) => n.id === targetId);
          if (!targetNode) continue;
          const raw = targetNode.data as Record<string, unknown>;
          const stillHasResult = targetNode.type === CANVAS_NODE_TYPES.batchTable
            || Boolean(raw.imageUrl || raw.previewImageUrl || raw.videoUrl || raw.localVideoUrl || raw.audioUrl || raw.localAudioUrl);
          if (!stillHasResult) continue;
          const nodeFindings = report.findings.filter((f) => f.nodeId === targetId);
          const hasError = nodeFindings.some((f) => f.severity === 'error');
          const hasWarning = nodeFindings.some((f) => f.severity === 'warning');
          useCanvasStore.getState().updateNodeData(targetId, {
            qaReportId: report.id,
            qaFindingCount: nodeFindings.length,
            qaStatus: hasError ? 'error' : hasWarning ? 'warning' : 'passed',
          });
        }
      };
      if (agentTurnId) {
        withCanvasHistoryAgentTurn(agentTurnId, applyQaPatches);
      } else {
        const patches = new Map<string, Record<string, unknown>>();
        const currentNodes = useCanvasStore.getState().nodes;
        for (const targetId of targets) {
          const targetNode = currentNodes.find((n) => n.id === targetId);
          if (!targetNode) continue;
          const nodeFindings = report.findings.filter((f) => f.nodeId === targetId);
          const hasError = nodeFindings.some((f) => f.severity === 'error');
          const hasWarning = nodeFindings.some((f) => f.severity === 'warning');
          patches.set(targetId, {
            qaReportId: report.id,
            qaFindingCount: nodeFindings.length,
            qaStatus: hasError ? 'error' : hasWarning ? 'warning' : 'passed',
          });
        }
        if (patches.size > 0) {
          useCanvasStore.setState((state) => ({
            nodes: state.nodes.map((node) => {
              const patch = patches.get(node.id);
              return patch ? { ...node, data: { ...node.data, ...patch } as typeof node.data } : node;
            }),
          }));
        }
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('osc:qa-report-updated', { detail: { report } }));
      }
    })
    .catch(() => undefined);
}