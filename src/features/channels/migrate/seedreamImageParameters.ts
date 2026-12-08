import type { ChannelProfileV2, OperationSpec, ParamSpec } from '../domain/profile';
import { bindSeedreamWatermark, seedreamModel } from '../domain/seedreamImage';
import { seedreamImageSize, seedreamImageWatermark } from '../presets/seedreamImageSize';

function withWatermark(params: ParamSpec[]) {
  return params.some(param => param.key === 'watermark') ? params : [...params, { ...seedreamImageWatermark }];
}

/** Repair legacy built-in requests and tier-only sizes without replacing saved choices. */
export function upgradeSeedreamImageParameters(profile: ChannelProfileV2): ChannelProfileV2 {
  let host: string;
  try { host = new URL(profile.baseUrl).hostname; } catch { return profile; }
  if (!['ark.cn-beijing.volces.com', 'ark.ap-southeast.bytepluses.com'].includes(host)) return profile;
  const operations = { ...profile.operations };
  let changedOperations = false;
  for (const kind of ['image.generate', 'image.edit'] as const) {
    const endpoint = bindSeedreamWatermark(profile, kind, operations[kind]);
    if (!endpoint) continue;
    const users = profile.models.filter(model => model.modes
      ? model.modes.some(mode => mode.operation === kind && !mode.endpoint) : model.operations.includes(kind));
    if (users.length && users.every(model => seedreamModel.test(model.id))) {
      operations[kind] = endpoint;
      changedOperations = true;
    }
  }
  const compatible = (op?: OperationSpec) => op?.method === 'POST' && op.body === 'json'
    && /\/images\/generations$/.test(op.path) && op.template && typeof op.template === 'object'
    && !Array.isArray(op.template) && op.template.size === '{{param.size}}';
  const upgrade = (param: ParamSpec): ParamSpec => param.key === 'size' && param.type === 'enum'
    && !param.sizeDisplay && param.options?.length === 3 && param.options.every(option => !option.size)
    && ['1K', '1.5K', '2K'].every(value => param.options?.some(option => option.value === value))
    ? { ...param, label: param.label === '分辨率' ? seedreamImageSize.label : param.label,
      sizeDisplay: seedreamImageSize.sizeDisplay, options: structuredClone(seedreamImageSize.options) } : param;
  const models = profile.models.map(model => {
    if (!seedreamModel.test(model.id)) return model;
    const routes = model.modes?.map(mode => mode.endpoint ?? profile.operations[mode.operation])
      ?? model.operations.map(operation => profile.operations[operation]);
    let params = routes.length && routes.every(compatible) ? model.params.map(upgrade) : model.params;
    if (!model.modes && model.operations.some(kind => bindSeedreamWatermark(profile, kind, profile.operations[kind]))) params = withWatermark(params);
    const modes = model.modes?.map(mode => {
      const route = mode.endpoint ?? profile.operations[mode.operation];
      let next = mode.params && compatible(route) ? mode.params.map(upgrade) : mode.params;
      const replacement = bindSeedreamWatermark(profile, mode.operation, route);
      if (replacement && !params.some(param => param.key === 'watermark')) next = withWatermark(next ?? []);
      const endpoint = replacement && (mode.endpoint || operations[mode.operation] === route) ? replacement : undefined;
      return endpoint || next?.some((param, i) => param !== mode.params?.[i])
        ? { ...mode, ...(endpoint && { endpoint }), ...(next && { params: next }) } : mode;
    });
    return params.some((param, i) => param !== model.params[i]) || modes?.some((mode, i) => mode !== model.modes![i])
      ? { ...model, params, ...(modes ? { modes } : {}) } : model;
  });
  return changedOperations || models.some((model, i) => model !== profile.models[i])
    ? { ...profile, models, operations: changedOperations ? operations : profile.operations } : profile;
}
