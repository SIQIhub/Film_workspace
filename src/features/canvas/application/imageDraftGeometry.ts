import { RATIO_PARAM_KEYS, SIZE_PARAM_KEYS, type ParamSpec } from '@/features/channels/domain/profile';
import { aspectRatioFromPixelSize } from '../domain/generationConfiguration';
import { IMAGE_CREATIVE_PRESETS } from './imageCreativePresets';
import { nearestSupportedRatio } from './imageRequestGeometry';

export function preferredDraftRatio(presetId: string | undefined, referenceRatio?: string): string | undefined {
  const preset = IMAGE_CREATIVE_PRESETS.find(item => item.id === presetId);
  return preset && preset.ratio !== 'original' ? preset.ratio : referenceRatio;
}

/** Both the visible controls and the submitted payload use the provider's declared ratio/size choices. */
export function applyDraftRatio(specs: ParamSpec[], effective: Record<string, unknown>, explicit: Record<string, unknown>, ratio?: string) {
  if (!ratio) return effective;
  const candidates = specs.filter(spec => RATIO_PARAM_KEYS.includes(spec.key) || SIZE_PARAM_KEYS.includes(spec.key));
  const manualFraming = candidates.some(spec => {
    const user = explicit[spec.key];
    if (!user || user === 'auto') return false;
    return RATIO_PARAM_KEYS.includes(spec.key) || Boolean(aspectRatioFromPixelSize(user)) || spec.options?.some(option => option.value === user && option.size);
  });
  if (manualFraming) return effective;
  for (const spec of candidates.filter(item => RATIO_PARAM_KEYS.includes(item.key))) {
    const values = spec.options?.flatMap(option => typeof option.value === 'string' ? [option.value] : []) ?? [];
    const best = nearestSupportedRatio(ratio, values);
    if (best || (spec.type === 'text' && /^\d+:\d+$/.test(ratio))) return { ...effective, [spec.key]: best ?? ratio };
  }
  for (const spec of candidates) {
    const options = (spec.options ?? []).map(option => ({ ...option, ratio: option.size?.ratio ?? aspectRatioFromPixelSize(option.value) }));
    const best = nearestSupportedRatio(ratio, options.flatMap(option => option.ratio ? [option.ratio] : []));
    if (!best) continue;
    const current = options.find(option => option.value === effective[spec.key]);
    const option = options.find(option => option.ratio === best && option.size?.resolution === current?.size?.resolution) ?? options.find(option => option.ratio === best);
    if (option) return { ...effective, [spec.key]: option.value };
  }
  return effective;
}
