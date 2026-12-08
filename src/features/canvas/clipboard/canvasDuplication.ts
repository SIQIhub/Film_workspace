import { CANVAS_NODE_TYPES, isAiVideoNode, isTagGroupNode, isVideoNode, type CanvasEdge, type CanvasNode, type CanvasNodeData } from '../domain/canvasNodes';
import { resolveNodeDisplayName } from '../domain/nodeDisplay';
import { buildDuplicateEdge, cloneNodeData, resolveAbsoluteNodePosition } from './clipboardIO';
import { collectInputReferences, graphReferenceKey } from '../application/graphReferenceResolver';
import { normalizeBatchStacks } from '../application/stacks';
import { normalizeBatchTableData } from '../siqi/batch/persistence';
import type { CanvasPluginNodeData } from '../plugins/types';

export interface CanvasNodeCopy {
  sourceNodeId: string;
  nodeId: string;
  /** Absolute canvas position; children of a copied group keep their relative position. */
  position?: { x: number; y: number };
}

export interface DuplicatedCanvasGraph {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  idMap: Map<string, string>;
}

/** A copied generator's saved input order and per-edge member replacements follow the copied media IDs. */
function copyReferenceKeys(keys: unknown[], idMap: Map<string, string>): string[] {
  return keys.flatMap(key => {
    if (typeof key !== 'string') return [];
    try {
      const tuple: unknown = JSON.parse(key);
      if (!Array.isArray(tuple) || tuple.length !== 4 || typeof tuple[1] !== 'string') return [];
      const [kind, sourceId, itemId, viaTag] = tuple;
      return [JSON.stringify([kind, idMap.get(sourceId) ?? sourceId, itemId, typeof viaTag === 'string' ? idMap.get(viaTag) ?? viaTag : viaTag])];
    } catch { return []; }
  });
}

