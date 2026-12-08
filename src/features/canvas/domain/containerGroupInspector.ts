import {
  CANVAS_NODE_TYPES,
  isAudioNode,
  isExportImageNode,
  isGroupNode,
  isTextAnnotationNode,
  isUploadNode,
  type CanvasContainerKind,
  type CanvasContainerSlotRole,
  type CanvasNode,
  type GroupNodeData,
} from './canvasNodes';

export type ContainerKind = CanvasContainerKind;
export type CharacterGroupSlot = CanvasContainerSlotRole;

export interface ContainerIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message?: string;
}

export interface CharacterGroupVoiceAssociation {
  sourceAudioNodeId: string;
  linkedImageCount: number;
}

export interface CharacterGroupInspection {
  ok: boolean;
  kind: 'character-group';
  description?: { nodeId: string; text?: string; content?: string };
  image?: { nodeId: string; imageUrl?: string; previewImageUrl?: string | null };
  voice?: {
    nodeId: string;
    audioUrl?: string;
    localAudioUrl?: string;
    label?: string;
    characterVoiceId?: string;
  };
  voiceAssociation?: CharacterGroupVoiceAssociation;
  issues: ContainerIssue[];
}

export interface ContainerHealth {
  ok: boolean;
  kind: ContainerKind;
  memberCount: number;
  issues: ContainerIssue[];
  characterGroup?: CharacterGroupInspection;
}

type SlotTaggedData = {
  containerSlot?: CharacterGroupSlot;
  characterGroupSlot?: CharacterGroupSlot;
  voiceAssociationSourceId?: string;
  characterVoiceId?: string;
  sourceReferenceAudioId?: string;
  voiceAssociation?: { sourceAudioNodeId?: string };
};

export interface StoryboardGroupInspection extends ContainerHealth {
  linkedBatchTableIds: string[];
}

export function resolveContainerKind(
  nodeOrData: CanvasNode | GroupNodeData | Record<string, unknown> | null | undefined,
): ContainerKind {
  if (!nodeOrData) return 'group';
  const raw = 'data' in nodeOrData && nodeOrData.data && typeof nodeOrData.data === 'object'
    ? (nodeOrData.data as GroupNodeData).containerKind
    : (nodeOrData as GroupNodeData).containerKind;
  if (
    raw === 'character-group'
    || raw === 'character-set'
    || raw === 'asset-organizer'
    || raw === 'storyboard-group'
    || raw === 'edit-storyboard-group'
  ) {
    return raw;
  }
  return 'group';
}

function readContainerKind(node: CanvasNode): ContainerKind {
  return resolveContainerKind(node);
}

function groupChildren(nodes: CanvasNode[], groupId: string): CanvasNode[] {
  return nodes.filter((node) => node.parentId === groupId);
}

function memberSlot(node: CanvasNode): CharacterGroupSlot | undefined {
  const data = node.data as SlotTaggedData;
  const slot = data.containerSlot ?? data.characterGroupSlot;
  return slot === 'description' || slot === 'image' || slot === 'voice' ? slot : undefined;
}

function resolveSlotMembers(
  group: CanvasNode,
  nodes: CanvasNode[],
): Partial<Record<CharacterGroupSlot, CanvasNode>> {
  const data = group.data as GroupNodeData & {
    characterGroupSlots?: Partial<Record<CharacterGroupSlot, string>>;
  };
  const members = groupChildren(nodes, group.id);
  const slots: Partial<Record<CharacterGroupSlot, CanvasNode>> = {};
  const assign = (slot: CharacterGroupSlot, nodeId: string | null | undefined) => {
    if (!nodeId || slots[slot]) return;
    const node = members.find((member) => member.id === nodeId) ?? nodes.find((candidate) => candidate.id === nodeId);
    if (node) slots[slot] = node;
  };

  assign('description', data.containerSlots?.descriptionNodeId ?? data.characterGroupSlots?.description);
  assign('image', data.containerSlots?.imageNodeId ?? data.characterGroupSlots?.image);
  assign('voice', data.containerSlots?.voiceNodeId ?? data.characterGroupSlots?.voice);

  for (const member of members) {
    const slot = memberSlot(member);
    if (slot) slots[slot] = member;
  }

  if (!slots.description) {
    const text = members.find((member) => isTextAnnotationNode(member));
    if (text) slots.description = text;
  }
  if (!slots.image) {
    const image = members.find((member) => isUploadNode(member) || isExportImageNode(member) || member.type === CANVAS_NODE_TYPES.imageEdit);
    if (image) slots.image = image;
  }
  if (!slots.voice) {
    const voice = members.find((member) => isAudioNode(member) || member.type === CANVAS_NODE_TYPES.aiAudio);
    if (voice) slots.voice = voice;
  }
  return slots;
}

