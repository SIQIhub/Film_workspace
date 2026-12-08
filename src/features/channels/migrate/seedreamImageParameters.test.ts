import { describe, expect, it } from 'vitest';
import { supplierProfile, suppliers } from '../presets/suppliers';
import { seedreamImageSize } from '../presets/seedreamImageSize';
import { upgradeSeedreamImageParameters } from './seedreamImageParameters';
import { previewChannel } from '../application/channelService';
import type { ChannelProfileV2, OperationKind } from '../domain/profile';

function formerProfile(supplier: 'volcengine' | 'byteplus') {
  const profile = supplierProfile(suppliers.find(s => s.id === supplier)!, supplier === 'volcengine' ? 'ark' : 'api');
  for (const kind of ['image.generate', 'image.edit'] as const) {
    const op = profile.operations[kind]!;
    op.template = { model: '{{model}}', prompt: '{{prompt}}', image: '{{images}}', size: '{{param.size}}', response_format: 'url' };
  }
  for (const model of profile.models.filter(model => model.id.includes('-seedream-'))) {
    model.params = model.params.filter(param => param.key !== 'watermark');
  }
  return profile;
}

function imageRequest(profile: ChannelProfileV2, modelId: string, operation: OperationKind, modeId?: string, watermark?: boolean) {
  return previewChannel(profile, { jobId: 'test', channelId: profile.id, modelId, operation, modeId, prompt: 'test', refs: [],
    params: watermark === undefined ? {} : { watermark }, count: 1 }).body;
}

describe('stored Seedream watermark defaults', () => {
  it.each(['volcengine', 'byteplus'] as const)('defaults existing %s generation and edit requests to false, honoring explicit true', supplier => {
    const profile = formerProfile(supplier);
    const repaired = upgradeSeedreamImageParameters(profile);
    for (const model of profile.models.filter(model => model.id.includes('-seedream-'))) {
      for (const op of ['image.generate', 'image.edit'] as const) {
        expect(imageRequest(repaired, model.id, op)).toMatchObject({ json: { watermark: false } });
        expect(imageRequest(repaired, model.id, op, undefined, true)).toMatchObject({ json: { watermark: true } });
      }
    }
    expect(upgradeSeedreamImageParameters(repaired)).toBe(repaired);
  });
  it('repairs a copied mode locally, keeps explicit and custom requests and leaves other models alone', () => {
    const profile = formerProfile('volcengine');
    const model = profile.models.find(model => model.id.includes('-seedream-'))!;
    const op = profile.operations['image.edit']!;
    const template = { model: '{{model}}', prompt: '{{prompt}}' };
    model.modes = [
      { id: 'inherited', label: 'Inherited', operation: 'image.generate' },
      { id: 'copied', label: 'Copied', operation: 'image.edit', endpoint: structuredClone(op) },
      { id: 'chosen', label: 'Chosen', operation: 'image.edit', endpoint: structuredClone(op), params: [
        { key: 'watermark', label: 'Custom', type: 'boolean', default: true }] },
      { id: 'explicit', label: 'Explicit', operation: 'image.edit', endpoint: { ...op, template: { ...template, watermark: true } } },
      { id: 'custom', label: 'Custom', operation: 'image.edit', endpoint: { ...op, template } },
    ];
    const other = { id: 'other-model', operations: ['image.generate' as const], params: [seedreamImageSize] };
    profile.models = [model, other];
    const repaired = upgradeSeedreamImageParameters(profile);
    expect(imageRequest(repaired, model.id, 'image.generate', 'inherited')).toMatchObject({ json: { watermark: false } });
    expect(imageRequest(repaired, model.id, 'image.edit', 'copied')).toMatchObject({ json: { watermark: false } });
    expect(imageRequest(repaired, model.id, 'image.edit', 'chosen')).toMatchObject({ json: { watermark: true } });
    expect(repaired.models[0].modes!.slice(3)).toEqual(model.modes.slice(3));
    expect(repaired.models[1]).toBe(other);
    expect(imageRequest(repaired, other.id, 'image.generate')).not.toHaveProperty('json.watermark');
    expect(upgradeSeedreamImageParameters(repaired)).toBe(repaired);
    profile.connection = { vendor: 'custom' };
    expect(upgradeSeedreamImageParameters(profile)).toBe(profile);
  });
  it('keeps implicit models and reference routing when a different legacy model also uses the same route', () => {
    const profile = formerProfile('volcengine');
    const model = profile.models.find(model => model.id.includes('-seedream-'))!;
    const custom = { ...model, id: 'custom-image' };
    profile.models = [model, custom];
    const repaired = upgradeSeedreamImageParameters(profile);
    expect(repaired.models[0].modes).toBeUndefined();
    expect(repaired.models[1]).toBe(custom);
    expect(repaired.operations).toBe(profile.operations);
    for (const op of ['image.generate', 'image.edit'] as const) {
      expect(imageRequest(repaired, model.id, op)).toMatchObject({ json: { watermark: false } });
      expect(imageRequest(repaired, model.id, op, undefined, true)).toMatchObject({ json: { watermark: true } });
      expect(imageRequest(repaired, custom.id, op)).not.toHaveProperty('json.watermark');
    }
    expect(upgradeSeedreamImageParameters(repaired)).toBe(repaired);
  });
});

