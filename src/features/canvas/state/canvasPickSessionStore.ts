import { create } from 'zustand';

import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { inspectCharacterGroup } from '@/features/canvas/domain/containerGroupInspector';
import { useCanvasStore } from '@/stores/canvasStore';

export type MaterialReplaceKind = 'image' | 'video' | 'audio' | 'character-group';

export type CanvasPickSession =
  | {
      readonly mode: 'material-replace';
      readonly requestId: number;
      readonly source: 'canvas' | 'library';
      readonly targetNodeId: string;
      readonly ownerRootNodeId: string;
      readonly kind: MaterialReplaceKind;
      readonly exiting: boolean;
    }
  | {
      readonly mode: 'voice-association';
      readonly requestId: number;
      readonly ownerRootNodeId: string;
      readonly sourceVoiceNodeId: string;
      readonly exiting: boolean;
    };

export interface ReplaceSourceMenuState {
  readonly targetNodeId: string;
  readonly ownerRootNodeId: string;
  readonly kind: MaterialReplaceKind;
  readonly anchor: { readonly x: number; readonly y: number } | null;
}

export type NodeTransferClassification =
  | { readonly state: 'owner'; readonly badge?: '当前'; readonly rejection: { readonly code: string; readonly message: string } }
  | { readonly state: 'candidate'; readonly resolvedSourceNodeId: string; readonly badge?: string }
  | { readonly state: 'blocked'; readonly rejection: { readonly code: string; readonly message: string } };

interface CanvasPickSessionState {
  session: CanvasPickSession | null;
  replaceMenu: ReplaceSourceMenuState | null;
  toastMessage: string | null;
  openReplaceMenu: (input: {
    targetNodeId: string;
    ownerRootNodeId?: string;
    kind?: MaterialReplaceKind;
    anchor?: { x: number; y: number } | null;
  }) => void;
  closeReplaceMenu: () => void;
  startMaterialReplace: (input: {
    targetNodeId: string;
    ownerRootNodeId?: string;
    kind?: MaterialReplaceKind;
    source: 'canvas' | 'library';
  }) => void;
  startVoiceAssociation: (input: {
    ownerRootNodeId: string;
    sourceVoiceNodeId: string;
  }) => void;
  exitSession: (immediate?: boolean) => void;
  showToast: (message: string) => void;
  clearToast: () => void;
}

let nextRequestId = 1;
let exitTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pickExecutionInFlight = false;

export function inferReplaceKindForNode(nodes: readonly CanvasNode[], nodeId: string): MaterialReplaceKind | null {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  if (node.type === CANVAS_NODE_TYPES.group && node.data.containerKind === 'character-group') {
    return 'character-group';
  }
  if (
    node.type === CANVAS_NODE_TYPES.upload
    || node.type === CANVAS_NODE_TYPES.exportImage
    || node.type === CANVAS_NODE_TYPES.imageEdit
  ) {
    return 'image';
  }
  if (node.type === CANVAS_NODE_TYPES.video || node.type === CANVAS_NODE_TYPES.aiVideo) {
    if (node.data.filmPreview === true || node.data.motionGraphicMode === true) return null;
    return 'video';
  }
  if (node.type === CANVAS_NODE_TYPES.audio || node.type === CANVAS_NODE_TYPES.aiAudio) {
    return 'audio';
  }
  return null;
}

export function resolveOwnerRootNodeId(nodes: readonly CanvasNode[], nodeId: string): string {
  const node = nodes.find((n) => n.id === nodeId);
  if (!node?.parentId) return nodeId;
  const parent = nodes.find((n) => n.id === node.parentId);
  if (parent && parent.type === CANVAS_NODE_TYPES.group && parent.data.containerKind === 'character-group') {
    return parent.id;
  }
  return nodeId;
}

function isDescendantOrSelf(nodes: readonly CanvasNode[], ancestorId: string, candidateId: string): boolean {
  if (ancestorId === candidateId) return true;
  const seen = new Set<string>();
  let cur = nodes.find((n) => n.id === candidateId);
  while (cur?.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.parentId === ancestorId) return true;
    cur = nodes.find((n) => n.id === cur!.parentId);
  }
  return false;
}

