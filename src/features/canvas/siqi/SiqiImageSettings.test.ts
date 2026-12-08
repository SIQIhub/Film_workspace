import { describe, expect, it } from 'vitest';
import type { ParamSpec } from '@/features/channels/domain/profile';
import { resolveParamValue } from '@/features/channels/domain/template';
import { imageParameterControls } from './SiqiImageSettings';

describe('SIQI image parameter bridge', () => {
  it('preserves channel choices, custom sizes and the size override when editing resolution', () => {
    const params: ParamSpec[] = [
      { key: 'area', label: '分辨率', type: 'enum', options: [{ label: '4K', value: '4K' }, { label: '2K', value: '2K' }] },
      { key: 'aspect_ratio', label: '比例', type: 'enum', options: [{ label: '21:9', value: '21:9' }] },
      { key: 'size', label: '尺寸', type: 'text', options: [{ label: '自动', value: 'auto' }, { label: '4K宽屏', value: '5472x3072' }] },
      { key: 'n', label: '数量', type: 'number', min: 1, max: 10, step: 1, default: 1 },
      { key: 'internal', label: '隐藏', type: 'text', display: 'hidden' },
    ];
    const values = { area: '4K', aspect_ratio: '21:9', size: '5472x3072', n: 1, internal: 'retain' };
    const controls = imageParameterControls(params, values);
    expect(controls.values.area).toBeUndefined();
    expect(controls.fields.find(field => field.name === 'internal')).toBeUndefined();
    expect(controls.fields.find(field => field.name === 'size')).toMatchObject({ values: undefined, suggestions: ['auto', '5472x3072'] });
    expect(controls.fields.find(field => field.name === 'n')?.count).toBe(true);
    expect(controls.update('area', '2K')).toEqual({ ...values, area: '2K', size: 'auto' });
    const next = controls.update('size', '3104x2048');
    expect(resolveParamValue(params[2], next.size as string)).toBe('3104x2048');
    expect(controls.update('n', 3).n).toBe(3);
  });

  it('round-trips complex and colliding enum values without converting provider payload types', () => {
    const params: ParamSpec[] = [
      { key: 'format', label: '格式', type: 'enum', options: [{ label: '对象', value: { output: 'png' } }, { label: '空', value: null }] },
      { key: 'choice', label: '选项', type: 'enum', options: [{ label: '数字', value: 1 }, { label: '文本', value: '1' }] },
      { key: 'n', label: '数量', type: 'enum', options: [{ label: '1张', value: 1 }, { label: '4张', value: 4 }] },
    ];
    const controls = imageParameterControls(params, { format: { output: 'png' }, choice: '1', n: 4 });
    expect(controls.values).toEqual({ format: '0', choice: '1', n: 4 });
    expect(controls.fields[0].optionLabels).toEqual({ 0: '对象', 1: '空' });
    expect(controls.update('format', '0').format).toEqual({ output: 'png' });
    expect(controls.update('format', '1').format).toBeNull();
    expect(controls.update('choice', '0').choice).toBe(1);
    expect(controls.update('choice', '1').choice).toBe('1');
    expect(controls.fields[2].count).toBe(false);
    expect(controls.update('choice', undefined)).not.toHaveProperty('choice');
    expect(imageParameterControls(params, { format: null }).values.format).toBe('1');
  });

  it('keeps free numeric counts, text suggestions and explicit default resets', () => {
    const params: ParamSpec[] = [
      { key: 'n', label: '数量', type: 'number', min: 1, max: 4, default: 2 },
      { key: 'text', label: '文本建议', type: 'text', options: [{ label: '数字', value: 1 }, { label: '对象', value: { format: 'png' } }] },
      { key: 'enabled', label: '开关', type: 'boolean', default: false },
    ];
    const controls = imageParameterControls(params, { n: 1.5, enabled: false }, { enabled: false });
    expect(controls.fields[0].count).toBe(false);
    expect(controls.fields[0].resettable).toBe(false);
    expect(controls.fields[1].suggestions).toEqual(['1', '[object Object]']);
    expect(resolveParamValue(params[1], controls.update('text', '1').text as string)).toBe('1');
    expect(controls.fields[2].resettable).toBe(true);
    expect(controls.update('enabled', undefined)).not.toHaveProperty('enabled');
  });
});
