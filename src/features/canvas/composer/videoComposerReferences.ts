import type { MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import { getAssetPortableSource, persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasNodeFactory } from '../application/canvasServices';
import { validateCanvasConnection } from '../application/canvasConnectionRules';
import { collectInputReferences, graphReferenceKey, type GraphReferenceItem } from '../application/graphReferenceResolver';
import { remapPrompt } from '../application/removeNodeReference';
import { prepareNodeImageFromFile } from '../application/imageData';
import { prepareVideoNodeDataFromFile } from '../application/videoUpload';
import { CANVAS_NODE_TYPES, isAiVideoNode, type CanvasNode, type CanvasEdge, type CanvasNodeData } from '../domain/canvasNodes';
import type { PromptDraft } from './usePromptDraft';

function commit(nodeId: string, draft: PromptDraft, graph: ReturnType<typeof useCanvasStore.getState>, nodes: CanvasNode[], edges: CanvasEdge[], before: GraphReferenceItem[]) {
  const after = collectInputReferences(nodeId, nodes, edges);
  const prompt = remapPrompt(draft.read(), before, after);
  if (graph.commitGraphTransaction({ expectedRevision: graph.revision, nodes: nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, prompt } } : node), edges, selectedNodeId: graph.selectedNodeId }) === null) throw new Error('画布已更新，请重试');
  (draft.acceptCommitted ?? draft.flush)(prompt);
  return after;
}

export function moveVideoReference(nodeId: string, key: string, to: number, draft: PromptDraft) {
  const graph = useCanvasStore.getState();
  const before = collectInputReferences(nodeId, graph.nodes, graph.edges);
  const order = before.map(graphReferenceKey);
  const at = order.indexOf(key);
  if (at < 0 || to < 0 || to >= order.length || at === to) return;
  order.splice(at, 1); order.splice(to, 0, key);
  const nodes = graph.nodes.map(node => node.id === nodeId && isAiVideoNode(node) ? { ...node, data: { ...node.data, videoReferenceOrder: order } } : node);
  commit(nodeId, draft, graph, nodes, graph.edges, before);
}

/** Migrated reference-shelf actions, adapted to the host's durable assets and graph transaction. */
export async function chooseVideoReference(nodeId: string, source: File | MediaAssetRecord, draft: PromptDraft, replacing?: GraphReferenceItem) {
  const projectId = useProjectStore.getState().currentProjectId;
  const file = source instanceof File;
  const kind = file ? source.type.split('/')[0] : source.kind;
  let data: Partial<CanvasNodeData>;
  if (file) {
    if (kind === 'image') data = { ...await prepareNodeImageFromFile(source) };
    else if (kind === 'video') data = await prepareVideoNodeDataFromFile(source);
    else if (kind === 'audio') { const url = await persistAssetBlob(source); data = { audioUrl: url, localAudioUrl: url }; }
    else throw new Error('请选择图片、视频或音频');
  } else {
    const url = await getAssetPortableSource(source.source);
    data = kind === 'image' ? { imageUrl: url, aspectRatio: String(source.metadata.aspectRatio || '1:1') }
      : kind === 'video' ? { videoUrl: url, aspectRatio: String(source.metadata.aspectRatio || '16:9') }
      : { audioUrl: url };
  }
  if (projectId !== useProjectStore.getState().currentProjectId) throw new Error('画布已切换，请重试');
  const graph = useCanvasStore.getState();
  const target = graph.nodes.find(node => node.id === nodeId);
  if (!isAiVideoNode(target)) throw new Error('视频生成节点已不存在');
  const before = collectInputReferences(nodeId, graph.nodes, graph.edges);
  const old = replacing && before.find(item => graphReferenceKey(item) === graphReferenceKey(replacing));
  if (replacing && !old) throw new Error('此引用已改变，请重新选择');
  if (old && old.kind !== kind) throw new Error('替换素材须保持相同类型');
  const direct = !file && source.projectId === projectId ? graph.nodes.find(node => node.id === source.nodeId
    && (node.data.imageUrl || node.data.localVideoUrl || node.data.videoUrl || node.data.localAudioUrl || node.data.audioUrl) === source.source) : undefined;
  const type = kind === 'image' ? CANVAS_NODE_TYPES.upload : kind === 'video' ? CANVAS_NODE_TYPES.video : CANVAS_NODE_TYPES.audio;
  const added = direct ?? canvasNodeFactory.createNode(type, { x: target.position.x - 400, y: target.position.y + before.length * 45 }, { ...data, displayName: source.name, sourceFileName: source.name });
  let nodes = direct ? graph.nodes : [...graph.nodes, added];
  let edges = graph.edges;
  if (old) edges = edges.flatMap(edge => {
    if (edge.target !== nodeId) return [edge];
    const members = collectInputReferences(nodeId, graph.nodes, graph.edges.filter(candidate => candidate.target !== nodeId || candidate === edge));
    if (!members.some(item => graphReferenceKey(item) === graphReferenceKey(old))) return [edge];
    if (members.length === 1) return [];
    return [{ ...edge, data: { ...edge.data, omittedInputReferences: [...(Array.isArray(edge.data?.omittedInputReferences) ? edge.data.omittedInputReferences : []), graphReferenceKey(old)] } }];
  });
  const validation = validateCanvasConnection(added.id, nodeId, nodes, edges);
  if (!validation.valid) throw new Error('当前视频节点不接受此素材');
  if (validation.existingEdgeId) return before.find(item => item.sourceNodeId === added.id);
  edges = [...edges, { id: crypto.randomUUID(), source: added.id, target: nodeId, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' }];
  const replaced = old ? { ...old, sourceNodeId: added.id, sourceItemId: undefined, viaTagNodeId: undefined } : undefined;
  if (old && replaced) {
    const order = before.map(item => graphReferenceKey(item) === graphReferenceKey(old) ? graphReferenceKey(replaced) : graphReferenceKey(item));
    const oldUrl = old.imageUrl || old.videoUrl || old.audioUrl;
    const newUrl = data.imageUrl || data.videoUrl || data.audioUrl;
    const slots = target.data.referenceSlots;
    const referenceSlots = slots && Object.fromEntries(Object.entries(slots).map(([key, values]) => [key, values.map(url => url === oldUrl && typeof newUrl === 'string' ? newUrl : url)]));
    const frame = (id: string | undefined) => id === graphReferenceKey(old) || id === old.sourceNodeId ? graphReferenceKey(replaced) : id;
    nodes = nodes.map(node => node.id === nodeId ? { ...node, data: { ...node.data, videoReferenceOrder: order, referenceSlots,
      videoStartFrameNodeId: frame(target.data.videoStartFrameNodeId), videoEndFrameNodeId: frame(target.data.videoEndFrameNodeId) } } : node);
  }
  return commit(nodeId, draft, graph, nodes, edges, before.map(item => item === old && replaced ? replaced : item)).find(item => item.sourceNodeId === added.id);
}
