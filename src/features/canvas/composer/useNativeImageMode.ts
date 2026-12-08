import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { automaticImageParameters, imageModeReferenceCount, isImageModeOperation, resolveImageMode } from '@/features/channels/application/imageModeSelection';
import { listModelModes } from '@/features/channels/application/modelModes';
import { isImageEditNode, isStoryboardGenNode } from '@/features/canvas/domain/canvasNodes';
import { batchData } from '../siqi/batch/hostGraph';
import type { ModelConfigValue } from '@/features/canvas/ui/ModelConfigPicker';
import { useCanvasStore } from '@/stores/canvasStore';
import { applyDraftRatio, preferredDraftRatio } from '../application/imageDraftGeometry';
import { useNodeReferences } from './useNodeReferences';

export interface NativeImageModeDraft {
  channelModeId?: string;
  referenceSlots?: Record<string, string[]>;
}
export interface NativeImageModeDraftControl {
  value: NativeImageModeDraft;
  onChange(patch: NativeImageModeDraft & { modelConfig?: ModelConfigValue }): void;
}

/** The parameter panel and count shortcut must resolve exactly the same mode and defaults. */
export function useNativeImageMode(nodeId: string, value: ModelConfigValue | null, modeDraft?: NativeImageModeDraft) {
  const node = useCanvasStore(state => state.nodes.find(item => item.id === nodeId));
  const data = node && (isImageEditNode(node) || isStoryboardGenNode(node)) ? node.data : batchData(node);
  const references = useNodeReferences(nodeId);
  const native = value ? resolveNativeChannelModel(value.entryId) : null;
  if (!native || !data || !value) return null;
  const requested = (modeDraft ?? data).channelModeId;
  const slots = (modeDraft ?? data).referenceSlots as Record<string, string[]> | undefined;
  const count = imageModeReferenceCount(native.model, [
    ...references.all.flatMap(ref => ref.kind === 'image' && ref.imageUrl ? [ref.imageUrl] : []),
    ...(node && isStoryboardGenNode(node) ? ['storyboard-grid-reference'] : []),
  ], slots);
  const modes = listModelModes(native.model).filter(mode => isImageModeOperation(mode.operation));
  if (!modes.length) return null;
  let active = modes[0];
  let error = '';
  try { active = resolveImageMode(native.model, count, requested); }
  catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  const explicit = value.extraParams ?? {};
  const values = automaticImageParameters(active, explicit);
  const preferred = node && isImageEditNode(node) && (!node.data.modelConfig || value.ratio === 'auto')
    ? preferredDraftRatio(node.data.imageCreativePresetId, references.all.find(ref => ref.kind === 'image')?.imageAspectRatio)
    : undefined;
  return { native, requested, slots, count, modes, active, error, references, params: applyDraftRatio(active.params, values, explicit, preferred) };
}