describe('Seedream declared dimensions', () => {
  it('upgrades old tier-only schemas without changing saved defaults, model ids or custom contracts', () => {
    const profile = supplierProfile(suppliers.find(s => s.id === 'volcengine')!, 'ark');
    const model = profile.models.find(m => m.id === 'doubao-seedream-5-5-261028')!;
    model.params = [{ key: 'size', label: '分辨率', type: 'enum', default: '1.5K', options: ['1K', '1.5K', '2K'].map(value => ({ label: value, value })) }];
    const repaired = upgradeSeedreamImageParameters(profile);
    expect(repaired.models.find(m => m.id === model.id)?.params[0]).toMatchObject({ default: '1.5K', sizeDisplay: 'ratio-resolution', options: seedreamImageSize.options });
    expect(model.params[0].options).toHaveLength(3);
    expect(upgradeSeedreamImageParameters(repaired)).toBe(repaired);
    expect(upgradeSeedreamImageParameters({ ...profile, baseUrl: 'https://custom.invalid' }).models).toBe(profile.models);
    model.params[0].options!.push({ label: 'Custom', value: '3072x2048' });
    expect(upgradeSeedreamImageParameters(profile)).toBe(profile);
  });
  it('repairs bound mode overrides and preserves custom route schemas', () => {
    const profile = supplierProfile(suppliers.find(s => s.id === 'volcengine')!, 'ark');
    const model = profile.models.find(m => m.id === 'doubao-seedream-5-5-261028')!;
    const param = { key: 'size', label: '分辨率', type: 'enum' as const, default: '2K', options: ['1K', '1.5K', '2K'].map(value => ({ label: value, value })) };
    model.modes = [{ id: 'edit', label: 'Edit', operation: 'image.edit', endpoint: structuredClone(profile.operations['image.edit']!), params: [param] }];
    const repaired = upgradeSeedreamImageParameters(profile).models.find(m => m.id === model.id)!;
    expect(repaired.modes![0].params![0].options).toHaveLength(27);
    model.modes[0].endpoint!.template = { dimensions: '{{param.size}}' };
    expect(upgradeSeedreamImageParameters(profile)).toBe(profile);
  });
  it('sends exact declared pixels for both image operations, preserving automatic tiers', () => {
    const profile = supplierProfile(suppliers.find(s => s.id === 'volcengine')!, 'ark');
    for (const size of ['2K', '2816x1584', '1584x2816']) for (const operation of ['image.generate', 'image.edit'] as const) {
      const preview = previewChannel(profile, { jobId: 'test', channelId: profile.id, modelId: 'doubao-seedream-5-5-261028', operation, prompt: 'test', refs: [], params: { size }, count: 1 });
      expect(preview.body).toMatchObject({ mode: 'json', json: { size } });
    }
    expect(seedreamImageSize.options).toHaveLength(27);
  });
});