export function countVoiceLinkedImages(nodes: CanvasNode[], voiceNodeId: string): number {
  return nodes.filter((node) => {
    if (!isUploadNode(node) && !isExportImageNode(node) && node.type !== CANVAS_NODE_TYPES.imageEdit) return false;
    const data = node.data as SlotTaggedData;
    return data.voiceAssociationSourceId === voiceNodeId || data.characterVoiceId === voiceNodeId;
  }).length;
}

function resolveVoiceAssociation(
  nodes: CanvasNode[],
  voiceNode: CanvasNode | undefined,
  imageNode: CanvasNode | undefined,
): CharacterGroupVoiceAssociation | undefined {
  if (!voiceNode) return undefined;

  const voiceData = voiceNode.data as SlotTaggedData;
  const imageData = imageNode?.data as SlotTaggedData | undefined;
  const sourceAudioNodeId = imageData?.voiceAssociationSourceId
    || voiceData.voiceAssociation?.sourceAudioNodeId
    || voiceData.sourceReferenceAudioId
    || voiceNode.id;

  return {
    sourceAudioNodeId,
    linkedImageCount: countVoiceLinkedImages(nodes, sourceAudioNodeId),
  };
}

export function inspectCharacterGroup(nodes: CanvasNode[], groupId: string): CharacterGroupInspection {
  const group = nodes.find((node) => node.id === groupId);
  const issues: ContainerIssue[] = [];
  if (!group || !isGroupNode(group)) {
    return {
      ok: false,
      kind: 'character-group',
      issues: [{ code: 'missing_group', severity: 'error', message: `Group ${groupId} not found.` }],
    };
  }
  const containerKind = readContainerKind(group);
  if (
    containerKind !== 'character-group'
    && containerKind !== 'character-set'
    && containerKind !== 'asset-organizer'
  ) {
    return {
      ok: false,
      kind: 'character-group',
      issues: [{ code: 'not_character_group', severity: 'error', message: 'Node is not a character-group container.' }],
    };
  }

  const slots = resolveSlotMembers(group, nodes);
  const descriptionNode = slots.description;
  const imageNode = slots.image;
  const voiceNode = slots.voice;

  let descriptionText: string | undefined;
  if (descriptionNode) {
    const raw = isTextAnnotationNode(descriptionNode) && typeof descriptionNode.data.content === 'string'
      ? descriptionNode.data.content
      : typeof (descriptionNode.data as unknown as { characterDescriptionMarkdown?: string }).characterDescriptionMarkdown === 'string'
        ? (descriptionNode.data as unknown as { characterDescriptionMarkdown: string }).characterDescriptionMarkdown
        : '';
    descriptionText = raw.trim();
    if (!descriptionText) {
      issues.push({ code: 'empty_description', severity: 'error', message: '角色描述为空。' });
    }
  } else {
    issues.push({ code: 'missing_description', severity: 'error', message: '缺少描述槽位。' });
  }

  if (!imageNode) {
    issues.push({ code: 'missing_image', severity: 'error', message: '缺少形象槽位。' });
  } else {
    const imageUrl = typeof imageNode.data.imageUrl === 'string' ? imageNode.data.imageUrl.trim() : '';
    if (!imageUrl) {
      issues.push({ code: 'empty_image', severity: 'warning', message: '形象槽位没有图片。' });
    }
  }

  if (!voiceNode) {
    issues.push({ code: 'missing_voice', severity: 'error', message: '缺少音色槽位。' });
  } else {
    const rawVoiceAudio = (voiceNode.data as { audioUrl?: unknown }).audioUrl;
    const audioUrl = typeof rawVoiceAudio === 'string' ? rawVoiceAudio.trim() : '';
    if (!audioUrl) {
      issues.push({ code: 'empty_voice', severity: 'warning', message: '音色槽位没有音频。' });
    }
  }

  const voiceAssociation = resolveVoiceAssociation(nodes, voiceNode, imageNode);
  const hasBlocking = issues.some((issue) => issue.severity === 'error');

  return {
    ok: !hasBlocking,
    kind: 'character-group',
    ...(descriptionNode ? {
      description: {
        nodeId: descriptionNode.id,
        text: descriptionText,
        content: descriptionText,
      },
    } : {}),
    ...(imageNode ? {
      image: {
        nodeId: imageNode.id,
        imageUrl: typeof imageNode.data.imageUrl === 'string' ? imageNode.data.imageUrl : undefined,
        previewImageUrl: typeof imageNode.data.previewImageUrl === 'string'
          ? imageNode.data.previewImageUrl
          : null,
      },
    } : {}),
    ...(voiceNode && (isAudioNode(voiceNode) || voiceNode.type === CANVAS_NODE_TYPES.aiAudio) ? {
      voice: {
        nodeId: voiceNode.id,
        audioUrl: typeof (voiceNode.data as { audioUrl?: unknown }).audioUrl === 'string'
          ? (voiceNode.data as { audioUrl: string }).audioUrl
          : undefined,
        localAudioUrl: typeof (voiceNode.data as { localAudioUrl?: unknown }).localAudioUrl === 'string'
          ? (voiceNode.data as { localAudioUrl: string }).localAudioUrl
          : undefined,
        label: typeof voiceNode.data.displayName === 'string' ? voiceNode.data.displayName : undefined,
        characterVoiceId: typeof (voiceNode.data as SlotTaggedData).characterVoiceId === 'string'
          ? (voiceNode.data as SlotTaggedData).characterVoiceId
          : voiceAssociation?.sourceAudioNodeId,
      },
    } : {}),
    ...(voiceAssociation ? { voiceAssociation } : {}),
    issues,
  };
}

