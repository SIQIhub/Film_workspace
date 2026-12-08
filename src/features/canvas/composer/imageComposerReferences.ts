import type { MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from '../application/canvasServices';
import { validateCanvasConnection } from '../application/canvasConnectionRules';
import { collectInputReferences, graphReferenceKey, type GraphReferenceItem } from '../application/graphReferenceResolver';
import { remapPrompt } from '../application/removeNodeReference';
import { prepareNodeImageFromFile } from '../application/imageData';
import { CANVAS_NODE_TYPES, isImageEditNode, type CanvasEdge, type CanvasNode } from '../domain/canvasNodes';
import type { PromptDraft } from './usePromptDraft';

function commitEdit(nodeId: string, draft: PromptDraft, graph: ReturnType<typeof useCanvasStore.getState>, nodes: CanvasNode[], edges: CanvasEdge[], before: GraphReferenceItem[]) {
  const after = collectInputReferences(nodeId, nodes, edges);
  const prompt = remapPrompt(draft.read(), before, after);
  const updated = nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, prompt } } : node);
  if (graph.commitGraphTransaction({ expectedRevision: graph.revision, nodes: updated, edges, selectedNodeId: graph.selectedNodeId }) === null) throw new Error('画布已更新，请重试');
  (draft.acceptCommitted ?? draft.flush)(prompt);
  return after;
}

export function moveImageReference(nodeId: string, key: string, to: number, draft: PromptDraft) {
  const graph = useCanvasStore.getState();
  const before = collectInputReferences(nodeId, graph.nodes, graph.edges);
  const order = before.map(graphReferenceKey);
  const at = order.indexOf(key);
  if (at < 0 || to < 0 || to >= order.length || at === to) return;
  order.splice(at, 1);
  order.splice(to, 0, key);
  const byKey = new Map(before.map(item => [graphReferenceKey(item), item]));
  const rank = new Map(order.map((identity, index) => [byKey.get(identity)?.imageUrl, index]));
  const nodes = graph.nodes.map(node => {
    if (node.id !== nodeId || !isImageEditNode(node)) return node;
    const slots = node.data.referenceSlots;
    const referenceSlots = slots && Object.fromEntries(Object.entries(slots).map(([slot, sources]) => [slot,
      [...sources].sort((left, right) => (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity))]));
    return { ...node, data: { ...node.data, imageReferenceOrder: order, referenceSlots } };
  });
  commitEdit(nodeId, draft, graph, nodes, graph.edges, before);
}

/** Preparing a file may take time. Change the graph once, after verifying the active document and old reference. */
export async function chooseImageReference(nodeId: string, source: File | MediaAssetRecord, draft: PromptDraft, replacing?: GraphReferenceItem) {
  const projectId = useProjectStore.getState().currentProjectId;
  const file = source instanceof File;
  const prepared = file ? await prepareNodeImageFromFile(source) : undefined;
  const original = file ? prepared!.imageUrl : await getAssetPortableSource(source.source);
  if (projectId !== useProjectStore.getState().currentProjectId) throw new Error('画布已切换，请重试');
  const graph = useCanvasStore.getState();
  const target = graph.nodes.find(node => node.id === nodeId);
  if (!target || (!isImageEditNode(target) && target.type !== CANVAS_NODE_TYPES.aiText) || graph.selectedNodeId !== nodeId) {
    throw new Error('请重新选中当前节点');
  }
  let nodes = graph.nodes;
  let edges = graph.edges;
  const before = collectInputReferences(nodeId, nodes, edges);
  const old = replacing && before.find(item => graphReferenceKey(item) === graphReferenceKey(replacing) && item.imageUrl === replacing.imageUrl);
  if (replacing && !old) throw new Error('此参考图已改变，请重新选择');
  const direct = !file && source.projectId === projectId ? nodes.find(node => node.id === source.nodeId && node.data.imageUrl === source.source) : undefined;
  if (old && direct?.id === old.sourceNodeId) return old;
  const sourceNode = direct ?? canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload, {
    x: target.position.x - 300, y: target.position.y + before.length * 50,
  }, { imageUrl: original, previewImageUrl: file ? prepared!.previewImageUrl : null,
    aspectRatio: file ? prepared!.aspectRatio : typeof source.metadata.aspectRatio === 'string' ? source.metadata.aspectRatio : '1:1',
    sourceFileName: source.name, displayName: source.name });
  if (!direct) nodes = [...nodes, sourceNode];
  if (old) {
    const oldKey = graphReferenceKey(old);
    edges = edges.flatMap(edge => {
      if (edge.target !== nodeId) return [edge];
      // Resolve through tags and multi-frame nodes exactly as the actual provider request does.
      const members = collectInputReferences(nodeId, graph.nodes, graph.edges.filter(candidate => candidate.target !== nodeId || candidate === edge));
      if (!members.some(member => graphReferenceKey(member) === oldKey)) return [edge];
      if (members.length === 1) return [];
      const omitted = Array.isArray(edge.data?.omittedInputReferences) ? edge.data.omittedInputReferences : [];
      return [{ ...edge, data: { ...edge.data, omittedInputReferences: [...omitted, oldKey] } }];
    });
  }
  const validation = validateCanvasConnection(sourceNode.id, nodeId, nodes, edges);
  if (!validation.valid) throw new Error('无法连接这张图，请检查节点和连线方向');
  if (validation.existingEdgeId) {
    if (old) throw new Error('这张图片已在参考列表中');
    return before.find(item => item.sourceNodeId === sourceNode.id && item.kind === 'image');
  }
  const edge: CanvasEdge = { id: crypto.randomUUID(), source: sourceNode.id, target: nodeId, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' };
  edges = [...edges, edge];
  const replaced = old ? { ...old, sourceNodeId: sourceNode.id, sourceItemId: undefined, viaTagNodeId: undefined } : undefined;
  if (old && replaced) {
    const oldKey = graphReferenceKey(old);
    const order = before.map(item => graphReferenceKey(item) === oldKey ? graphReferenceKey(replaced) : graphReferenceKey(item));
    const slots = isImageEditNode(target) ? target.data.referenceSlots : undefined;
    const referenceSlots = slots && Object.fromEntries(Object.entries(slots).map(([key, values]) =>
      [key, values.map(url => url === old.imageUrl ? sourceNode.data.imageUrl as string : url)]));
    nodes = nodes.map(node => node === target ? { ...target, data: { ...target.data, imageReferenceOrder: order, referenceSlots } } : node);
  }
  const after = commitEdit(nodeId, draft, graph, nodes, edges, before.map(item => item === old && replaced ? replaced : item));
  return after.find(item => item.sourceNodeId === sourceNode.id && item.kind === 'image');
}

export function linkImageNames(text: string, refs: readonly GraphReferenceItem[]): string {
  const names = new Map<string, string | null>();
  for (const ref of refs) for (const name of [ref.label, ref.title]) {
    if (!name || name.startsWith('@')) continue;
    names.set(name, names.has(name) && names.get(name) !== ref.token ? null : ref.token);
  }
  const escape = (str: string) => str.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const options = [...names.keys()].filter(name => names.get(name)).sort((a,b) => b.length - a.length);
  if (!options.length) return text;
  // Consume existing mentions first so a title inside an existing token never changes it.
  const tokens = refs.map(ref => escape(ref.token)).sort((a,b) => b.length - a.length);
  const matches = new RegExp('(?:' + tokens.join('|') + ')(?![0-9])|(?<![@＠A-Za-z0-9_])(?:' + options.map(escape).join('|') + ')(?![A-Za-z0-9_])', 'g');
  return text.replace(matches, value => names.get(value) ?? value);
}
