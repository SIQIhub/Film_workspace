import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { canvasNavigationFacade } from '@/features/canvas/application/canvasNavigationFacade';
import { resolvePromptTemplateText } from '@/features/canvas/application/promptTemplates';
import { useSettingsStore } from '@/stores/settingsStore';
import { characterLibrary } from './characterLibraryService';
import { createCharacterCardCommand, resolveCharacterReference } from './characterReferences';
import { createCharacterCanvasCommand } from './characterCanvas';
import type { Character } from '../domain/types';
import { resolveImageNodeResult } from '@/features/canvas/application/imageNodeResult';
import { saveAsset } from '@/features/assets/application/assetCatalog';
import { isDurableSelectionMediaSource } from '@/features/canvas/application/selectionAssets';

export const CHARACTER_DETAILS_EVENT = 'canvas:character-details';
function assertProject(projectId: string | null) { if (useProjectStore.getState().currentProjectId !== projectId) throw new Error('画布已切换，请重新操作'); }
export function openCharacterDetails(nodeId: string) { window.dispatchEvent(new CustomEvent(CHARACTER_DETAILS_EVENT, { detail: { nodeId } })); }
export function characterCanvasCenter() { const state = useCanvasStore.getState(); const viewport = state.currentViewport; return { x: ((state.canvasViewportSize.width || 1200) / 2 - viewport.x) / viewport.zoom - 160, y: ((state.canvasViewportSize.height || 800) / 2 - viewport.y) / viewport.zoom - 180 }; }
export interface CharacterPackSelection { imageAssetId?: string; audioAssetId?: string; imageTitle?: string; audioTitle?: string }
export async function prepareCharacterPackSelection(): Promise<CharacterPackSelection> {
  const projectId = useProjectStore.getState().currentProjectId;
  const state = useCanvasStore.getState();
  const selected = state.nodes.filter((node) => node.selected);
  const images = [...new Map(selected.flatMap((node) => {
    const image = resolveImageNodeResult(node.id, state.nodes, state.edges);
    return image?.data.imageUrl ? [[image.id, image] as const] : [];
  })).values()];
  const audios = selected.filter((node) => node.type === 'audioNode' && (node.data.localAudioUrl || node.data.audioUrl));
  if (images.length !== 1 || audios.length > 1 || selected.some((node) => node.type !== 'audioNode' && !resolveImageNodeResult(node.id, state.nodes, state.edges))) return {};
  const output: CharacterPackSelection = {};
  for (const [kind, node] of [['image', images[0]], ['audio', audios[0]]] as const) {
    if (!node) continue;
    const source = kind === 'image' ? node.data.imageUrl : node.data.localAudioUrl || node.data.audioUrl;
    if (typeof source !== 'string' || !isDurableSelectionMediaSource(source)) throw new Error('所选角色素材尚未就绪');
    const name = String(node.data.displayName || (kind === 'image' ? '人物图片' : '声音样本'));
    const asset = await saveAsset({ kind, source, name, origin: 'canvas', metadata: { sourceNodeId: node.id } });
    if (kind === 'image') { output.imageAssetId = asset.id; output.imageTitle = name; }
    else { output.audioAssetId = asset.id; output.audioTitle = name; }
  }
  assertProject(projectId); return output;
}
export async function insertCharacterCards(ids: { characterId: string }[], position = characterCanvasCenter()) {
  const projectId = useProjectStore.getState().currentProjectId;
  const { characters } = await characterLibrary.snapshot(); const commands = ids.map(({ characterId }, index) => { const character = characters.find((x) => x.id === characterId); if (!character) throw new Error('角色不存在'); const command = createCharacterCardCommand(character, { x: position.x + index * 360, y: position.y }); command.input.dimensions = { width: 320, height: 400 }; return command; });
  assertProject(projectId);
  const result = canvasCommandRegistry.executeTransaction({ id: crypto.randomUUID(), origin: 'ui', expectedRevision: useCanvasStore.getState().revision, commands }); if (!result.ok) throw new Error(result.error.message);
  const nodeIds = result.outputs.flatMap((output) => output.references.nodeIds || []); if (nodeIds.length) await canvasNavigationFacade.focusNodeIds(nodeIds, { select: true, padding: 0.3 }); return nodeIds;
}
export async function applyCharacterImage(character: Character, selectedOutfitId?: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const command = await createCharacterCanvasCommand(character, characterCanvasCenter(), undefined, undefined, selectedOutfitId);
  assertProject(projectId); const result = await canvasCommandRegistry.execute(command, 'ui');
  if (!result.ok) throw new Error(result.error.message); return result.output.references.nodeIds || [];
}
/** Creates a normal AI image node using the existing three-view preset. The user submits through its normal composer. */
export async function prepareCharacterMultiView(characterId: string, selectedOutfitId?: string) {
  const projectId = useProjectStore.getState().currentProjectId;
  const resolved = await resolveCharacterReference({ characterId, selectedOutfitId }, { requiredKinds: ['image'] }); if (!resolved.images.length) throw new Error('请先选择角色形象');
  assertProject(projectId);
  const settings = useSettingsStore.getState(); const prompt = [resolvePromptTemplateText('multiFunction.characterThreeView', settings), resolved.character.definition?.multiViewPrompt].filter(Boolean).join('\n\n');
  const position = characterCanvasCenter(); const cardId = `character-${crypto.randomUUID()}`; const imageId = `image-${crypto.randomUUID()}`;
  const card = createCharacterCardCommand(resolved.character, { x: position.x - 380, y: position.y }, cardId, resolved.selectedOutfitId); card.input.dimensions = { width: 320, height: 400 };
  const result = canvasCommandRegistry.executeTransaction({ id: crypto.randomUUID(), origin: 'ui', expectedRevision: useCanvasStore.getState().revision, commands: [card, { type: 'node.create', version: 1, input: { nodeType: 'imageNode', nodeId: imageId, position, configuration: { displayName: `${resolved.character.name} · 多视图`, prompt } } }, { type: 'edge.connect', version: 1, input: { sourceNodeId: cardId, targetNodeId: imageId } }] });
  if (!result.ok) throw new Error(result.error.message); await canvasNavigationFacade.focusNodeIds([imageId], { select: true, padding: 0.3 }); return imageId;
}
