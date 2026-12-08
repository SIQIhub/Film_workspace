import { extractStyleNodeInfo, isStyleAnnotationNode } from './prompts/productionPrompts';
import {
  CANVAS_NODE_TYPES,
  isAiAudioNode,
  isAiTextNode,
  isAiVideoNode,
  isAudioNode,
  isExportImageNode,
  isGroupNode,
  isImageEditNode,
  isJsonCardNode,
  isPanoramaNode,
  isStoryboardGenNode,
  isStoryboardSplitNode,
  isTagGroupNode,
  isTagNode,
  isTextAnnotationNode,
  isUploadNode,
  isVideoNode,
  type CanvasEdge,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';
import { inspectCharacterGroup, resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { batchData } from '@/features/canvas/siqi/batch/hostGraph';
import { stripLegacyCanvasSkillMentions } from '@/features/canvas/siqi/canvas-resource-references';
import { selectCanvasContentNodes } from './canvasContentSelector';
import { getPluginNodeOutput } from '../plugins/shared/graph';
import { resolveImageNodeResult } from './imageNodeResult';
import { characterGraphReferences, isCharacterCard } from '@/features/characters/application/characterGraphReferences';

export type GraphReferenceKind = 'image' | 'video' | 'audio' | 'text';

export interface GraphReferenceItem {
  characterId?: string;
  characterRevision?: number;
  characterOutfitId?: string;
  characterProviderVoice?: { providerId: string; voiceId: string };
  kind: GraphReferenceKind;
  /** The real upstream asset/content node. Tags never replace this identity. */
  sourceNodeId: string;
  /** Stable identity for one media item when a canvas node contains several. */
  sourceItemId?: string;
  /** The outer tag used by the consumer, when the reference traversed a tag. */
  viaTagNodeId?: string;
  label: string;
  token: string;
  content?: string;
  imageUrl?: string;
  imageAspectRatio?: string;
  previewImageUrl?: string | null;
  videoUrl?: string;
  thumbnailUrl?: string | null;
  audioUrl?: string;
  title: string;
  sourceTitle?: string;
  groupNodeId?: string;
  groupToken?: string;
  groupTitle?: string;
}

export interface GraphReferenceGroup {
  groupNodeId: string;
  token: string;
  title: string;
  memberCount: number;
}

export function collapseTagGroupReferenceOptions<T extends GraphReferenceItem>(
  references: T[],
): T[] {
  // A tag group is only a visual, space-saving wrapper. Consumers must see
  // and select the same member references they would see if every member was
  // connected directly; the group itself is never a prompt/reference item.
  return references.slice();
}

export type TagGraphStatus =
  | 'ready'
  | 'disabled'
  | 'group-disabled'
  | 'missing-source'
  | 'conflicting-source'
  | 'cycle';

export interface TagGraphState {
  tagId: string;
  status: TagGraphStatus;
  sourceNodeId?: string;
  incomingEdgeIds: string[];
  disabledGroupIds: string[];
}

export interface GraphReferenceIndex {
  edges: CanvasEdge[];
  nodesById: Map<string, CanvasNode>;
  incomingEdgesByTarget: Map<string, CanvasEdge[]>;
  latestVideoResultByGenerator: Map<string, CanvasNode>;
  latestAudioResultByGenerator: Map<string, CanvasNode>;
  disabledGroupIdsByTagId: Map<string, string[]>;
}

const graphIndexCache = new WeakMap<
  CanvasNode[],
  WeakMap<CanvasEdge[], GraphReferenceIndex>
>();

function getNodeTitle(node: CanvasNode): string {
  return resolveNodeDisplayName(node.type, node.data) || node.id;
}

function getTextContentForNode(node: CanvasNode, nodesById: Map<string, CanvasNode>): string {
  if (isTextAnnotationNode(node)) {
    if (isStyleAnnotationNode(node)) return extractStyleNodeInfo(node).stylePrompt;
    if (node.data.annotationKind === 'link') {
      const parts = [
        typeof node.data.linkTitle === 'string' ? node.data.linkTitle.trim() : '',
        typeof node.data.linkDescription === 'string' ? node.data.linkDescription.trim() : '',
        typeof node.data.content === 'string' ? node.data.content.trim() : '',
      ].filter(Boolean);
      return [...new Set(parts)].join('\n');
    }
    return typeof node.data.content === 'string' ? node.data.content.trim() : '';
  }

  if (node.type === CANVAS_NODE_TYPES.batchTable) {
    const table = batchData(node)?.batchTable;
    if (!table || !table.rows.length) return '';
    const style = typeof node.data.visualStyle === 'string' ? node.data.visualStyle.trim() : '';
    const music = typeof node.data.musicStyle === 'string' ? node.data.musicStyle.trim() : '';
    const header = [style ? `画面风格：${style}` : '', music ? `音乐风格：${music}` : ''].filter(Boolean).join(' · ');
    const lines = table.rows.map((row, idx) => {
      const c = row.cells ?? {};
      const dur = c['storyboard-durationSeconds'] || '6';
      const plot = c['storyboard-plotDescription'] || row.prompt || '';
      const motion = c['storyboard-motion'] || '';
      const dialogue = c['storyboard-dialogue'] || '';
      return `分镜 ${String(idx + 1).padStart(2, '0')} (${dur}s)：${[plot, motion ? `运镜：${motion}` : '', dialogue ? `台词：${dialogue}` : ''].filter(Boolean).join(' ｜ ')}`;
    });
    return [header, ...lines].filter(Boolean).join('\n');
  }

  if (isJsonCardNode(node)) {
    if (node.data.parsedJson !== null && node.data.parsedJson !== undefined) {
      try {
        return JSON.stringify(node.data.parsedJson, null, 2);
      } catch {
        return String(node.data.parsedJson);
      }
    }
    return typeof node.data.rawContent === 'string' ? node.data.rawContent.trim() : '';
  }

  if (isAiTextNode(node)) {
    const resultNodeId = typeof node.data.resultNodeId === 'string' ? node.data.resultNodeId : '';
    const resultNode = resultNodeId ? nodesById.get(resultNodeId) : null;
    if (resultNode && isTextAnnotationNode(resultNode)) {
      return typeof resultNode.data.content === 'string' ? resultNode.data.content.trim() : '';
    }
    const fallbackResult = Array.from(nodesById.values()).find((candidate) => (
      isTextAnnotationNode(candidate) && candidate.data.sourceAiNodeId === node.id
    ));
    return fallbackResult && isTextAnnotationNode(fallbackResult)
      ? (typeof fallbackResult.data.content === 'string' ? fallbackResult.data.content.trim() : '')
      : '';
  }

  return '';
}

function extractReferencesFromNode(
  node: CanvasNode | undefined,
  index: GraphReferenceIndex,
): Array<Omit<GraphReferenceItem, 'label' | 'token'>> {
  if (isAiVideoNode(node)) {
    node = index.latestVideoResultByGenerator.get(node.id)
      ?? ((node.data.localVideoUrl || node.data.videoUrl) ? node : undefined);
  } else if (isAiAudioNode(node)) {
    node = index.latestAudioResultByGenerator.get(node.id)
      ?? ((node.data.localAudioUrl || node.data.audioUrl) ? node : undefined);
  }
  if (!node) {
    return [];
  }
  if (isCharacterCard(node)) return node.data.enabled === false ? [] : characterGraphReferences(node);

  if (node.type === CANVAS_NODE_TYPES.mediaConversion) {
    const result = getPluginNodeOutput(node, Array.from(index.nodesById.values()), index.edges);
    return result ? [{ kind: 'image', sourceNodeId: node.id, imageUrl: result.source,
      imageAspectRatio: result.width && result.height ? `${result.width}:${result.height}` : 'auto', title: getNodeTitle(node) }] : [];
  }

  const title = getNodeTitle(node);
  if (
    isUploadNode(node)
    || isImageEditNode(node)
    || isExportImageNode(node)
    || isStoryboardGenNode(node)
    || isPanoramaNode(node)
  ) {
    const owner = isImageEditNode(node) ? resolveImageNodeResult(node.id, Array.from(index.nodesById.values()), index.edges) : node;
    const imageUrl = owner?.data.imageUrl || '';
    const isPendingAssetImage = !imageUrl && isImageEditNode(node) && Boolean(
      node.data.assetType
      || (node.data as { containerSlot?: unknown }).containerSlot === 'image',
    );
    if (!imageUrl && !isPendingAssetImage) {
      return [];
    }
    return [{
      kind: 'image',
      sourceNodeId: node.id,
      imageUrl,
      imageAspectRatio: owner?.data.aspectRatio ?? (isImageEditNode(node) ? node.data.aspectRatio : undefined),
      previewImageUrl: owner?.data.previewImageUrl ?? null,
      title,
    }];
  }

  if (isStoryboardSplitNode(node)) {
    return node.data.frames.flatMap((frame, index) => {
      const imageUrl = frame.imageUrl || frame.previewImageUrl || '';
      if (!imageUrl) return [];
      const frameTitle = frame.note?.trim() || `第 ${index + 1} 帧`;
      return [{
        kind: 'image' as const,
        sourceNodeId: node.id,
        sourceItemId: frame.id || String(index),
        imageUrl,
        imageAspectRatio: frame.aspectRatio,
        previewImageUrl: frame.previewImageUrl ?? null,
        title: `${title} · ${frameTitle}`,
      }];
    });
  }

  if (isVideoNode(node) || isAiVideoNode(node)) {
    const rawV = node.data.localVideoUrl || node.data.videoUrl;
    const videoUrl = typeof rawV === 'string' ? rawV : '';
    if (!videoUrl) {
      return [];
    }
    return [{
      kind: 'video',
      sourceNodeId: node.id,
      videoUrl,
      thumbnailUrl: typeof node.data.thumbnailUrl === 'string' ? node.data.thumbnailUrl : null,
      title,
    }];
  }

  if (isAudioNode(node) || isAiAudioNode(node)) {
    const rawA = node.data.localAudioUrl || node.data.audioUrl;
    const audioUrl = typeof rawA === 'string' ? rawA : '';
    if (!audioUrl) {
      return [];
    }
    return [{
      kind: 'audio',
      sourceNodeId: node.id,
      audioUrl,
      title,
    }];
  }

  if (
    node.type === CANVAS_NODE_TYPES.textAnnotation
    || node.type === CANVAS_NODE_TYPES.jsonCard
    || node.type === CANVAS_NODE_TYPES.aiText
    || node.type === CANVAS_NODE_TYPES.batchTable
  ) {
    const content = getTextContentForNode(node, index.nodesById);
    if (!content) {
      return [];
    }
    return [{
      kind: 'text',
      sourceNodeId: node.id,
      content,
      title,
    }];
  }

  return [];
}

function labelPrefixForKind(kind: GraphReferenceKind): string {
  switch (kind) {
    case 'video':
      return '视频';
    case 'audio':
      return '音频';
    case 'text':
      return '文本';
    case 'image':
    default:
      return '图';
  }
}

function normalizedTagLabel(node: CanvasNode): string {
  const label = getNodeTitle(node).replace(/[\r\n\t]+/g, ' ').trim();
  return (label || node.id).slice(0, 120);
}

export function createGraphReferenceIndex(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): GraphReferenceIndex {
  const nodesById = new Map(nodes.map((node) => [node.id, node] as const));
  const incomingEdgesByTarget = new Map<string, CanvasEdge[]>();
  const latestVideoResultByGenerator = new Map<string, CanvasNode>();
  const latestAudioResultByGenerator = new Map<string, CanvasNode>();
  edges.forEach((edge) => {
    const incoming = incomingEdgesByTarget.get(edge.target);
    if (incoming) incoming.push(edge);
    else incomingEdgesByTarget.set(edge.target, [edge]);

    const result = nodesById.get(edge.target);
    if (isVideoNode(result) && isAiVideoNode(nodesById.get(edge.source))) {
      const { isGenerating, generationJobState, generationError, localVideoUrl, videoUrl } = result.data;
      if (!isGenerating && !generationError && (!generationJobState || generationJobState === 'succeeded')) {
        if ((localVideoUrl || videoUrl)?.trim()) latestVideoResultByGenerator.set(edge.source, result);
      }
    } else if (isAudioNode(result) && isAiAudioNode(nodesById.get(edge.source))) {
      const { isGenerating, generationError, localAudioUrl, audioUrl } = result.data;
      if (!isGenerating && !generationError && (localAudioUrl || audioUrl)?.trim()) {
        latestAudioResultByGenerator.set(edge.source, result);
      }
    }
  });

  const disabledGroupIdsByTagId = new Map<string, string[]>();
  nodes.forEach((node) => {
    if (!isTagGroupNode(node) || node.data.enabled !== false) return;
    [...(node.data.legacyMemberTagIds ?? []), ...(node.data.memberTagIds ?? [])].forEach((tagId) => {
      const groupIds = disabledGroupIdsByTagId.get(tagId);
      if (groupIds) groupIds.push(node.id);
      else disabledGroupIdsByTagId.set(tagId, [node.id]);
    });
  });

  return { nodesById, incomingEdgesByTarget, latestVideoResultByGenerator, latestAudioResultByGenerator, disabledGroupIdsByTagId, edges };
}

function getCachedGraphReferenceIndex(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): GraphReferenceIndex {
  nodes = selectCanvasContentNodes(nodes);
  let byEdges = graphIndexCache.get(nodes);
  if (!byEdges) {
    byEdges = new WeakMap<CanvasEdge[], GraphReferenceIndex>();
    graphIndexCache.set(nodes, byEdges);
  }
  const cached = byEdges.get(edges);
  if (cached) return cached;
  const created = createGraphReferenceIndex(nodes, edges);
  byEdges.set(edges, created);
  return created;
}

export function inspectTagGraphState(
  tagId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): TagGraphState {
  const index = getCachedGraphReferenceIndex(nodes, edges);
  const visited = new Set<string>();
  let currentTagId = tagId;

  while (true) {
    const node = index.nodesById.get(currentTagId);
    const incomingEdges = index.incomingEdgesByTarget.get(currentTagId) ?? [];
    const disabledGroupIds = index.disabledGroupIdsByTagId.get(currentTagId) ?? [];
    const base = {
      tagId,
      incomingEdgeIds: incomingEdges.map((edge) => edge.id),
      disabledGroupIds,
    };

    if (!node || !isTagNode(node)) return { ...base, status: 'missing-source' };
    if (node.data.enabled === false) return { ...base, status: 'disabled' };
    if (disabledGroupIds.length > 0) return { ...base, status: 'group-disabled' };
    if (incomingEdges.length === 0) return { ...base, status: 'missing-source' };
    if (incomingEdges.length > 1) return { ...base, status: 'conflicting-source' };
    if (visited.has(currentTagId)) return { ...base, status: 'cycle' };
    visited.add(currentTagId);

    const sourceNodeId = incomingEdges[0].source;
    const sourceNode = index.nodesById.get(sourceNodeId);
    if (!sourceNode) return { ...base, status: 'missing-source' };
    if (!isTagNode(sourceNode)) {
      return { ...base, status: 'ready', sourceNodeId };
    }
    currentTagId = sourceNode.id;
  }
}

function resolveReferenceFromNode(
  node: CanvasNode | undefined,
  index: GraphReferenceIndex,
  visitedTagIds: Set<string>,
  outerTag?: CanvasNode,
): Array<Omit<GraphReferenceItem, 'label' | 'token'>> {
  if (!node) return [];
  if (!isTagNode(node)) {
    const extracted = extractReferencesFromNode(node, index);
    if (!outerTag) return extracted;
    return extracted.map((reference) => ({
      ...reference,
      viaTagNodeId: outerTag.id,
      sourceTitle: reference.title,
      title: normalizedTagLabel(outerTag),
    }));
  }

  if (
    node.data.enabled === false
    || (index.disabledGroupIdsByTagId.get(node.id)?.length ?? 0) > 0
    || visitedTagIds.has(node.id)
  ) {
    return [];
  }

  const incomingEdges = index.incomingEdgesByTarget.get(node.id) ?? [];
  if (incomingEdges.length !== 1) return [];
  const nextVisited = new Set(visitedTagIds);
  nextVisited.add(node.id);
  return resolveReferenceFromNode(
    index.nodesById.get(incomingEdges[0].source),
    index,
    nextVisited,
    outerTag ?? node,
  );
}

export function collectInputReferences(
  nodeId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): GraphReferenceItem[] {
  const index = getCachedGraphReferenceIndex(nodes, edges);
  const counts: Record<GraphReferenceKind, number> = {
    image: 0,
    video: 0,
    audio: 0,
    text: 0,
  };
  const tagLabelCounts = new Map<string, number>();
  const groupTokenCounts = new Map<string, number>();
  const seen = new Set<string>();
  const references: GraphReferenceItem[] = [];

  const appendReference = (extracted: Omit<GraphReferenceItem, 'label' | 'token'> | null) => {
    if (!extracted) return;

    const sourceIdentity = extracted.sourceItemId
      ? `${extracted.sourceNodeId}:${extracted.sourceItemId}`
      : extracted.sourceNodeId;
    const dedupeKey = extracted.viaTagNodeId
      ? `tag:${extracted.viaTagNodeId}:${extracted.kind}:${sourceIdentity}`
      : `${extracted.kind}:${sourceIdentity}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    let label: string;
    if (extracted.viaTagNodeId) {
      const baseLabel = extracted.title;
      const occurrence = (tagLabelCounts.get(baseLabel) ?? 0) + 1;
      tagLabelCounts.set(baseLabel, occurrence);
      label = occurrence === 1 ? baseLabel : `${baseLabel} ${occurrence}`;
    } else {
      counts[extracted.kind] += 1;
      label = `${labelPrefixForKind(extracted.kind)}${counts[extracted.kind]}`;
    }

    references.push({
      ...extracted,
      label,
      token: `@${label}`,
    });
  };

  (index.incomingEdgesByTarget.get(nodeId) ?? []).forEach((edge) => {
    // Replacing one member must leave the other references supplied by this edge connected.
    const omitted = edge.data?.omittedInputReferences;
    const appendInput = (item: Omit<GraphReferenceItem, 'label' | 'token'>) => {
      if (!Array.isArray(omitted) || !omitted.includes(graphReferenceKey(item))) appendReference(item);
    };
    const source = index.nodesById.get(edge.source);
    if (source && isTagGroupNode(source)) {
      if (source.data.enabled === false) return;
      const groupTitle = normalizedTagLabel(source);
      const groupOccurrence = (groupTokenCounts.get(groupTitle) ?? 0) + 1;
      groupTokenCounts.set(groupTitle, groupOccurrence);
      const groupToken = `@${groupOccurrence === 1 ? groupTitle : `${groupTitle} ${groupOccurrence}`}`;
      source.data.memberNodeIds.forEach((memberId) => {
        extractReferencesFromNode(index.nodesById.get(memberId), index)
          .forEach((extracted) => appendInput({
            ...extracted,
            sourceTitle: extracted.title,
            groupNodeId: source.id,
            groupToken,
            groupTitle,
          }));
      });
      return;
    }
    if (source && isGroupNode(source)) {
      if (source.data.enabled === false) return;
      const allNodesList = Array.from(index.nodesById.values());
      const groupTitle = normalizedTagLabel(source);
      const groupOccurrence = (groupTokenCounts.get(groupTitle) ?? 0) + 1;
      groupTokenCounts.set(groupTitle, groupOccurrence);
      const groupToken = `@${groupOccurrence === 1 ? groupTitle : `${groupTitle} ${groupOccurrence}`}`;

      const unpackContainer = (container: CanvasNode, outerId: string, outerToken: string, outerTitle: string, visited = new Set<string>()) => {
        if (visited.has(container.id)) return;
        visited.add(container.id);
        const kind = resolveContainerKind(container);
        if (kind === 'character-group' || kind === 'character-set') {
          const inspected = inspectCharacterGroup(allNodesList, container.id);
          const roleName = normalizedTagLabel(container);
          const descText = inspected.description?.text ?? inspected.description?.content;
          if (descText) {
            appendInput({
              kind: 'text',
              sourceNodeId: inspected.description!.nodeId,
              content: descText,
              title: `${roleName} · 描述`,
              sourceTitle: `${roleName} · 描述`,
              groupNodeId: outerId,
              groupToken: outerToken,
              groupTitle: outerTitle,
            });
          }
          if (inspected.image?.nodeId) {
            const imgNode = index.nodesById.get(inspected.image.nodeId);
            const imgRefs = extractReferencesFromNode(imgNode, index);
            for (const r of imgRefs) {
              appendInput({
                ...r,
                title: `${roleName} · 形象`,
                sourceTitle: r.title,
                groupNodeId: outerId,
                groupToken: outerToken,
                groupTitle: outerTitle,
              });
            }
          }
          if (inspected.voice?.nodeId) {
            const vNode = index.nodesById.get(inspected.voice.nodeId);
            const vRefs = extractReferencesFromNode(vNode, index);
            for (const r of vRefs) {
              appendInput({
                ...r,
                title: `${roleName} · 音色`,
                sourceTitle: r.title,
                groupNodeId: outerId,
                groupToken: outerToken,
                groupTitle: outerTitle,
              });
            }
          }
          if (
            inspected.voiceAssociation?.sourceAudioNodeId
            && inspected.voiceAssociation.sourceAudioNodeId !== inspected.voice?.nodeId
          ) {
            const chainNode = index.nodesById.get(inspected.voiceAssociation.sourceAudioNodeId);
            const chainRefs = extractReferencesFromNode(chainNode, index);
            for (const r of chainRefs) {
              appendInput({
                ...r,
                sourceItemId: 'voice-chain',
                title: `${roleName} · 共享音色`,
                sourceTitle: r.title,
                groupNodeId: outerId,
                groupToken: outerToken,
                groupTitle: outerTitle,
              });
            }
          }
          return;
        }
        const children = allNodesList.filter((n) => n.parentId === container.id);
        for (const child of children) {
          if (isGroupNode(child)) {
            unpackContainer(child, outerId, outerToken, outerTitle, visited);
          } else {
            for (const r of extractReferencesFromNode(child, index)) {
              appendInput({
                ...r,
                sourceTitle: r.title,
                groupNodeId: outerId,
                groupToken: outerToken,
                groupTitle: outerTitle,
              });
            }
          }
        }
      };

      unpackContainer(source, source.id, groupToken, groupTitle);
      return;
    }
    resolveReferenceFromNode(source, index, new Set<string>()).forEach(appendInput);
  });

  const consumer = index.nodesById.get(nodeId);
  const order = consumer && isImageEditNode(consumer) ? consumer.data.imageReferenceOrder
    : consumer && isAiVideoNode(consumer) ? consumer.data.videoReferenceOrder : undefined;
  if (Array.isArray(order) && order.length) {
    const rank = new Map(order.map((key, at) => [key, at]));
    const position = (item: GraphReferenceItem) => rank.get(graphReferenceKey(item)) ?? Infinity;
    references.sort((left, right) => position(left) - position(right));
    const ordinal = { image: 0, video: 0, audio: 0, text: 0 };
    for (const item of references) {
      if (item.viaTagNodeId) continue;
      item.label = labelPrefixForKind(item.kind) + ++ordinal[item.kind];
      item.token = '@' + item.label;
    }
  }
  return references;
}

export function graphReferenceKey(reference: Pick<GraphReferenceItem, 'kind' | 'sourceNodeId' | 'sourceItemId' | 'viaTagNodeId'>): string {
  return JSON.stringify([reference.kind, reference.sourceNodeId, reference.sourceItemId ?? null, reference.viaTagNodeId ?? null]);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Expands connected tag-group tokens in one regex pass. A single pass matters
 * when one group name is a prefix of another (for example `@Hero` and
 * `@Hero 2`): replacements must never be re-expanded by a later group.
 */
export function expandTagGroupTokensInPrompt(
  prompt: string,
  references: GraphReferenceItem[],
): string {
  const membersByToken = new Map<string, string[]>();
  references.forEach((reference) => {
    if (!reference.groupToken) return;
    const members = membersByToken.get(reference.groupToken) ?? [];
    members.push(reference.token);
    membersByToken.set(reference.groupToken, members);
  });
  const tokens = Array.from(membersByToken.keys()).sort((left, right) => right.length - left.length);
  if (tokens.length === 0) return prompt;
  const matcher = new RegExp(`(${tokens.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return prompt.replace(matcher, (token) => {
    const members = membersByToken.get(token) ?? [];
    return members.length > 0 ? members.join('、') : token;
  });
}

/**
 * Applies the same submit-time token cleanup for direct references and the
 * legacy compact `@group` authoring token. Group expansion happens first so
 * no group name or marker can survive into a provider prompt.
 */
export function normalizeReferenceTokensForSubmission(
  prompt: string,
  references: GraphReferenceItem[],
): string {
  return expandTagGroupTokensInPrompt(stripLegacyCanvasSkillMentions(prompt), references)
    .replace(/@(?=(?:图|视频|音频|文本)\d+)/g, '')
    .trim();
}

export function collectInputReferenceGroups(
  nodeId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): GraphReferenceGroup[] {
  const groups = new Map<string, GraphReferenceGroup>();
  collectInputReferences(nodeId, nodes, edges).forEach((reference) => {
    if (!reference.groupNodeId || !reference.groupToken || !reference.groupTitle) return;
    const existing = groups.get(reference.groupNodeId);
    if (existing) {
      existing.memberCount += 1;
      return;
    }
    groups.set(reference.groupNodeId, {
      groupNodeId: reference.groupNodeId,
      token: reference.groupToken,
      title: reference.groupTitle,
      memberCount: 1,
    });
  });
  return Array.from(groups.values());
}

export function collectInputImageUrls(
  nodeId: string,
  nodes: CanvasNode[],
  edges: CanvasEdge[],
): string[] {
  return collectInputReferences(nodeId, nodes, edges)
    .filter((reference) => reference.kind === 'image' && reference.imageUrl)
    .map((reference) => reference.imageUrl as string);
}

export function buildReferenceContextPrompt(references: GraphReferenceItem[]): string {
  const contextual = references.filter((reference) => reference.kind !== 'image');
  if (contextual.length === 0) return '';

  const lines = contextual.map((reference) => {
    if (reference.kind === 'video') {
      return `- ${reference.token}：视频参考「${reference.title}」。请将它作为动作、节奏、镜头或场景连续性参考；支持视频引用的模型会收到对应视频 URL。`;
    }
    if (reference.kind === 'audio') {
      return `- ${reference.token}：音频参考「${reference.title}」。请将它作为对白、旁白、音乐、音色或节奏参考；支持音频引用的模型会收到对应音频 URL。`;
    }
    const content = (reference.content ?? '').trim();
    const excerpt = content.length > 1200 ? `${content.slice(0, 1200)}...` : content;
    return `- ${reference.token}：文本参考「${reference.title}」\n${excerpt}`;
  });

  return `## 连接参考说明\n${lines.join('\n')}`;
}