function nodeHasReadyImage(node: CanvasNode | undefined): boolean {
  if (!node) return false;
  const d = node.data as { imageUrl?: unknown; previewImageUrl?: unknown };
  return (typeof d.imageUrl === 'string' && Boolean(d.imageUrl.trim()))
    || (typeof d.previewImageUrl === 'string' && Boolean(d.previewImageUrl.trim()));
}

function nodeHasReadyVideo(node: CanvasNode | undefined): boolean {
  if (!node || node.data.filmPreview === true) return false;
  const d = node.data as { videoUrl?: unknown; localVideoUrl?: unknown };
  return (typeof d.videoUrl === 'string' && Boolean(d.videoUrl.trim()))
    || (typeof d.localVideoUrl === 'string' && Boolean(d.localVideoUrl.trim()));
}

function nodeHasReadyAudio(node: CanvasNode | undefined): boolean {
  if (!node) return false;
  const d = node.data as { audioUrl?: unknown; localAudioUrl?: unknown };
  return (typeof d.audioUrl === 'string' && Boolean(d.audioUrl.trim()))
    || (typeof d.localAudioUrl === 'string' && Boolean(d.localAudioUrl.trim()));
}

export function isCanvasTransferPickActive(session: CanvasPickSession | null): boolean {
  if (!session || session.exiting) return false;
  return session.mode === 'voice-association' || session.source === 'canvas';
}