function copyData(source: CanvasNode, name: string, idMap: Map<string, string>, existingNodeIds: Set<string>, copiedEdgeIds: Map<string, string>): CanvasNodeData {
  const data = cloneNodeData(source.data);
  data.displayName = name;
  if (source.type === CANVAS_NODE_TYPES.group) data.label = name;
  if ('isGenerating' in data) data.isGenerating = false;
  if ('isStreaming' in data) data.isStreaming = false;
  for (const key of [
    'generationStartedAt', 'generationJobId', 'generationLastJobId', 'generationProviderId',
    'generationClientSessionId', 'generationError', 'generationErrorDetails', 'generationRetryResultUrl',
  ]) {
    if (key in data) data[key] = null;
  }
  for (const key of ['generationStoryboardMetadata', 'generationDebugContext', 'generationJobState', 'generationJobPhase']) {
    delete data[key];
  }
  if (typeof data.resultNodeId === 'string') data.resultNodeId = idMap.get(data.resultNodeId) ?? null;
  if (source.type === CANVAS_NODE_TYPES.batchTable) {
    const normalized = normalizeBatchTableData(data, source.id);
    const reference = (id: string) => idMap.get(id) ?? (existingNodeIds.has(id) ? id : '');
    const copyExtras = (extras?: Partial<Record<'image' | 'audio', string>>) => extras && Object.fromEntries(
      Object.entries(extras).map(([kind, id]) => [kind, reference(id)]).filter(([, id]) => id));
    data.batchTable = { ...normalized.batchTable,
      mediaKitCommon: copyExtras(normalized.batchTable.mediaKitCommon),
      referenceColumnInputs: Object.fromEntries(Object.entries(normalized.batchTable.referenceColumnInputs || {}).map(([column, ids]) => [column, ids.map(reference).filter(Boolean)])),
      rows: normalized.batchTable.rows.map(row => ({ ...row,
        mediaKitVideoNodeId: row.mediaKitVideoNodeId ? reference(row.mediaKitVideoNodeId) : undefined,
        mediaKitVideoEdgeId: row.mediaKitVideoEdgeId && copiedEdgeIds.get(row.mediaKitVideoEdgeId), mediaKitExtras: copyExtras(row.mediaKitExtras), inputNodeIds: row.inputNodeIds.map(reference), textNodeIds: row.textNodeIds?.map(reference).filter(Boolean),
        outputNodeId: row.outputNodeId ? idMap.get(row.outputNodeId) : undefined,
        generatedInputSignature: undefined, inputChanged: Boolean(row.outputNodeId && idMap.has(row.outputNodeId)) })),
      // storyboardRows is a parallel graph to rows; remap canvas node refs or copied tables keep pointing at the original.
      storyboardRows: normalized.batchTable.storyboardRows?.map((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
        const next = { ...row } as Record<string, unknown>;
        for (const key of ['imageNodeId', 'videoNodeId'] as const) {
          const value = next[key];
          if (typeof value !== 'string' || !value) continue;
          const mapped = reference(value);
          if (mapped) next[key] = mapped;
          else delete next[key];
        }
        if (Array.isArray(next.assetBindings)) {
          next.assetBindings = next.assetBindings.flatMap((binding) => {
            if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return [];
            const entry = binding as Record<string, unknown>;
            if (typeof entry.nodeId !== 'string' || !entry.nodeId) return [binding];
            const mapped = reference(entry.nodeId);
            return mapped ? [{ ...entry, nodeId: mapped }] : [];
          });
        }
        return next;
      }),
      storyboardSourceNodeIds: normalized.batchTable.storyboardSourceNodeIds?.map(reference).filter(Boolean),
    };
    data.generationBatches = [];
  }
  if (typeof data.batchSourceNodeId === 'string') {
    data.batchSourceNodeId = idMap.get(data.batchSourceNodeId);
    for (const key of ['batchRunId', 'batchItemId', 'batchAttempt', 'batchInputSignature', 'batchResultInputSignature']) delete data[key];
  }
  if (source.type === CANVAS_NODE_TYPES.mediaConversion) {
    const conversion = (data as CanvasPluginNodeData).mediaConversion;
    if (conversion) data.mediaConversion = { ...conversion, status: conversion.resultStorageKey ? 'stale' : 'idle', runId: undefined,
      sourceNodeId: conversion.sourceNodeId ? idMap.get(conversion.sourceNodeId) ?? conversion.sourceNodeId : undefined,
      sourceFingerprint: undefined, errorCode: undefined, errorMessage: undefined };
  }
  if (source.type === CANVAS_NODE_TYPES.artCritique) {
    const critique = (data as CanvasPluginNodeData).artCritique;
    if (critique) data.artCritique = { ...critique, status: critique.report ? 'stale' : 'idle', lastRunId: undefined, stageReceipts: undefined, stageTaskIds: undefined, billingRunId: undefined,
      sourceNodeId: critique.sourceNodeId ? idMap.get(critique.sourceNodeId) ?? critique.sourceNodeId : undefined,
      sourceFingerprint: undefined, errorCode: undefined, errorMessage: undefined };
  }
  if (Array.isArray(data.imageReferenceOrder)) data.imageReferenceOrder = copyReferenceKeys(data.imageReferenceOrder, idMap);
  if (isTagGroupNode(source)) {
    data.memberNodeIds = source.data.memberNodeIds.map((id) => idMap.get(id) ?? id);
    if (source.data.legacyMemberTagIds) data.legacyMemberTagIds = source.data.legacyMemberTagIds.map((id) => idMap.get(id) ?? id);
  }
  return data;
}

/** Shared by ⌘D, internal paste and Agent duplicate commands. Callers choose the edge set:
 * paste supplies only internal edges; duplicate supplies every edge touching the selection.
 * Every selected endpoint is remapped exactly once, leaving external endpoints unchanged.
 */