export function inspectAssetOrganizer(nodes: CanvasNode[], groupId: string): ContainerHealth {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || !isGroupNode(group) || readContainerKind(group) !== 'asset-organizer') {
    return {
      ok: false,
      kind: 'asset-organizer',
      memberCount: 0,
      issues: [{ code: 'not_asset_organizer', severity: 'error' }],
    };
  }
  const members = groupChildren(nodes, groupId);
  return {
    ok: members.length > 0,
    kind: 'asset-organizer',
    memberCount: members.length,
    issues: members.length ? [] : [{ code: 'empty_organizer', severity: 'warning', message: '资产整理组没有成员。' }],
  };
}

export function inspectStoryboardGroup(nodes: CanvasNode[], groupId: string): StoryboardGroupInspection {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || !isGroupNode(group) || readContainerKind(group) !== 'storyboard-group') {
    return {
      ok: false,
      kind: 'storyboard-group',
      memberCount: 0,
      linkedBatchTableIds: [],
      issues: [{ code: 'not_storyboard_group', severity: 'error' }],
    };
  }
  const members = groupChildren(nodes, groupId);
  const rawLinked = (group.data as unknown as { linkedBatchTableIds?: unknown }).linkedBatchTableIds;
  const explicitIds = Array.isArray(rawLinked)
    ? rawLinked.filter((id): id is string => typeof id === 'string')
    : [];
  const childTableIds = members
    .filter((member) => member.type === CANVAS_NODE_TYPES.batchTable)
    .map((member) => member.id);
  const linkedBatchTableIds = Array.from(new Set([...explicitIds, ...childTableIds]));
  return {
    ok: members.length > 0,
    kind: 'storyboard-group',
    memberCount: members.length,
    linkedBatchTableIds,
    issues: members.length ? [] : [{ code: 'empty_storyboard_group', severity: 'warning' }],
  };
}

