import {
  CANVAS_NODE_TYPES,
  type CanvasNode,
  type CanvasNodeData,
} from '../domain/canvasNodes';
import type {
  CanvasCommandErrorCode,
  CanvasCommandImpact,
  CanvasCommandOutput,
} from '../domain/canvasCommands';
import type { NodeFactory } from './ports';
import type {
  CanvasGraphCommandPreparation,
  CanvasGraphDraft,
} from './canvasTransactionCoordinator';

export type ContainerKind =
  | 'character-group'
  | 'character-set'
  | 'asset-organizer'
  | 'storyboard-group'
  | 'edit-storyboard-group'
  | 'film-preview'
  | 'group';

const DEFAULT_CONTAINER_SIZE = { width: 320, height: 200 };

function uniqueNonEmpty(values: string[]): string[] {
  const seen = new Set<string>();
  return values.map((value) => value.trim()).filter((value) => {
    if (!value || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function impact(
  summary: string,
  options: Partial<Omit<CanvasCommandImpact, 'effect' | 'summary' | 'requiresExternalSideEffect'>> = {},
): CanvasCommandImpact {
  return {
    effect: 'graph',
    summary,
    affectedNodeIds: options.affectedNodeIds ?? [],
    affectedEdgeIds: options.affectedEdgeIds ?? [],
    creates: options.creates ?? { nodes: 0, edges: 0, groups: 0 },
    deletes: options.deletes ?? { nodes: 0, edges: 0, groups: 0 },
    requiresExternalSideEffect: false,
  };
}

function success(
  draft: CanvasGraphDraft,
  commandImpact: CanvasCommandImpact,
  output: CanvasCommandOutput,
  changed = true,
): CanvasGraphCommandPreparation {
  return { ok: true, draft, impact: commandImpact, output, changed };
}

function reject(message: string, code: CanvasCommandErrorCode): CanvasGraphCommandPreparation {
  return { ok: false, error: { code, message } };
}

function getNodeSize(node: CanvasNode): { width: number; height: number } {
  const style = node.style as { width?: unknown; height?: unknown } | undefined;
  return {
    width: node.measured?.width ?? node.width ?? (typeof style?.width === 'number' ? style.width : 220),
    height: node.measured?.height ?? node.height ?? (typeof style?.height === 'number' ? style.height : 140),
  };
}

function resolveAbsolutePosition(
  node: CanvasNode,
  nodesById: Map<string, CanvasNode>,
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const visited = new Set<string>();
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodesById.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

function isContainerGroup(node: CanvasNode | undefined, kind?: ContainerKind): boolean {
  if (!node || node.type !== CANVAS_NODE_TYPES.group) return false;
  const data = node.data as { containerKind?: unknown };
  if (!kind) return typeof data.containerKind === 'string';
  return data.containerKind === kind;
}

function defaultDisplayName(kind: ContainerKind, draft: CanvasGraphDraft): string {
  const labels: Record<ContainerKind, string> = {
    'character-group': '角色组',
    'character-set': '角色集',
    'asset-organizer': '资产整理',
    'storyboard-group': '分镜组',
    'edit-storyboard-group': '剪辑分镜组',
    'film-preview': '成片预览',
    group: '组',
  };
  const count = draft.nodes.filter((node) => (
    node.type === CANVAS_NODE_TYPES.group
    && (node.data as { containerKind?: unknown }).containerKind === kind
  )).length + 1;
  return `${labels[kind]} ${count}`;
}

function buildGroupBounds(members: CanvasNode[], nodesById: Map<string, CanvasNode>) {
  if (members.length === 0) {
    return { groupX: 40, groupY: 40, width: DEFAULT_CONTAINER_SIZE.width, height: DEFAULT_CONTAINER_SIZE.height };
  }
  const bounds = members.reduce((current, node) => {
    const position = resolveAbsolutePosition(node, nodesById);
    const size = getNodeSize(node);
    return {
      minX: Math.min(current.minX, position.x),
      minY: Math.min(current.minY, position.y),
      maxX: Math.max(current.maxX, position.x + size.width),
      maxY: Math.max(current.maxY, position.y + size.height),
    };
  }, {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  });
  return {
    groupX: bounds.minX - 20,
    groupY: bounds.minY - 34,
    width: Math.max(220, bounds.maxX - bounds.minX + 40),
    height: Math.max(140, bounds.maxY - bounds.minY + 54),
  };
}

export interface CreateContainerInput {
  memberNodeIds?: string[];
  groupId?: string;
  displayName?: string;
  containerKind: ContainerKind;
  minMembers?: number;
}

export function applyCreateContainerGroup(
  draft: CanvasGraphDraft,
  nodeFactory: NodeFactory,
  input: CreateContainerInput,
): CanvasGraphCommandPreparation {
  const requestedIds = uniqueNonEmpty(input.memberNodeIds ?? []);
  const minMembers = input.minMembers ?? 0;
  const nodesById = new Map(draft.nodes.map((node) => [node.id, node] as const));
  const missingId = requestedIds.find((nodeId) => !nodesById.has(nodeId));
  if (missingId) {
    return reject(`Node ${missingId} does not exist.`, 'not_found');
  }
  if (requestedIds.length < minMembers) {
    return reject(`Container requires at least ${minMembers} member node(s).`, 'invalid_command');
  }
  if (input.groupId && nodesById.has(input.groupId)) {
    return reject(`Node ${input.groupId} already exists.`, 'conflict');
  }
  const members = requestedIds.map((nodeId) => nodesById.get(nodeId) as CanvasNode);
  const { groupX, groupY, width, height } = buildGroupBounds(members, nodesById);
  const label = input.displayName?.trim() || defaultDisplayName(input.containerKind, draft);
  const group = nodeFactory.createNode(CANVAS_NODE_TYPES.group, { x: groupX, y: groupY }, {
    displayName: label,
    label,
    containerKind: input.containerKind,
  } as Partial<CanvasNodeData>);
  if (input.groupId) group.id = input.groupId;
  if (nodesById.has(group.id)) return reject(`Node ${group.id} already exists.`, 'conflict');
  group.style = { width, height };
  group.selected = true;
  const memberSet = new Set(requestedIds);
  const nodes: CanvasNode[] = [];
  let inserted = false;
  draft.nodes.forEach((node) => {
    if (!inserted && memberSet.has(node.id)) {
      nodes.push(group);
      inserted = true;
    }
    if (!memberSet.has(node.id)) {
      nodes.push(Boolean(node.selected) ? { ...node, selected: false } : node);
      return;
    }
    const absolute = resolveAbsolutePosition(node, nodesById);
    nodes.push({
      ...node,
      parentId: group.id,
      extent: 'parent' as const,
      position: { x: absolute.x - groupX, y: absolute.y - groupY },
      selected: false,
    });
  });
  if (!inserted) nodes.push(group);
  const affectedNodeIds = [...new Set([group.id, ...requestedIds])];
  return success(
    { ...draft, nodes, selectedNodeId: group.id },
    impact(`Create ${input.containerKind} container.`, {
      affectedNodeIds,
      creates: { nodes: 1, edges: 0, groups: 1 },
    }),
    { references: { nodeId: group.id, nodeIds: affectedNodeIds } },
  );
}

export function applyDissolveContainers(
  draft: CanvasGraphDraft,
  groupIds: string[],
  kind: ContainerKind,
): CanvasGraphCommandPreparation {
  const ids = uniqueNonEmpty(groupIds);
  let nextDraft = draft;
  const affectedNodeIds = new Set<string>();
  const affectedEdgeIds = new Set<string>();
  for (const groupId of ids) {
    const group = nextDraft.nodes.find((node) => node.id === groupId);
    if (!isContainerGroup(group, kind)) {
      return reject(`Container ${groupId} does not exist.`, 'not_found');
    }
    const children = nextDraft.nodes.filter((node) => node.parentId === groupId);
    children.forEach((node) => affectedNodeIds.add(node.id));
    affectedNodeIds.add(groupId);
    const removedEdges = nextDraft.edges.filter((edge) => edge.source === groupId || edge.target === groupId);
    removedEdges.forEach((edge) => affectedEdgeIds.add(edge.id));
    nextDraft = {
      nodes: nextDraft.nodes
        .filter((node) => node.id !== groupId)
        .map((node) => node.parentId === groupId
          ? {
              ...node,
              parentId: group?.parentId,
              extent: group?.parentId ? group.extent : undefined,
              position: {
                x: (group?.position.x ?? 0) + node.position.x,
                y: (group?.position.y ?? 0) + node.position.y,
              },
            }
          : node),
      edges: nextDraft.edges.filter((edge) => edge.source !== groupId && edge.target !== groupId),
      selectedNodeId: nextDraft.selectedNodeId === groupId ? null : nextDraft.selectedNodeId,
    };
  }
  return success(
    nextDraft,
    impact(`Dissolve ${ids.length} ${kind} container(s).`, {
      affectedNodeIds: Array.from(affectedNodeIds),
      affectedEdgeIds: Array.from(affectedEdgeIds),
      deletes: { nodes: ids.length, edges: affectedEdgeIds.size, groups: ids.length },
    }),
    { references: { nodeIds: Array.from(affectedNodeIds), edgeIds: Array.from(affectedEdgeIds) } },
    ids.length > 0,
  );
}

export function applyContainerAddMembers(
  draft: CanvasGraphDraft,
  groupId: string,
  memberNodeIds: string[],
  kind: ContainerKind,
): CanvasGraphCommandPreparation {
  const container = draft.nodes.find((node) => node.id === groupId);
  if (!isContainerGroup(container, kind)) {
    return reject(`Container ${groupId} does not exist.`, 'not_found');
  }
  const nodesById = new Map(draft.nodes.map((node) => [node.id, node] as const));
  const members = uniqueNonEmpty(memberNodeIds);
  const missing = members.find((nodeId) => !nodesById.has(nodeId));
  if (missing) return reject(`Node ${missing} does not exist.`, 'not_found');
  const containerPosition = resolveAbsolutePosition(container as CanvasNode, nodesById);
  const nodes = draft.nodes.map((node) => {
    if (!members.includes(node.id)) return node;
    const absolute = resolveAbsolutePosition(node, nodesById);
    return {
      ...node,
      parentId: groupId,
      extent: 'parent' as const,
      position: {
        x: absolute.x - containerPosition.x,
        y: absolute.y - containerPosition.y,
      },
      selected: false,
    };
  });
  return success(
    { ...draft, nodes, selectedNodeId: groupId },
    impact(`Add ${members.length} member(s) to ${kind}.`, { affectedNodeIds: [groupId, ...members] }),
    { references: { nodeId: groupId, nodeIds: [groupId, ...members] } },
  );
}

export function applyContainerRemoveMembers(
  draft: CanvasGraphDraft,
  groupId: string,
  memberNodeIds: string[],
  kind: ContainerKind,
): CanvasGraphCommandPreparation {
  const container = draft.nodes.find((node) => node.id === groupId);
  if (!isContainerGroup(container, kind)) {
    return reject(`Container ${groupId} does not exist.`, 'not_found');
  }
  const nodesById = new Map(draft.nodes.map((node) => [node.id, node] as const));
  const containerPosition = resolveAbsolutePosition(container as CanvasNode, nodesById);
  const grandParent = container?.parentId ? nodesById.get(container.parentId) : undefined;
  const grandParentOrigin = grandParent ? resolveAbsolutePosition(grandParent, nodesById) : { x: 0, y: 0 };
  const containerSize = getNodeSize(container as CanvasNode);
  const members = new Set(uniqueNonEmpty(memberNodeIds));
  const removedList = draft.nodes.filter((node) => members.has(node.id) && node.parentId === groupId);
  const remainingChildren = draft.nodes.filter((node) => node.parentId === groupId && !members.has(node.id));
  const removedIndexById = new Map(removedList.map((n, idx) => [n.id, idx]));

  const updatedNodes = draft.nodes.map((node) => {
    const removedIdx = removedIndexById.get(node.id);
    if (removedIdx === undefined) return node;
    return {
      ...node,
      parentId: container?.parentId,
      extent: container?.parentId ? container.extent : undefined,
      position: {
        x: containerPosition.x + containerSize.width + 48 - grandParentOrigin.x,
        y: containerPosition.y + removedIdx * 180 - grandParentOrigin.y,
      },
    };
  });

  if (remainingChildren.length === 0 && removedList.length > 0) {
    const deletedEdges = draft.edges.filter((edge) => edge.source === groupId || edge.target === groupId);
    const survivingEdges = draft.edges.filter((edge) => edge.source !== groupId && edge.target !== groupId);
    const survivingNodes = updatedNodes.filter((node) => node.id !== groupId);
    return success(
      {
        nodes: survivingNodes,
        edges: survivingEdges,
        selectedNodeId: draft.selectedNodeId === groupId ? (removedList[0]?.id ?? null) : draft.selectedNodeId,
      },
      impact(`Remove all members and dissolve empty ${kind} ${groupId}.`, {
        affectedNodeIds: [groupId, ...removedList.map((n) => n.id)],
        affectedEdgeIds: deletedEdges.map((e) => e.id),
        deletes: { nodes: 1, edges: deletedEdges.length, groups: 1 },
      }),
      {
        references: {
          nodeIds: removedList.map((n) => n.id),
          edgeIds: deletedEdges.map((e) => e.id),
        },
      },
    );
  }

  return success(
    { ...draft, nodes: updatedNodes, selectedNodeId: groupId },
    impact(`Remove ${removedList.length} member(s) from ${kind}.`, { affectedNodeIds: [groupId, ...removedList.map((n) => n.id)] }),
    { references: { nodeId: groupId, nodeIds: [groupId, ...removedList.map((n) => n.id)] } },
  );
}

export function applyStoryboardGroupReorder(
  draft: CanvasGraphDraft,
  groupId: string,
  memberNodeIds: string[],
): CanvasGraphCommandPreparation {
  const container = draft.nodes.find((node) => node.id === groupId);
  if (!isContainerGroup(container, 'storyboard-group')) {
    return reject(`Storyboard group ${groupId} does not exist.`, 'not_found');
  }
  const ordered = uniqueNonEmpty(memberNodeIds);
  const children = draft.nodes.filter((node) => node.parentId === groupId);
  const childIds = new Set(children.map((node) => node.id));
  if (ordered.some((nodeId) => !childIds.has(nodeId))) {
    return reject('memberNodeIds must only include direct children of the storyboard group.', 'invalid_command');
  }
  const data = { ...(container?.data as Record<string, unknown>), memberOrder: ordered } as unknown as CanvasNodeData;
  const nodes: CanvasNode[] = draft.nodes.map((node) => (
    node.id === groupId ? { ...node, data } : node
  ));
  return success(
    { ...draft, nodes, selectedNodeId: groupId },
    impact(`Reorder storyboard group ${groupId}.`, { affectedNodeIds: [groupId, ...ordered] }),
    { references: { nodeId: groupId, nodeIds: [groupId, ...ordered] } },
  );
}

export function readContainerChildGenerationIds(
  nodes: CanvasNode[],
  containerId: string,
): string[] {
  const container = nodes.find((node) => node.id === containerId);
  const kind = (container?.data as { containerKind?: unknown })?.containerKind;
  if (!container || container.type !== CANVAS_NODE_TYPES.group || typeof kind !== 'string') {
    return [];
  }
  const collected: CanvasNode[] = [];
  const visitChildren = (parentId: string, visited = new Set<string>()) => {
    if (visited.has(parentId)) return;
    visited.add(parentId);
    for (const child of nodes) {
      if (child.parentId !== parentId) continue;
      if (child.type === CANVAS_NODE_TYPES.group) {
        visitChildren(child.id, visited);
      } else {
        collected.push(child);
      }
    }
  };
  visitChildren(containerId);
  return collected
    .filter((node) => {
      if (node.data.enabled === false) return false;
      const prompt = typeof node.data.prompt === 'string' ? node.data.prompt.trim() : '';
      if (!prompt && node.type !== CANVAS_NODE_TYPES.upload) return false;
      const data = node.data as {
        sharedVoiceSubordinate?: unknown;
        subType?: unknown;
        sourceReferenceAudioId?: unknown;
        voiceAssociation?: { sourceAudioNodeId?: unknown };
      };
      if (data.sharedVoiceSubordinate === true) return false;
      const sharedSource = typeof data.voiceAssociation?.sourceAudioNodeId === 'string'
        ? data.voiceAssociation.sourceAudioNodeId
        : typeof data.sourceReferenceAudioId === 'string'
          ? data.sourceReferenceAudioId
          : '';
      if (sharedSource && sharedSource !== node.id) return false;
      if (data.subType === 'video_dubbing') return false;
      return true;
    })
    .map((node) => node.id);
}