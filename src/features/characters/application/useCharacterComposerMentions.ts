import { useEffect, useState } from 'react';
import { resolveAsset } from '@/features/assets/application/assetCatalog';
import { useProjectStore } from '@/stores/projectStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { collectInputReferences } from '@/features/canvas/application/graphReferenceResolver';
import { referenceIdentityKey } from '@/features/canvas/application/removeNodeReference';
import type { CanvasResourceReference } from '@/features/canvas/siqi/canvas-resource-references';
import { useResolvedCanvasResourceReferences } from '@/features/canvas/siqi/use-resolved-canvas-resource-references';
import { useCharacters } from '../store/useCharacters';
import { selectedCharacterOutfit, compileCharacterPrompt } from '../domain/characterDetails';
import { characterLibrary } from './characterLibraryService';
import { refreshCharacterGraphReference, isCharacterCard } from './characterGraphReferences';

/** The migrated picker reuses its character entry kind; selecting creates a real host reference edge. */
export function useCharacterComposerMentions(nodeId: string) {
  const characters = useCharacters();
  const [candidates, setCandidates] = useState<CanvasResourceReference[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all(characters.map(async (character): Promise<CanvasResourceReference> => {
      const outfit = selectedCharacterOutfit(character);
      const asset = outfit ? await resolveAsset(outfit.assetId) : null;
      return { id: `character:${character.id}`, nodeId: character.id, kind: 'character', label: character.name, title: character.name, active: false, category: 'material', previewUrl: asset?.source, text: compileCharacterPrompt(character, outfit?.id) };
    })).then((references) => { if (active) setCandidates(references); }, () => { if (active) setCandidates([]); });
    return () => { active = false; };
  }, [characters]);
  const references = useResolvedCanvasResourceReferences(candidates);
  return { references, select: (reference: CanvasResourceReference) => attachCharacterComposerReference(nodeId, reference) };
}

export async function attachCharacterComposerReference(nodeId: string, reference: CanvasResourceReference): Promise<CanvasResourceReference | undefined> {
    if (reference.kind !== 'character' || !reference.id.startsWith('character:')) return undefined;
    const projectId = useProjectStore.getState().currentProjectId;
    const character = (await characterLibrary.snapshot()).characters.find((item) => item.id === reference.nodeId);
    if (!character) throw new Error('角色已被删除');
    const outfit = selectedCharacterOutfit(character);
    const data = { variant: 'character' as const, characterId: character.id, selectedOutfitId: outfit?.id, revisionPolicy: 'current' as const, revision: character.revision || 1, displayName: character.name, content: compileCharacterPrompt(character, outfit?.id) };
    await refreshCharacterGraphReference(data, ['image']);
    const state = useCanvasStore.getState(); const target = state.nodes.find((item) => item.id === nodeId);
    if (projectId !== useProjectStore.getState().currentProjectId || !target || state.selectedNodeId !== nodeId) throw new Error('请重新选中生成节点');
    const existing = state.nodes.find((item) => isCharacterCard(item) && item.data.characterId === character.id && item.data.selectedOutfitId === outfit?.id && state.edges.some((edge) => edge.source === item.id && edge.target === nodeId));
    const card = existing || canvasNodeFactory.createNode('textAnnotationNode', { x: target.position.x - 380, y: target.position.y }, data);
    if (!existing) {
      card.width = 320; card.height = 400;
      const edges = [...state.edges, { id: crypto.randomUUID(), source: card.id, target: nodeId, sourceHandle: 'source', targetHandle: 'target', type: 'disconnectableEdge' }];
      if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes: [...state.nodes, card], edges, selectedNodeId: nodeId }) === null) throw new Error('画布已改变，请重试');
    }
    const current = useCanvasStore.getState();
    const all = collectInputReferences(nodeId, current.nodes, current.edges).filter((item) => item.sourceNodeId === card.id);
    const added = all.find((item) => item.kind === 'image') || all.find((item) => item.kind === 'text');
    return added ? { ...reference, id: referenceIdentityKey(added), nodeId: referenceIdentityKey(added), kind: added.kind, label: added.label, title: added.title, mentionToken: added.token, active: true } : undefined;
}
