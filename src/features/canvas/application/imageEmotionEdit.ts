import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { templateVariables, type ChannelProfileV2, type ModelSpec } from '@/features/channels/domain/profile';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { isImageEditNode, type ImageEditNodeData } from '../domain/canvasNodes';
import { getDreaminaImageModelCapability } from './dreaminaCapabilities';
import { buildImageModelCatalog } from './modelCatalog';

interface EditInputs { capacity: number; modeId?: string; sourceKey?: string; maskKey?: string }

/** A mask only counts if the wire template actually sends it under its own role. */
export function emotionModeInputs(profile: ChannelProfileV2, model: ModelSpec, requested?: string): EditInputs {
  if (!model.modes) return { capacity: model.refs?.image ?? 0 };
  const candidates: EditInputs[] = [];
  for (const mode of model.modes) {
    if (requested && mode.id !== requested) continue;
    if (mode.operation !== 'image.edit' && mode.operation !== 'image.generate') continue;
    const op = mode.endpoint ?? profile.operations[mode.operation];
    if (!op || op.body === 'none') continue;
    const slots = mode.slots ?? [];
    if (slots.some(slot => slot.kind !== 'image' && slot.min)) continue;
    const images = slots.filter(slot => slot.kind === 'image' && slot.max > 0);
    const masks = images.filter(slot => /^(mask|image[_-]?mask|mask[_-]?image)$/i.test(slot.key));
    const inputs = images.filter(slot => !masks.includes(slot));
    if (inputs.length !== 1 || masks.length > 1) continue;
    const [source] = inputs;
    const [mask] = masks;
    const variables = templateVariables(op.template);
    const supportsMask = mask && (variables.includes('slot.' + mask.key) || variables.includes('slotFirst.' + mask.key));
    if (mask?.min && !supportsMask) continue;
    const acceptsMany = variables.includes('slot.' + source.key) || (!supportsMask && (
      ['images', 'openaiImageContent', 'openaiImageInput', 'geminiParts'].some(key => variables.includes(key))
      || (op.body === 'multipart' && op.files?.cardinality !== 'single')));
    const acceptsOne = acceptsMany || variables.includes('slotFirst.' + source.key)
      || ((!supportsMask || images[0] === source) && (variables.includes('image') || variables.includes('firstImageUrl')))
      || (!mask && op.body === 'multipart');
    if (!acceptsOne) continue;
    const capacity = acceptsMany ? Math.min(2, source.max) : 1;
    if ((source.min ?? 0) > capacity || (mask?.min ?? 0) > 1) continue;
    // A local crop/mask is not a publicly reachable URL. Let a URL-only image mode take
    // the original directly, without silently uploading a user's face anywhere else.
    if (op.imageEncoding === 'url' && (mask?.min || (source.min ?? 0) > 1)) continue;
    candidates.push({ modeId: mode.id, capacity: op.imageEncoding === 'url' ? 1 : capacity,
      sourceKey: source.key, maskKey: supportsMask && op.imageEncoding !== 'url' ? mask.key : undefined });
  }
  const masked = candidates.filter(candidate => candidate.maskKey);
  const viable = masked.length ? masked : candidates;
  if (viable.length > 1) throw new Error('有多个图生图模式可用，请在图片节点选择要使用的模式。');
  return viable[0] ?? { capacity: 0 };
}

export function expressionInputForNode(anchorId: string, selectedConfig?: ImageEditNodeData['modelConfig']) {
  const anchor = useCanvasStore.getState().nodes.find(node => node.id === anchorId);
  const data = isImageEditNode(anchor) ? anchor.data : undefined;
  const entry = buildImageModelCatalog({ customProviders: getChannelCatalogProviders(),
    dreaminaStatus: useSettingsStore.getState().dreaminaStatus }).find(row => row.usable);
  const config = selectedConfig ?? data?.modelConfig ?? (entry && { entryId: entry.id, ratio: 'auto', extraParams: {} });
  const native = config && resolveNativeChannelModel(config.entryId);
  let inputs: EditInputs;
  if (native) inputs = emotionModeInputs(native.profile, native.model, selectedConfig && selectedConfig.entryId !== data?.modelConfig?.entryId ? undefined : data?.channelModeId);
  else if (config?.entryId.startsWith('dreamina:')) inputs = {
    capacity: getDreaminaImageModelCapability('image2image', config.entryId.slice('dreamina:'.length))?.inputImages.max ?? 0,
  };
  else inputs = { capacity: 1 };
  if (inputs.capacity < 1) throw new Error('当前模式不能接收表情编辑所需的原图，请在图片节点选择支持参考图的编辑模式。');
  return { config, inputs };
}


