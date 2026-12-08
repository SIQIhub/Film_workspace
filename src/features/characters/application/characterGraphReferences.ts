import type { CanvasNode, CanvasEdge, TextAnnotationNodeData } from '@/features/canvas/domain/canvasNodes';
import type { GraphReferenceItem } from '@/features/canvas/application/graphReferenceResolver';
import { useCharacterLibraryStore } from '../store/characterLibraryStore';
import { compileCharacterPrompt } from '../domain/characterDetails';
import { resolveCharacterReference, type CharacterReference, type ResolvedCharacterReference } from './characterReferences';

const cache = new Map<string, ResolvedCharacterReference>();
const pending = new Map<string, Promise<ResolvedCharacterReference>>();
export function isCharacterCard(node?: CanvasNode): node is CanvasNode & { data: TextAnnotationNodeData & { characterId: string } } { return node?.type === 'textAnnotationNode' && node.data.variant === 'character' && typeof node.data.characterId === 'string' && Boolean(node.data.characterId); }
function reference(data: TextAnnotationNodeData): CharacterReference { return { characterId: data.characterId || '', selectedOutfitId: data.selectedOutfitId, revisionPolicy: data.revisionPolicy, revision: data.revision }; }
function key(data: TextAnnotationNodeData) { const character = useCharacterLibraryStore.getState().characters.find((x) => x.id === data.characterId); return JSON.stringify([data.characterId, data.selectedOutfitId, data.revisionPolicy || 'current', data.revision, character]); }
export async function refreshCharacterGraphReference(data: TextAnnotationNodeData, requiredKinds: readonly ('image' | 'audio')[] = ['image', 'audio']): Promise<ResolvedCharacterReference> {
  await useCharacterLibraryStore.getState().initialize(); const identity = key(data); const pendingKey = `${identity}:${requiredKinds.join(',')}`; const existing = pending.get(pendingKey); if (existing) return existing;
  const task = resolveCharacterReference(reference(data), { requiredKinds }).then((resolved) => { cache.set(identity, resolved); if (cache.size > 256) cache.delete(cache.keys().next().value!); return resolved; }).finally(() => pending.delete(pendingKey)); pending.set(pendingKey, task); return task;
}
export function characterGraphReferences(node: CanvasNode & { data: TextAnnotationNodeData & { characterId: string } }): Array<Omit<GraphReferenceItem, 'label' | 'token'>> {
  const character = useCharacterLibraryStore.getState().characters.find((x) => x.id === node.data.characterId);
  if (!character) return [];
  if (node.data.revisionPolicy === 'pinned' && node.data.revision !== (character.revision || 1)) return [];
  const resolved = cache.get(key(node.data));
  const title = character?.name || String(node.data.displayName || '角色');
  const meta = { sourceNodeId: node.id, title, characterId: node.data.characterId, characterRevision: resolved?.revision, characterOutfitId: resolved?.selectedOutfitId };
  const text = resolved?.prompt || (character ? compileCharacterPrompt(character, node.data.selectedOutfitId) : '');
  const result: Array<Omit<GraphReferenceItem, 'label' | 'token'>> = text ? [{ ...meta, kind: 'text', content: text, ...(resolved?.providerVoice ? { characterProviderVoice: resolved.providerVoice } : {}) }] : [];
  if (resolved) {
    for (const image of resolved.images) result.push({ ...meta, kind: 'image', sourceItemId: image.id, imageUrl: image.source, previewImageUrl: image.previewUrl });
    if (resolved.sampleAudio) result.push({ ...meta, kind: 'audio', sourceItemId: resolved.sampleAudio.id, audioUrl: resolved.sampleAudio.source });
  }
  return result;
}
/** Only upstream references of this consumer are hydrated; disconnected/broken cards cannot block unrelated work. */
export async function prepareCharacterReferencesForGeneration(nodeId: string, nodes: CanvasNode[], edges: CanvasEdge[]): Promise<void> {
  const byId = new Map(nodes.map((node) => [node.id, node])); const visited = new Set<string>(); const cards: Array<CanvasNode & { data: TextAnnotationNodeData & { characterId: string } }> = [];
  const visit = (id: string) => {
    if (visited.has(id)) return; visited.add(id); const node = byId.get(id); if (!node || node.data.enabled === false) return;
    if (isCharacterCard(node)) { cards.push(node); return; }
    if (node.type === 'tagGroupNode' && Array.isArray(node.data.memberNodeIds)) for (const member of node.data.memberNodeIds) if (typeof member === 'string') visit(member);
    if (node.type === 'tagNode' || node.type === 'tagGroupNode' || id === nodeId) for (const edge of edges) if (edge.target === id) visit(edge.source);
  };
  visit(nodeId); await useCharacterLibraryStore.getState().refresh();
  const target = byId.get(nodeId);
  const requiredKinds: readonly ('image' | 'audio')[] = target?.type === 'aiAudioNode' ? ['audio'] : target?.type === 'aiVideoNode' ? ['image', 'audio'] : target?.type === 'aiTextNode' ? [] : ['image'];
  for (const card of cards) await refreshCharacterGraphReference(card.data, requiredKinds);
}
