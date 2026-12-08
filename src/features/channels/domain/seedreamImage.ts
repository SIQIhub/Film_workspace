import type { ChannelProfileV2, OperationKind, OperationSpec } from './profile';

export const seedreamModel = /^(?:doubao|dola)-seedream-(?:5-5-261028|5-0-pro-260628|5-0-flash-260915)$/;

/** Only the original Ark request omitted watermark. Leave explicit choices and custom templates intact. */
export function bindSeedreamWatermark(profile: ChannelProfileV2, kind: OperationKind, op?: OperationSpec): OperationSpec | undefined {
  if (kind !== 'image.generate' && kind !== 'image.edit') return;
  const body = op?.template;
  if (op?.method !== 'POST' || op.path !== '/api/v3/images/generations' || op.body !== 'json'
    || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 5
    || body.model !== '{{model}}' || body.prompt !== '{{prompt}}' || body.image !== '{{images}}'
    || body.size !== '{{param.size}}' || body.response_format !== 'url') return;
  const root = profile.baseUrl.replace(/\/+$/, '');
  const vendor = root === 'https://ark.cn-beijing.volces.com' ? 'volcengine'
    : root === 'https://ark.ap-southeast.bytepluses.com' ? 'byteplus' : undefined;
  if (!vendor || (profile.connection && profile.connection.vendor !== vendor)) return;
  return { ...op, template: { ...body, watermark: '{{param.watermark}}' } };
}
