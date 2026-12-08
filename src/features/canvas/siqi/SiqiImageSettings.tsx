import type { ReactNode } from 'react';
import { RATIO_PARAM_KEYS, SIZE_PARAM_KEYS, type ParamSpec } from '@/features/channels/domain/profile';
import { inactiveFrameParameter, parameterDisplayName, parameterSummary, sameParameterValue, updateParameterValue } from '@/features/channels/ui/parameterPresentation';
import { CanvasSettingsPopover } from './canvas-settings-popover';
import { ImageParameterField, type ImageParameter, type ImageParameterValue } from './image-parameter-fields';
import { ImageSettingsTheme } from './image-settings-theme';
import { canvasThemes, useActiveTheme } from './siqi-theme';
import { pixelSizeChoices, sizeChoiceIndex } from '@/features/channels/ui/sizeParameterPresentation';

function sectionFor(param: ParamSpec) {
  if (RATIO_PARAM_KEYS.includes(param.key)) return '宽高比';
  if (param.key === 'n' || param.key === 'count') return '生成张数';
  if (param.key === 'area' || param.key === 'imageResolution') return '分辨率';
  if (!param.sizeDisplay && !SIZE_PARAM_KEYS.includes(param.key)) return '其他';
  if (param.sizeDisplay || pixelSizeChoices(param).length) return '指定尺寸';
  if (param.key === 'size') {
    if (param.options?.some(option => typeof option.value === 'string' && /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(option.value))) return '宽高比';
    if (param.type !== 'enum' || !param.options?.some(option => /^\d+(\.\d+)?[kp]$/i.test(String(option.value)))) return '指定尺寸';
  }
  return '分辨率';
}

/** Keep provider keys and values intact; SIQI owns only the controls that edit them. */
export function imageParameterControls(params: ParamSpec[], values: Record<string, unknown>, explicitValues = values) {
  const fields: ImageParameter[] = [];
  const selected: Record<string, ImageParameterValue | undefined> = {};
  const indexed = new Set<string>();
  for (const param of params) {
    if (param.display === 'hidden') continue;
    const options = param.options ?? [];
    // Source controls use primitive values. Index complex or string-colliding enums losslessly.
    const useIndexes = param.type === 'enum' && (options.some(option => option.value === null || typeof option.value === 'object')
      || new Set(options.map(option => typeof option.value)).size > 1
      || new Set(options.map(option => String(option.value))).size !== options.length);
    if (useIndexes) indexed.add(param.key);
    const encode = (value: unknown): ImageParameterValue | undefined => {
      if (param.type === 'text') return value === undefined ? undefined : String(value);
      if (useIndexes) {
        const index = options.findIndex(option => sameParameterValue(option.value, value));
        return index < 0 ? undefined : String(index);
      }
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
    };
    const optionValues = options.map((option, index) => useIndexes ? String(index) : encode(option.value)).filter((value): value is ImageParameterValue => value !== undefined);
    const current = inactiveFrameParameter(params, values, param.key) ? undefined : values[param.key] === undefined ? param.default : values[param.key];
    fields.push({
      name: param.key, label: parameterDisplayName(param),
      type: param.type === 'number' || (!useIndexes && param.type === 'enum' && typeof options[0]?.value === 'number') ? 'number'
        : param.type === 'boolean' || (!useIndexes && param.type === 'enum' && typeof options[0]?.value === 'boolean') ? 'boolean' : 'string',
      values: param.type === 'enum' ? optionValues : undefined,
      suggestions: param.type === 'text' ? optionValues : undefined,
      optionLabels: Object.fromEntries(options.map((option, index) => {
        const label = option.size && typeof option.value === 'string' && /^\d+[x×*]\d+$/i.test(option.value) && !/\d\s*[x×*]\s*\d/i.test(option.label)
          ? `${option.value} · ${option.label}` : option.label;
        return [String(useIndexes ? index : option.value), label];
      })),
      min: param.min, max: param.max, step: param.step, default: encode(param.default), required: param.required,
      description: param.description, encoding: !useIndexes && ['ratio', 'aspectRatio', 'aspect_ratio'].includes(param.key) ? 'ratio' : undefined,
      count: ['n', 'count'].includes(param.key) && param.type === 'number' && param.min === 1 && Number.isInteger(param.max) && param.step === 1,
      resettable: Object.hasOwn(explicitValues, param.key),
    });
    selected[param.key] = encode(current);
  }
  return {
    fields, values: selected,
    update(key: string, value: ImageParameterValue | undefined) {
      const param = params.find(item => item.key === key);
      const decoded = indexed.has(key) && value !== undefined ? param?.options?.[Number(value)]?.value : value;
      return updateParameterValue(params, values, key, decoded);
    },
  };
}

