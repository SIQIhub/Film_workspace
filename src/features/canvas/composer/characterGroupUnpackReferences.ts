import {
  collectInputReferences,
  type GraphReferenceItem,
} from '@/features/canvas/application/graphReferenceResolver';
import {
  isCharacterGroupContainer,
  isAssetOrganizerContainer,
  isCharacterSetContainer,
  inspectCharacterGroup,
} from '@/features/canvas/domain/containerGroupInspector';
import {
  CANVAS_NODE_TYPES,
  isGroupNode,
  isInternalCanvasEdge,
  type CanvasEdge,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';

function groupTitle(node: CanvasNode): string {
  return resolveNodeDisplayName(node.type, node.data)
    || (typeof (node.data as { label?: string }).label === 'string' ? (node.data as { label: string }).label : node.id);
}

function unpackInspectableContainer(
  nodes: CanvasNode[],
  containerId: string,
  viaGroupNodeId: string,
  groupTitleValue: string,
): GraphReferenceItem[] {
  const inspected = inspectCharacterGroup(nodes, containerId);
  const references: GraphReferenceItem[] = [];
  const base = {
    groupNodeId: viaGroupNodeId,
    groupTitle: groupTitleValue,
    groupToken: `@${groupTitleValue}`,
  };

  const descriptionText = inspected.description?.text ?? inspected.description?.content;
  if (descriptionText) {
    references.push({
      ...base,
      kind: 'text',
      sourceNodeId: inspected.description!.nodeId,
      title: `${groupTitleValue} · 描述`,
      label: '',
      token: '',
      content: descriptionText,
    });
  }

  if (inspected.image?.imageUrl) {
    references.push({
      ...base,
      kind: 'image',
      sourceNodeId: inspected.image.nodeId,
      title: `${groupTitleValue} · 形象`,
      label: '',
      token: '',
      imageUrl: inspected.image.imageUrl,
      previewImageUrl: inspected.image.previewImageUrl ?? inspected.image.imageUrl,
    });
  }

  if (inspected.voice?.audioUrl) {
    references.push({
      ...base,
      kind: 'audio',
      sourceNodeId: inspected.voice.nodeId,
      title: `${groupTitleValue} · 音色`,
      label: '',
      token: '',
      audioUrl: inspected.voice.audioUrl,
      ...(inspected.voice.characterVoiceId ? {
        sourceItemId: inspected.voice.characterVoiceId,
      } : {}),
    });
  }

  if (inspected.voiceAssociation?.sourceAudioNodeId) {
    const chainSource = nodes.find((node) => node.id === inspected.voiceAssociation!.sourceAudioNodeId);
    const chainAudio = chainSource && typeof (chainSource.data as { audioUrl?: string }).audioUrl === 'string'
      ? (chainSource.data as { audioUrl: string }).audioUrl
      : undefined;
    if (chainAudio && !references.some((ref) => ref.kind === 'audio' && ref.audioUrl === chainAudio)) {
      references.push({
        ...base,
        kind: 'audio',
        sourceNodeId: inspected.voiceAssociation.sourceAudioNodeId,
        sourceItemId: 'voice-chain',
        title: `${groupTitleValue} · 共享音色`,
        label: '',
        token: '',
        audioUrl: chainAudio,
      });
    }
  }

  return references;
}

function extractDirectLeafReference(
  node: CanvasNode,
  viaGroupNodeId: string,
  groupTitleValue: string,
): GraphReferenceItem | null {
  const title = groupTitle(node);
  const base = {
    groupNodeId: viaGroupNodeId,
    groupTitle: groupTitleValue,
    groupToken: `@${groupTitleValue}`,
  };
  const d = node.data as Record<string, unknown>;
  const imageUrl = typeof d.imageUrl === 'string' && d.imageUrl.trim() ? d.imageUrl.trim() : '';
  const previewImageUrl = typeof d.previewImageUrl === 'string' && d.previewImageUrl.trim() ? d.previewImageUrl.trim() : null;
  if (imageUrl) {
    return {
      ...base,
      kind: 'image',
      sourceNodeId: node.id,
      title,
      label: '',
      token: '',
      imageUrl,
      previewImageUrl: previewImageUrl ?? imageUrl,
    };
  }
  const videoUrl = (typeof d.localVideoUrl === 'string' && d.localVideoUrl.trim())
    || (typeof d.videoUrl === 'string' && d.videoUrl.trim())
    || '';
  if (videoUrl) {
    return {
      ...base,
      kind: 'video',
      sourceNodeId: node.id,
      title,
      label: '',
      token: '',
      videoUrl,
      thumbnailUrl: typeof d.thumbnailUrl === 'string' ? d.thumbnailUrl : null,
    };
  }
  const audioUrl = (typeof d.localAudioUrl === 'string' && d.localAudioUrl.trim())
    || (typeof d.audioUrl === 'string' && d.audioUrl.trim())
    || '';
  if (audioUrl) {
    return {
      ...base,
      kind: 'audio',
      sourceNodeId: node.id,
      title,
      label: '',
      token: '',
      audioUrl,
    };
  }
  const content = typeof d.content === 'string' && d.content.trim() ? d.content.trim() : '';
  if (content) {
    return {
      ...base,
      kind: 'text',
      sourceNodeId: node.id,
      title,
      label: '',
      token: '',
      content,
    };
  }
  return null;
}

function unpackContainerRecursive(
  nodes: CanvasNode[],
  container: CanvasNode,
  viaGroupNodeId: string,
  groupTitleValue: string,
  visited: Set<string>,
): GraphReferenceItem[] {
  const containerId = container.id;
  if (visited.has(containerId)) return [];
  visited.add(containerId);

  if (isCharacterGroupContainer(container)) {
    return unpackInspectableContainer(nodes, containerId, viaGroupNodeId, groupTitleValue);
  }

  const results: GraphReferenceItem[] = [];
  const children = nodes.filter((n) => n.parentId === containerId);
  const nestedGroups = children.filter((child) => isGroupNode(child));

  if (nestedGroups.length === 0 && (isCharacterSetContainer(container) || isAssetOrganizerContainer(container))) {
    results.push(...unpackInspectableContainer(nodes, containerId, viaGroupNodeId, groupTitleValue));
  }

  for (const child of children) {
    if (isGroupNode(child)) {
      const childTitle = groupTitle(child);
      results.push(...unpackContainerRecursive(nodes, child, child.id, childTitle, visited));
    } else {
      const ref = extractDirectLeafReference(child, viaGroupNodeId, groupTitleValue);
      if (ref) results.push(ref);
    }
  }
  return results;
}

function shouldUnpackContainer(node: CanvasNode | undefined): node is CanvasNode {
  if (!node || node.type === CANVAS_NODE_TYPES.tagGroup) return false;
  return isGroupNode(node)
    || isCharacterGroupContainer(node)
    || isAssetOrganizerContainer(node)
    || isCharacterSetContainer(node);
}

/** Expand character-group, asset-organizer, character-set, and plain group containers into leaf refs. */
export function unpackCharacterGroupReferences(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  consumerNodeId: string,
  baseReferences: GraphReferenceItem[],
): GraphReferenceItem[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const unpackedContainers = new Set<string>();
  const expanded: GraphReferenceItem[] = [];

  const incoming = edges.filter((edge) => edge.target === consumerNodeId && !isInternalCanvasEdge(edge));
  for (const edge of incoming) {
    const source = byId.get(edge.source);
    if (!source || !shouldUnpackContainer(source) || unpackedContainers.has(source.id)) continue;
    expanded.push(...unpackContainerRecursive(nodes, source, source.id, groupTitle(source), unpackedContainers));
  }

  for (const reference of baseReferences) {
    const source = byId.get(reference.sourceNodeId);
    if (reference.groupNodeId && isGroupNode(source) && shouldUnpackContainer(source)) {
      if (!unpackedContainers.has(source.id)) {
        expanded.push(...unpackContainerRecursive(
          nodes,
          source,
          reference.groupNodeId,
          reference.groupTitle ?? groupTitle(source),
          unpackedContainers,
        ));
      }
      continue;
    }
    if (shouldUnpackContainer(source)) {
      if (!unpackedContainers.has(source!.id)) {
        expanded.push(...unpackContainerRecursive(nodes, source!, source!.id, groupTitle(source!), unpackedContainers));
      }
      continue;
    }
    expanded.push(reference);
  }

  const deduped: GraphReferenceItem[] = [];
  const seenKeys = new Set<string>();
  for (const item of expanded) {
    const key = `${item.kind}:${item.sourceNodeId}:${item.sourceItemId ?? ''}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(item);
  }

  const counts: Record<GraphReferenceItem['kind'], number> = { image: 0, video: 0, audio: 0, text: 0 };
  return deduped.map((reference) => {
    counts[reference.kind] += 1;
    const defaultLabel = `${reference.kind === 'image' ? '图' : reference.kind === 'video' ? '视' : reference.kind === 'audio' ? '音' : '文'}${counts[reference.kind]}`;
    const label = reference.label === '' && reference.groupNodeId && reference.title
      ? reference.title
      : defaultLabel;
    return { ...reference, label, token: `@${label}` };
  });
}

export function resolveComposerReferences(
  nodeId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): GraphReferenceItem[] {
  return unpackCharacterGroupReferences(nodes, edges, nodeId, collectInputReferences(nodeId, nodes, edges));
}