export function inspectEditStoryboardGroup(nodes: CanvasNode[], groupId: string): ContainerHealth {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || !isGroupNode(group) || readContainerKind(group) !== 'edit-storyboard-group') {
    return {
      ok: false,
      kind: 'edit-storyboard-group',
      memberCount: 0,
      issues: [{ code: 'not_edit_storyboard_group', severity: 'error' }],
    };
  }
  const members = groupChildren(nodes, groupId);
  return {
    ok: members.length > 0,
    kind: 'edit-storyboard-group',
    memberCount: members.length,
    issues: members.length ? [] : [{ code: 'empty_edit_storyboard_group', severity: 'warning' }],
  };
}

export function inspectContainerHealth(nodes: CanvasNode[], groupId: string): ContainerHealth {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || !isGroupNode(group)) {
    return {
      ok: false,
      kind: 'group',
      memberCount: 0,
      issues: [{ code: 'missing_group', severity: 'error' }],
    };
  }
  const kind = readContainerKind(group);
  if (kind === 'character-group') {
    const characterGroup = inspectCharacterGroup(nodes, groupId);
    return {
      ok: characterGroup.ok,
      kind,
      memberCount: groupChildren(nodes, groupId).length,
      issues: characterGroup.issues,
      characterGroup,
    };
  }
  if (kind === 'asset-organizer') return inspectAssetOrganizer(nodes, groupId);
  if (kind === 'storyboard-group') return inspectStoryboardGroup(nodes, groupId);
  if (kind === 'edit-storyboard-group') return inspectEditStoryboardGroup(nodes, groupId);
  const members = groupChildren(nodes, groupId);
  return {
    ok: true,
    kind,
    memberCount: members.length,
    issues: [],
  };
}

export function isCharacterGroupContainer(node: CanvasNode | undefined): node is CanvasNode {
  return Boolean(node && isGroupNode(node) && readContainerKind(node) === 'character-group');
}

export function isAssetOrganizerContainer(node: CanvasNode | undefined): node is CanvasNode {
  return Boolean(node && isGroupNode(node) && readContainerKind(node) === 'asset-organizer');
}

export function isCharacterSetContainer(node: CanvasNode | undefined): node is CanvasNode {
  return Boolean(node && isGroupNode(node) && readContainerKind(node) === 'character-set');
}

/**
 * Only a plain group whose members strictly fit the 3-slot CharacterGroup schema
 * (at most 1 text description, 1 character image, 1 voice audio; no videos/groups/other nodes)
 * may convert into a character-group.
 */
export function canConvertPlainGroupToCharacterGroup(
  nodes: readonly CanvasNode[],
  groupId: string,
): boolean {
  const group = nodes.find((node) => node.id === groupId);
  if (!group || !isGroupNode(group) || readContainerKind(group) !== 'group') return false;
  const members = nodes.filter((node) => node.parentId === groupId);
  if (members.length === 0 || members.length > 3) return false;
  let textCount = 0;
  let imageCount = 0;
  let audioCount = 0;
  for (const member of members) {
    if (isTextAnnotationNode(member)) {
      const textData = member.data as { annotationKind?: unknown; linkUrl?: unknown };
      if (
        textData.annotationKind === 'link'
        || textData.annotationKind === 'web-link'
        || (typeof textData.linkUrl === 'string' && textData.linkUrl.trim().length > 0)
      ) {
        return false;
      }
      textCount += 1;
    } else if (
      member.type === CANVAS_NODE_TYPES.imageEdit
      || isUploadNode(member)
      || isExportImageNode(member)
    ) {
      imageCount += 1;
    } else if (isAudioNode(member) || member.type === CANVAS_NODE_TYPES.aiAudio) {
      audioCount += 1;
    } else {
      return false;
    }
  }
  return textCount <= 1 && imageCount <= 1 && audioCount <= 1 && (textCount + imageCount + audioCount) > 0;
}