export type ImageBatchSetting = { count: number; choices: readonly number[]; setCount(count: number): void };

export function SiqiImageSettings({ params, values, explicitValues, summary, batch, onChange }: {
  params: ParamSpec[];
  values: Record<string, unknown>;
  explicitValues?: Record<string, unknown>;
  summary?: string;
  batch?: ImageBatchSetting;
  onChange(values: Record<string, unknown>, changedKey: string): void;
}) {
  const controls = imageParameterControls(params, values, explicitValues);
  const theme = canvasThemes[useActiveTheme()];
  if (!controls.fields.length && !batch) return null;
  const sections: Record<ReturnType<typeof sectionFor>, ReactNode[]> = { '分辨率': [], '宽高比': [], '指定尺寸': [], '生成张数': [], '其他': [] };
  const visible = params.filter(param => param.display !== 'hidden');
  const declaredSections = new Set(visible.map(sectionFor));
  for (const [i, field] of controls.fields.entries()) {
    const spec = visible[i];
    const section = sectionFor(spec);
    const effective = values[spec.key] === undefined ? spec.default : values[spec.key];
    const write = (value: ImageParameterValue | undefined) => onChange(controls.update(spec.key, value), spec.key);
    if (section === '指定尺寸') {
      // A single API size may encode both axes. Always write the exact declared option.
      const choices = pixelSizeChoices(spec);
      const index = sizeChoiceIndex(spec, effective);
      const selected = choices.find(choice => choice.index === index);
      const autoIndex = spec.options?.findIndex(option => option.value === 'auto') ?? -1;
      for (const axis of ['resolution', 'ratio'] as const) {
        const label = axis === 'resolution' ? '分辨率' : '宽高比';
        if (!choices.length || declaredSections.has(label)) continue;
        const options = [...new Set(choices.map(choice => choice[axis]))];
        if (axis === 'ratio' && autoIndex >= 0 && !options.includes('auto')) options.unshift('auto');
        const other = axis === 'resolution' ? 'ratio' : 'resolution';
        sections[label].push(<ImageParameterField key={`${spec.key}-${axis}`}
          field={{ name: axis, label, type: 'string', values: options, required: true, encoding: axis === 'ratio' ? 'ratio' : undefined }}
          value={selected?.[axis] ?? (axis === 'ratio' && index >= 0 && index === autoIndex ? 'auto' : undefined)}
          onChange={value => {
            const matches = choices.filter(choice => choice[axis] === value);
            const next = matches.find(choice => choice[other] === selected?.[other]) ?? matches[0];
            const target = next?.index ?? (axis === 'ratio' && value === 'auto' ? autoIndex : -1);
            if (target >= 0) write(field.values?.[target]);
          }} />);
      }
    }
    sections[section].push(<ImageParameterField key={spec.key} field={{ ...field,
      label: section === '其他' ? field.label : section,
      encoding: section === '指定尺寸' ? 'pixels' : section === '宽高比' ? 'ratio' : field.encoding }}
      value={section === '指定尺寸' && !field.resettable && sameParameterValue(effective, spec.default) ? undefined : controls.values[spec.key]}
      onChange={write} />);
  }
  if (batch) sections['生成张数'].push(<ImageParameterField key="node-batch"
    field={{ name: 'batch', label: '生成张数', type: 'integer', min: 1, max: Math.max(1, ...batch.choices), step: 1, count: true }}
    value={batch.count} onChange={value => { if (typeof value === 'number' && batch.choices.includes(value)) batch.setCount(value); }} />);
  const caption = [summary ?? parameterSummary(params, values).join(' · '), batch?.count].filter(value => value !== undefined && value !== '').join(' · ') || '图像设置';
  return <CanvasSettingsPopover label="图像设置" summary={caption} width={420}>
    <ImageSettingsTheme theme={theme}><div className="space-y-3">
      <div className="mb-3 text-base font-semibold">图像设置</div>
      {Object.values(sections)}
    </div></ImageSettingsTheme>
  </CanvasSettingsPopover>;
}
