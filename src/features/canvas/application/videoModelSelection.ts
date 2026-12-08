import type { VideoCatalogEntry, VideoModelConfigValue } from './videoModelCatalog';
import type { ResolvedMode } from '@/features/channels/application/modelModes';
import { RATIO_PARAM_KEYS, SIZE_PARAM_KEYS } from '@/features/channels/domain/profile';
import { resolveParamValue } from '@/features/channels/domain/template';

export function coerceVideoConfigToMode(value: VideoModelConfigValue, mode: ResolvedMode): Partial<VideoModelConfigValue> {
  const next: Partial<VideoModelConfigValue> = {};
  for (const [field, keys] of [['duration', ['seconds', 'duration']], ['resolution', SIZE_PARAM_KEYS], ['aspectRatio', RATIO_PARAM_KEYS]] as const) {
    const parameterKeys: readonly string[] = keys;
    const param = mode.params.find(item => parameterKeys.includes(item.key));
    if (!param) continue;
    const scalar = (item: unknown) => typeof item === 'string' || typeof item === 'number' ? String(item) : undefined;
    const fallback = scalar(param.default) ?? scalar(param.options?.[0]?.value);
    const current = value[field];
    if (current !== undefined) {
      const candidate = param.options?.find(option => String(option.value) === current)?.value ?? (param.type === 'number' ? Number(current) : current);
      try { resolveParamValue(param, candidate); continue; } catch { /* A mode switch keeps only values accepted by the new declaration. */ }
    }
    if (fallback !== undefined) next[field] = fallback;
  }
  return next;
}

function defaultDuration(entry: VideoCatalogEntry): string {
  if (entry.providerId === 'agnes' && entry.supportedDurations.includes('5')) return '5';
  return entry.supportedDurations[0] ?? '4';
}

/** Switching models keeps every setting the new model also supports (channel lists start with the declared default). */
export function pickVideoModelConfig(entry: VideoCatalogEntry, current: VideoModelConfigValue | undefined): VideoModelConfigValue {
  const keep = (value: string | undefined, supported: string[], fallback: string) =>
    value && supported.includes(value) ? value : supported[0] ?? fallback;
  return {
    entryId: entry.id,
    duration: current?.duration && entry.supportedDurations.includes(current.duration) ? current.duration : defaultDuration(entry),
    resolution: keep(current?.resolution, entry.supportedResolutions, '1280x720'),
    aspectRatio: keep(current?.aspectRatio, entry.supportedAspectRatios, '16:9'),
    extraParams: { ...(entry.defaultExtraParams ?? {}) },
  };
}

