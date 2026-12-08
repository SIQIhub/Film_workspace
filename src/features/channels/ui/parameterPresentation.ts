import type { ParamSpec } from '../domain/profile';

import { sameParameterValue } from '../domain/parameterValue';
import { pixelSizeChoices } from './sizeParameterPresentation';
export { sameParameterValue } from '../domain/parameterValue';

const friendlyLabels: Record<string, string> = { size: '画面尺寸', aspectRatio: '画面比例', aspect_ratio: '画面比例', ratio: '画面比例', webHook: '回调地址', shutProgress: '关闭进度推送', duration: '时长', seconds: '时长', n: '数量', count: '数量' };
export function parameterDisplayName(param: ParamSpec): string { return param.label === param.key ? friendlyLabels[param.key] ?? param.label : param.label; }
export function parameterIsAdvanced(param: ParamSpec): boolean { return param.group === 'advanced' || (!param.group && ['webHook', 'shutProgress'].includes(param.key)); }

function hasPixelSizeOverride(params: ParamSpec[]): boolean {
  return params.some(param => param.key === 'size' && param.type === 'text' && param.options?.some(option => option.value === 'auto'))
    && params.some(param => param.key === 'area' && param.type === 'enum')
    && params.some(param => param.key === 'aspect_ratio' && param.type === 'enum');
}

export function inactiveFrameParameter(params: ParamSpec[], values: Record<string, unknown>, key: string): boolean {
  if (!hasPixelSizeOverride(params)) return false;
  const size = values.size ?? params.find(param => param.key === 'size')?.default;
  return size && size !== 'auto' ? key === 'area' || key === 'aspect_ratio' : key === 'size';
}

export function updateParameterValue(params: ParamSpec[], values: Record<string, unknown>, key: string, value: unknown) {
  const updated = { ...values };
  if (value === undefined) delete updated[key];
  else updated[key] = value;
  if (key === 'format' && params.some(param => param.key === 'sample_rate') && params.some(param => param.key === 'pitch_rate')) updated.sample_rate = 'auto';
  if ((key === 'area' || key === 'aspect_ratio') && hasPixelSizeOverride(params)) updated.size = 'auto';
  return updated;
}

export function parameterLabel(param: ParamSpec, value: unknown): string {
  if (param.sizeDisplay === 'ratio-resolution') {
    const index = param.options?.findIndex(option => sameParameterValue(option.value, value));
    const size = pixelSizeChoices(param).find(choice => choice.index === index);
    if (size) return `${size.ratio} · ${size.resolution}`;
  }
  const option = param.options?.find((item) => sameParameterValue(item.value, value));
  if (option) return option.label;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Slider stops always refer to declared values, including sparse numeric choices. */
export function numericParameterOptions(param: ParamSpec): number[] | null {
  if (param.type !== 'enum' || !param.options || param.options.length < (param.display === 'slider' ? 2 : 6)) return null;
  const values = param.options.map((option) => typeof option.value === 'number' ? option.value
    : typeof option.value === 'string' && /^\d+(\.\d+)?$/.test(option.value) ? Number(option.value) : NaN);
  if (values.some((value) => !Number.isFinite(value))) return null;
  return values.every((value, index) => index === 0 || value > values[index - 1]) ? values : null;
}

export function parameterSummary(params: ParamSpec[], values: Record<string, unknown>): string[] {
  return params.filter((param) => param.display !== 'hidden' && !inactiveFrameParameter(params, values, param.key)
    && ['ratio', 'aspect_ratio', 'aspectRatio', 'size', 'resolution', 'area', 'duration', 'seconds', 'n', 'count'].includes(param.key))
    .map((param) => parameterLabel(param, values[param.key] ?? param.default)).filter(Boolean);
}

export function audioParameterOptions(param: ParamSpec, params: ParamSpec[], values: Record<string, unknown>): ParamSpec {
  if (param.key !== 'sample_rate' || !params.some(item => item.key === 'pitch_rate')) return param;
  const format = values.format ?? params.find(item => item.key === 'format')?.default;
  return { ...param, options: param.options?.filter(option => option.value === 'auto' || (format === 'ogg_opus' ? option.value === 48000 : format === 'mp3' ? option.value !== 40000 : true)) };
}