export function duplicateCanvasGraph(input: {
  sourceNodes: CanvasNode[];
  sourceEdges: CanvasEdge[];
  existingNodes: CanvasNode[];
  existingEdges: CanvasEdge[];
  copies: CanvasNodeCopy[];
  offset?: { x: number; y: number };
}): DuplicatedCanvasGraph {
  const idMap = new Map(input.copies.map((copy) => [copy.sourceNodeId, copy.nodeId]));
  const existingNodeIds = new Set(input.existingNodes.map(node => node.id));
  const sourceMap = new Map([...input.existingNodes, ...input.sourceNodes].map((node) => [node.id, node]));
  const occupiedNames = new Set(input.existingNodes.map((node) => resolveNodeDisplayName(node.type, node.data)));
  // Copied stacks have independent membership; a partial single-result copy is always visible.
  const copiedBatches = new Map<string, string[]>();
  for (const copy of input.copies) {
    const source = sourceMap.get(copy.sourceNodeId);
    if (typeof source?.data.batchId !== 'string') continue;
    const members = copiedBatches.get(source.data.batchId);
    if (members) members.push(copy.nodeId); else copiedBatches.set(source.data.batchId, [copy.nodeId]);
  }
  const copiedEdgeIds = new Map<string, string>();
  const edgeIds = new Set(input.existingEdges.map((edge) => edge.id));
  const edges = input.sourceEdges.flatMap((edge) => {
    const source = idMap.get(edge.source);
    const target = idMap.get(edge.target);
    if (!source && !target) return [];
    // An internal clipboard can outlive its external neighbors or originating canvas.
    if ((!source && !existingNodeIds.has(edge.source)) || (!target && !existingNodeIds.has(edge.target))) return [];
    const copy = buildDuplicateEdge(edge, source ?? edge.source, target ?? edge.target, edgeIds);
    copiedEdgeIds.set(edge.id, copy.id);
    if (Array.isArray(copy.data?.omittedInputReferences)) {
      copy.data = { ...copy.data, omittedInputReferences: copyReferenceKeys(copy.data.omittedInputReferences, idMap) };
    }
    return [copy];
  });
  const nodes = input.copies.map((copy): CanvasNode => {
    const source = sourceMap.get(copy.sourceNodeId);
    if (!source) throw new Error(`Cannot duplicate missing node ${copy.sourceNodeId}.`);
    const base = resolveNodeDisplayName(source.type, source.data);
    let name = `${base}-副本`;
    for (let index = 2; occupiedNames.has(name); index += 1) name = `${base}-副本${index}`;
    occupiedNames.add(name);
    const parentId = source.parentId ? idMap.get(source.parentId) : undefined;
    const absolute = resolveAbsoluteNodePosition(source, sourceMap);
    const data = copyData(source, name, idMap, existingNodeIds, copiedEdgeIds);
    const batch = typeof source.data.batchId === 'string' ? copiedBatches.get(source.data.batchId) : undefined;
    if (batch) {
      data.batchId = `batch-copy:${batch[0]}`;
      data.batchCollapsed = batch.length > 1 && source.data.batchCollapsed === true;
      data.batchPrimary = batch.length === 1 || source.data.batchPrimary === true;
      data.batchTotal = batch.length;
    }
    const offset = input.offset ?? { x: 44, y: 30 };
    return {
      ...cloneNodeData(source),
      id: copy.nodeId,
      data,
      parentId,
      extent: parentId ? source.extent : undefined,
      position: parentId ? { ...source.position } : copy.position ?? { x: absolute.x + offset.x, y: absolute.y + offset.y },
      selected: false,
      dragging: false,
      hidden: false,
    };
  });
  const graphNodes = [...input.existingNodes, ...nodes];
  const graphEdges = [...input.existingEdges, ...edges];
  const videoIds = new Set(graphNodes.filter(isVideoNode).map(node => node.id));
  for (const node of nodes) {
    if (!isAiVideoNode(node)) continue;
    const data = node.data;
    if (data.videoReferenceOrder || data.videoStartFrameNodeId || data.videoEndFrameNodeId) {
      const references = collectInputReferences(node.id, graphNodes, graphEdges);
      const order = new Set(references.map(graphReferenceKey));
      const frames = new Set(references.filter(ref => ref.kind === 'image' && ref.imageUrl)
        .flatMap(ref => [ref.sourceNodeId, graphReferenceKey(ref)]));
      for (const field of ['videoStartFrameNodeId', 'videoEndFrameNodeId'] as const) {
        const value = data[field];
        if (!value) continue;
        const id = copyReferenceKeys([value], idMap)[0] ?? idMap.get(value) ?? value;
        data[field] = frames.has(id) ? id : undefined;
      }
      if (Array.isArray(data.videoReferenceOrder)) {
        data.videoReferenceOrder = copyReferenceKeys(data.videoReferenceOrder, idMap).filter(key => order.has(key));
      }
    }
    const selection = data.videoVersionSelection;
    if (!selection && !Array.isArray(data.hiddenVideoVersionIds)) continue;
    const results = new Set(edges.filter(edge => edge.source === node.id && videoIds.has(edge.target)
      && (edge.data?.provenance === 'generationResult' || edge.target === data.resultNodeId)).map(edge => edge.target));
    const remap = (id: string) => idMap.get(id) ?? id;
    if (selection) {
      const latestResultId = remap(selection.latestResultId), resultId = remap(selection.resultId);
      data.videoVersionSelection = results.has(latestResultId) && (results.has(resultId) || resultId === node.id)
        ? { latestResultId, resultId } : undefined;
    }
    if (Array.isArray(data.hiddenVideoVersionIds)) {
      data.hiddenVideoVersionIds = data.hiddenVideoVersionIds.map(remap).filter(id => results.has(id));
    }
  }
  return { nodes: normalizeBatchStacks(nodes), edges, idMap };
}
