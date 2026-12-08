import { isMiniMaxChinaApiRoot, isMiniMaxH3ImageModel } from '../domain/miniMax';
import { channelProfileSchema, type ChannelProfileV2, type ParamSpec } from '../domain/profile';
import { miniMaxMPlanProfile } from '../presets/miniMaxMPlan';

/** Upgrade only the former H3 size-text contract. A customized sibling mode keeps its own declaration. */
export function upgradeMiniMaxImageParameters(profile: ChannelProfileV2): ChannelProfileV2 {
  if (!isMiniMaxChinaApiRoot(profile.baseUrl) || profile.auth.type !== 'bearer' ||
      !profile.models.some((model) => isMiniMaxH3ImageModel(model.id))) return profile;
  // A stored profile may carry extensions or older shapes. Only migrate a contract the app understands.
  if (!channelProfileSchema.safeParse(profile).success) return profile;
  const models = profile.models.map((model) => {
    const preset = miniMaxMPlanProfile.models.find((item) => item.id === model.id && item.operations.includes('image.generate'));
    if (!preset || !Array.isArray(model.modes) || !model.modes.length) return model;
    const commonSize = model.params.find((param) => param.key === 'size');
    const presetSize = preset.params.find((param) => param.key === 'size');
    const framing = preset.params.filter((param) => param.key === 'area' || param.key === 'aspect_ratio');
    if (!presetSize?.options?.length || !framing.length) return model;
    const endpoints = model.modes.map((mode) => {
      const size = mode.params?.find((param) => param.key === 'size') ?? commonSize;
      if (size?.type !== 'text' || size.options || [...model.params, ...(mode.params ?? [])].some((param) =>
        framing.some((field) => field.key === param.key))) return;
      if (mode.operation !== 'image.generate' && mode.operation !== 'image.edit') return;
      const expected = miniMaxMPlanProfile.operations[mode.operation]!;
      const active = mode.endpoint ?? profile.operations[mode.operation];
      const body = active?.template;
      if (active?.method !== expected.method || active.path !== expected.path || active.body !== expected.body
          || !body || typeof body !== 'object' || Array.isArray(body) || body.model !== '{{model}}'
          || body.prompt !== '{{prompt}}' || body.size !== '{{param.size}}' || body.n !== '{{param.n}}'
          || 'area' in body || 'aspect_ratio' in body) return;
      return { ...active, template: { ...body, area: '{{param.area}}', aspect_ratio: '{{param.aspect_ratio}}' } };
    });
    if (!endpoints.some(Boolean)) return model;
    const common = endpoints.every(Boolean);
    const withSizes = (param: ParamSpec) => param.key === 'size' && param.type === 'text' && !param.options
      ? { ...param, label: param.label === '尺寸' ? presetSize.label : param.label, options: structuredClone(presetSize.options) } : param;
    const withFraming = (params: ParamSpec[]) => {
      const insertAt = params.findIndex((param) => param.key === 'size');
      const index = insertAt === -1 ? 0 : insertAt;
      return [...params.slice(0, index), ...structuredClone(framing), ...params.slice(index)];
    };
    const modes = model.modes.map((mode, i) => {
      if (!endpoints[i]) return mode;
      let params = mode.params?.map(withSizes);
      if (!common) {
        params = withFraming(params ?? []);
        if (!params.some((param) => param.key === 'size') && commonSize) params.push(withSizes(commonSize));
      }
      return { ...mode, endpoint: endpoints[i], ...(params && { params }) };
    });
    return { ...model, modes, params: common ? withFraming(model.params.map(withSizes)) : model.params };
  });
  return models.some((model, i) => model !== profile.models[i]) ? { ...profile, models } : profile;
}