export function classifyNodeForPickSession(
  nodes: readonly CanvasNode[],
  session: CanvasPickSession | null,
  nodeId: string,
): NodeTransferClassification | null {
  if (!isCanvasTransferPickActive(session) || !session) return null;
  const node = nodes.find((n) => n.id === nodeId);
  if (!node) return null;

  // Do not independently classify child slot nodes rendered inside CharacterGroup
  if (node.parentId) {
    const parent = nodes.find((n) => n.id === node.parentId);
    if (parent && parent.type === CANVAS_NODE_TYPES.group && parent.data.containerKind === 'character-group') {
      return null;
    }
  }

  // Container shells (AssetOrganizer, StoryboardGroup, CharacterSet, Plain Group) stay neutral so their children remain clickable
  if (node.type === CANVAS_NODE_TYPES.group && node.data.containerKind !== 'character-group') {
    return null;
  }

  if (
    isDescendantOrSelf(nodes, session.ownerRootNodeId, nodeId)
    || (session.mode === 'material-replace' && isDescendantOrSelf(nodes, session.targetNodeId, nodeId))
  ) {
    return {
      state: 'owner',
      badge: session.mode === 'voice-association' ? '当前' : undefined,
      rejection: { code: 'REPLACE_SELF', message: '不能选择当前节点' },
    };
  }

  if (session.mode === 'voice-association') {
    const isCharGroup = node.type === CANVAS_NODE_TYPES.group && node.data.containerKind === 'character-group';
    if (!isCharGroup) {
      return { state: 'blocked', rejection: { code: 'VOICE_NEED_CHARACTER', message: '请选择角色组关联音色' } };
    }
    const inspection = inspectCharacterGroup(nodes as CanvasNode[], node.id);
    if (!inspection.image?.nodeId) {
      return { state: 'blocked', rejection: { code: 'VOICE_MISSING_IMAGE', message: '该角色组缺少形象槽位' } };
    }
    const imgNode = nodes.find((n) => n.id === inspection.image!.nodeId);
    const alreadyLinked = imgNode?.data.voiceAssociationSourceId === session.sourceVoiceNodeId;
    return {
      state: 'candidate',
      resolvedSourceNodeId: node.id,
      badge: alreadyLinked ? '已关联' : '可关联',
    };
  }

  const isCharGroup = node.type === CANVAS_NODE_TYPES.group && node.data.containerKind === 'character-group';

  if (session.kind === 'character-group') {
    if (isCharGroup) {
      const inspection = inspectCharacterGroup(nodes as CanvasNode[], node.id);
      const imgNode = inspection.image?.nodeId ? nodes.find((n) => n.id === inspection.image!.nodeId) : undefined;
      const voiceNode = inspection.voice?.nodeId ? nodes.find((n) => n.id === inspection.voice!.nodeId) : undefined;
      const hasDesc = Boolean(
        inspection.description?.text?.trim()
        || (typeof node.data.characterDescriptionMarkdown === 'string' && node.data.characterDescriptionMarkdown.trim()),
      );
      if (nodeHasReadyImage(imgNode) || nodeHasReadyAudio(voiceNode) || hasDesc) {
        return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '替换角色' };
      }
      return {
        state: 'blocked',
        rejection: { code: 'REPLACE_INCOMPLETE_CHARACTER', message: '该角色暂无可用描述、形象或音色' },
      };
    }
    const isImgNode = node.type === CANVAS_NODE_TYPES.upload
      || node.type === CANVAS_NODE_TYPES.exportImage
      || node.type === CANVAS_NODE_TYPES.imageEdit;
    if (isImgNode && nodeHasReadyImage(node)) {
      return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '替换形象' };
    }
    const isAudNode = node.type === CANVAS_NODE_TYPES.audio || node.type === CANVAS_NODE_TYPES.aiAudio;
    if (isAudNode && nodeHasReadyAudio(node)) {
      return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '替换音色' };
    }
    return { state: 'blocked', rejection: { code: 'REPLACE_NEED_CHARACTER', message: '请选择角色组、就绪图片或音频素材' } };
  }

  if (session.kind === 'image') {
    if (isCharGroup) {
      const inspection = inspectCharacterGroup(nodes as CanvasNode[], node.id);
      const imgNode = inspection.image?.nodeId ? nodes.find((n) => n.id === inspection.image!.nodeId) : undefined;
      if (nodeHasReadyImage(imgNode) && imgNode) {
        return { state: 'candidate', resolvedSourceNodeId: imgNode.id, badge: '可替换' };
      }
      return { state: 'blocked', rejection: { code: 'REPLACE_NEED_IMAGE', message: '请选择图片素材' } };
    }
    const isImgNode = node.type === CANVAS_NODE_TYPES.upload
      || node.type === CANVAS_NODE_TYPES.exportImage
      || node.type === CANVAS_NODE_TYPES.imageEdit;
    if (isImgNode && nodeHasReadyImage(node)) {
      return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '可替换' };
    }
    return { state: 'blocked', rejection: { code: 'REPLACE_NEED_IMAGE', message: '请选择图片素材' } };
  }

  if (session.kind === 'audio') {
    if (isCharGroup) {
      const inspection = inspectCharacterGroup(nodes as CanvasNode[], node.id);
      const voiceNode = inspection.voice?.nodeId ? nodes.find((n) => n.id === inspection.voice!.nodeId) : undefined;
      if (nodeHasReadyAudio(voiceNode) && voiceNode) {
        return { state: 'candidate', resolvedSourceNodeId: voiceNode.id, badge: '可替换' };
      }
      return { state: 'blocked', rejection: { code: 'REPLACE_NEED_AUDIO', message: '请选择音频素材' } };
    }
    const isAudNode = node.type === CANVAS_NODE_TYPES.audio || node.type === CANVAS_NODE_TYPES.aiAudio;
    if (isAudNode && nodeHasReadyAudio(node)) {
      return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '可替换' };
    }
    return { state: 'blocked', rejection: { code: 'REPLACE_NEED_AUDIO', message: '请选择音频素材' } };
  }

  const isVidNode = node.type === CANVAS_NODE_TYPES.video || node.type === CANVAS_NODE_TYPES.aiVideo;
  if (isVidNode && nodeHasReadyVideo(node)) {
    return { state: 'candidate', resolvedSourceNodeId: node.id, badge: '可替换' };
  }
  return { state: 'blocked', rejection: { code: 'REPLACE_NEED_VIDEO', message: '请选择视频素材' } };
}

