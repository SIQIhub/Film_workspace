import { isCharacterCard } from '@/features/characters/application/characterGraphReferences';
import { resolveNodeDisplayName } from '../../domain/nodeDisplay';
import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import { resolveImageNodeResult } from '../../application/imageNodeResult';
import { resolveVideoNodeResult } from '../../application/videoNodeResult';
import { getPluginNodeOutput } from '../../plugins/shared/graph';

export const STORYBOARD_ASSET_ROLE_LABELS = {
  character: '角色', environment: '场景', wardrobe: '服装', prop: '道具', weapon: '武器', style: '风格', motion: '动态', audio: '音频',
} as const;
export type StoryboardAssetRole = keyof typeof STORYBOARD_ASSET_ROLE_LABELS;
export type StoryboardAssetBinding = { nodeId: string; role: StoryboardAssetRole; priority?: number };
export const storyboardAssetTitle = (node: CanvasNode) => resolveNodeDisplayName(node.type, node.data);

/** Source binding priorities and normalization; host node identities stay authoritative. */
export function normalizeStoryboardAssetBindings(bindings: readonly unknown[] | undefined, nodes?: readonly CanvasNode[]): StoryboardAssetBinding[] {
  const nodeIds = nodes ? new Set(nodes.map(node => node.id)) : null;
  const seen = new Set<string>();
  return (bindings || []).flatMap((raw): StoryboardAssetBinding[] => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const nodeId = typeof item.nodeId === 'string' ? item.nodeId.trim() : '';
    if (!nodeId || seen.has(nodeId) || typeof item.role !== 'string' || !Object.hasOwn(STORYBOARD_ASSET_ROLE_LABELS, item.role) || (nodeIds && !nodeIds.has(nodeId))) return [];
    seen.add(nodeId);
    return [{ nodeId, role: item.role as StoryboardAssetRole, priority: Math.max(0, Math.min(100, Math.round(Number(item.priority) || 0))) }];
  }).sort((a, b) => (b.priority || 0) - (a.priority || 0));
}

export function storyboardAssetKind(node?: CanvasNode): 'character' | 'image' | 'video' | 'audio' | null {
  if (!node) return null;
  if (isCharacterCard(node)) return 'character';
  if (['videoNode', 'aiVideoNode'].includes(node.type)) return 'video';
  if (node.type === 'audioNode') return 'audio';
  if (['uploadNode', 'exportImageNode', 'imageNode', 'panoramaNode', 'storyboardGenNode', 'media-conversion'].includes(node.type)) return 'image';
  return null;
}
export const isStoryboardPreviewAsset = (node?: CanvasNode) => Boolean(storyboardAssetKind(node));
export function bindingForConnectedNode(node: CanvasNode): StoryboardAssetBinding | null {
  const kind = storyboardAssetKind(node);
  if (!kind) return null;
  const category = typeof node.data.assetCategory === 'string' ? node.data.assetCategory : '';
  const role: StoryboardAssetRole = kind === 'character' || category === 'character' ? 'character'
    : kind === 'audio' ? 'audio' : kind === 'video' ? 'motion'
      : category === 'environment' || category === 'prop' ? category : 'style';
  const priority = ({ character: 100, environment: 90, prop: 80, weapon: 80, wardrobe: 80, motion: 70, audio: 70, style: 60 } satisfies Record<StoryboardAssetRole, number>)[role];
  return { nodeId: node.id, role, priority };
}

/** Never use thumbnails as originals or an unrelated outgoing generated result. */
export function storyboardAssetMedia(node: CanvasNode, nodes: readonly CanvasNode[] = [node], edges: readonly CanvasEdge[] = []): { source: string; preview: string; kind: 'image' | 'video' | 'audio' } | null {
  const kind = storyboardAssetKind(node);
  if (node.data.enabled === false || kind === 'character' || !kind) return null;
  let source = '', preview = '';
  if (kind === 'image') {
    if (node.type === 'media-conversion') source = getPluginNodeOutput(node, nodes, edges)?.source || '';
    else {
      const result = resolveImageNodeResult(node.id, nodes, edges);
      if (result) { source = String(result.data.imageUrl || ''); preview = String(result.data.previewImageUrl || ''); }
      else if (['panoramaNode', 'storyboardGenNode'].includes(node.type) && !node.data.isGenerating && !node.data.generationError && (!node.data.generationJobState || node.data.generationJobState === 'succeeded')) source = typeof node.data.imageUrl === 'string' ? node.data.imageUrl : '';
    }
  } else if (kind === 'video') {
    const result = resolveVideoNodeResult(node.id, nodes, edges);
    if (result && !result.data.isGenerating && !result.data.generationError && (!result.data.generationJobState || result.data.generationJobState === 'succeeded')) { source = String(result.data.localVideoUrl || result.data.videoUrl || ''); preview = String(result.data.thumbnailUrl || ''); }
  } else if (!node.data.isGenerating && !node.data.generationError && (!node.data.generationJobState || node.data.generationJobState === 'succeeded')) source = String(node.data.localAudioUrl || node.data.audioUrl || '');
  return source ? { source, preview: preview || source, kind } : null;
}

export function selectableStoryboardAssets(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], bindings: readonly StoryboardAssetBinding[], query = '', role = 'all'): CanvasNode[] {
  const selected = new Set(bindings.map(binding => binding.nodeId));
  const keyword = query.trim().toLowerCase();
  return nodes.filter(node => {
    if (!isStoryboardPreviewAsset(node)) return false;
    if (!selected.has(node.id) && (['shot', 'action_board', 'final'].includes(String(node.data.workflowKind || '')) || (!isCharacterCard(node) && !storyboardAssetMedia(node, nodes, edges)))) return false;
    if (role !== 'all' && bindingForConnectedNode(node)?.role !== role) return false;
    const tags = Array.isArray(node.data.assetTags) ? node.data.assetTags : [];
    return !keyword || [storyboardAssetTitle(node), node.data.prompt, ...tags].join(' ').toLowerCase().includes(keyword);
  });
}