export const useCanvasPickSessionStore = create<CanvasPickSessionState>((set) => ({
  session: null,
  replaceMenu: null,
  toastMessage: null,

  openReplaceMenu: ({ targetNodeId, ownerRootNodeId, kind, anchor = null }) => {
    const nodes = useCanvasStore.getState().nodes;
    const resolvedKind = kind ?? inferReplaceKindForNode(nodes, targetNodeId);
    if (!resolvedKind) return;
    const resolvedOwner = ownerRootNodeId ?? resolveOwnerRootNodeId(nodes, targetNodeId);
    set((cur) => ({
      replaceMenu: cur.replaceMenu?.targetNodeId === targetNodeId
        ? null
        : {
            targetNodeId,
            ownerRootNodeId: resolvedOwner,
            kind: resolvedKind,
            anchor,
          },
    }));
  },

  closeReplaceMenu: () => set({ replaceMenu: null }),

  startMaterialReplace: ({ targetNodeId, ownerRootNodeId, kind, source }) => {
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    const nodes = useCanvasStore.getState().nodes;
    const resolvedKind = kind ?? inferReplaceKindForNode(nodes, targetNodeId);
    if (!resolvedKind) return;
    const resolvedOwner = ownerRootNodeId ?? resolveOwnerRootNodeId(nodes, targetNodeId);
    set({
      replaceMenu: null,
      session: {
        mode: 'material-replace',
        requestId: nextRequestId++,
        source,
        targetNodeId,
        ownerRootNodeId: resolvedOwner,
        kind: resolvedKind,
        exiting: false,
      },
    });
  },

  startVoiceAssociation: ({ ownerRootNodeId, sourceVoiceNodeId }) => {
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    set({
      replaceMenu: null,
      session: {
        mode: 'voice-association',
        requestId: nextRequestId++,
        ownerRootNodeId,
        sourceVoiceNodeId,
        exiting: false,
      },
    });
  },

  exitSession: (immediate = false) => {
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    const reduced = immediate
      || (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (reduced) {
      set({ session: null });
      return;
    }
    set((state) => (state.session ? { session: { ...state.session, exiting: true } } : state));
    exitTimer = setTimeout(() => {
      exitTimer = null;
      set({ session: null });
    }, 180);
  },

  showToast: (message: string) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: message });
    toastTimer = setTimeout(() => {
      toastTimer = null;
      set({ toastMessage: null });
    }, 2200);
  },

  clearToast: () => set({ toastMessage: null }),
}));

export async function handleCanvasNodePickClick(clickedNodeId: string): Promise<boolean> {
  if (pickExecutionInFlight) return true;
  const store = useCanvasPickSessionStore.getState();
  const session = store.session;
  if (!isCanvasTransferPickActive(session) || !session) return false;

  const nodes = useCanvasStore.getState().nodes;
  const effectiveNodeId = resolveOwnerRootNodeId(nodes, clickedNodeId);
  const classification = classifyNodeForPickSession(nodes, session, effectiveNodeId);
  if (!classification) return false;

  if (classification.state === 'owner' || classification.state === 'blocked') {
    store.showToast(classification.rejection.message);
    return true;
  }

  pickExecutionInFlight = true;
  try {
    if (session.mode === 'voice-association') {
      const targetInspection = inspectCharacterGroup(nodes, effectiveNodeId);
      const targetImageId = targetInspection.image?.nodeId;
      if (targetImageId) {
        const targetImage = nodes.find((n) => n.id === targetImageId);
        const alreadyLinked = targetImage?.data.voiceAssociationSourceId === session.sourceVoiceNodeId;
        useCanvasStore.getState().updateNodeData(targetImageId, {
          voiceAssociationSourceId: alreadyLinked ? undefined : session.sourceVoiceNodeId,
          characterVoiceId: alreadyLinked ? undefined : session.sourceVoiceNodeId,
        });
        store.showToast(alreadyLinked ? '已取消形象关联' : '已关联角色形象');
      }
      return true;
    }

    const res = await canvasCommandRegistry.execute({
      type: 'node.replaceMaterial',
      version: CANVAS_COMMAND_VERSION,
      input: {
        nodeId: session.targetNodeId,
        source: 'canvas',
        sourceNodeId: classification.resolvedSourceNodeId,
      },
    }, 'ui');

    if (!res.ok) {
      store.showToast(res.error.message || '替换失败，请重试');
      return true;
    }

    useCanvasStore.getState().setSelectedNode(session.ownerRootNodeId);
    store.exitSession();
    return true;
  } finally {
    pickExecutionInFlight = false;
  }
}
