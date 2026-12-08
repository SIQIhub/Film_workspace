import type { ChannelProfileV2, ModelSpec } from '../domain/profile';
import { copyModelConnection } from '../application/modelConnection';
import { openAICompatibleProfile, openAIStandardProfile } from './openai';
import { miniMaxMPlanProfile } from './miniMaxMPlan';
import { anthropicProfile } from './anthropic';
import { geminiNativeProfile } from './gemini';
import { ppioProfile } from './ppio';
import { grsaiProfile } from './grsai';
import { falProfile } from './fal';
import { genericAsyncProfile } from './genericAsync';
import { genericAudioProfile } from './audio';
import { mediaKitDepthProfile, mediaKitEnhanceProfile } from './volcengineMediaKit';
import { bytePlusSeedanceProfile, miniMaxChinaVideoProfile, miniMaxVideoProfile, viduVideoProfile, volcengineSeedanceProfile, wanVideoProfile } from './videoModels';
import { doubaoAudioProfile } from './volcengineAudio';
import { seedreamImageSize, seedreamImageWatermark } from './seedreamImageSize';

const listing: ChannelProfileV2['operations']['models.list'] = { method: 'GET', path: '/v1/models', body: 'none', response: { mode: 'sync', outputs: [] } };
function combine(base: ChannelProfileV2, others: ChannelProfileV2[]): ChannelProfileV2 {
  const result = structuredClone(base);
  const models = new Map<string, ModelSpec>();
  for (const profile of [base, ...others]) for (const model of profile.models) models.set(model.id, copyModelConnection(profile, model, model.id, result));
  result.models = [...models.values()];
  return result;
}
function withChat(base: ChannelProfileV2, prefix: string, modelIds: string[]): ChannelProfileV2 {
  const profile = structuredClone(base);
  profile.operations.chat = {
    ...structuredClone(openAIStandardProfile.operations.chat!), path: `${prefix}/chat/completions`,
    template: { model: '{{model}}', messages: '{{messages}}', tools: '{{tools}}', tool_choice: '{{toolChoice}}',
      stream: '{{param.stream}}', stream_options: '{{chatPayload.stream_options}}' },
  };
  profile.operations['models.list'] = { ...listing!, path: `${prefix}/models` };
  profile.models.push(...modelIds.map((id): ModelSpec => ({ id, operations: ['chat'],
    params: [{ key: 'stream', label: '流式输出', type: 'boolean', default: false }] })));
  return profile;
}
function arkInference(base: ChannelProfileV2, chatId: string, imagePrefix: 'doubao' | 'dola'): ChannelProfileV2 {
  const profile = withChat(base, '/api/v3', [chatId]);
  // Seedream generation and editing share a JSON endpoint; neither uses OpenAI multipart edits.
  const image = {
    method: 'POST' as const, path: '/api/v3/images/generations', body: 'json' as const, imageEncoding: 'data-url' as const,
    template: { model: '{{model}}', prompt: '{{prompt}}', image: '{{images}}', size: '{{param.size}}', response_format: 'url', watermark: '{{param.watermark}}' },
    response: { mode: 'sync' as const, outputs: [{ path: 'data[*].url', as: 'url' as const, kind: 'image' as const }] },
    errorPath: 'error.message',
  };
  profile.operations['image.generate'] = image;
  profile.operations['image.edit'] = structuredClone(image);
  profile.models.push(...['5-5-261028', '5-0-pro-260628', '5-0-flash-260915'].map((version): ModelSpec => ({
    id: `${imagePrefix}-seedream-${version}`, operations: ['image.generate', 'image.edit'], refs: { image: 10 },
    params: [structuredClone(seedreamImageSize), structuredClone(seedreamImageWatermark)],
  })));
  return profile;
}
const mediaKit = combine(mediaKitEnhanceProfile, [mediaKitDepthProfile]);
mediaKit.name = '火山引擎 · MediaKit';

export interface Supplier {
  id: string; name: string; group: '官方厂商' | '聚合平台' | '自定义渠道';
  services: { id: string; name: string; profile: ChannelProfileV2 }[];
  region?: string; plans?: { id: string; name: string }[];
}
const service = (profile: ChannelProfileV2, id = 'api', name = 'API') => ({ id, name, profile });
const miniMax = (international: boolean): Supplier => {
  const profile = combine(miniMaxMPlanProfile, [international ? miniMaxVideoProfile : miniMaxChinaVideoProfile]);
  profile.baseUrl = international ? 'https://api.minimax.io' : 'https://api.minimax.cn';
  profile.name = international ? 'MiniMax 国际' : 'MiniMax 国内';
  profile.docsUrl = international ? 'https://platform.minimax.io/docs/faq/models' : 'https://platform.minimax.cn/docs/faq/models';
  profile.models.push({ ...structuredClone(profile.models.find(model => model.id === 'MiniMax-M3.1-Flash')!), id: 'MiniMax-M3', label: 'MiniMax M3' });
  return { id: international ? 'minimax-international' : 'minimax-china', name: profile.name, group: '官方厂商',
    region: international ? 'international' : 'china', services: [service(profile)],
    plans: [{ id: 'payg', name: '按量付费' }, { id: 'm-plan-go', name: 'M Plan Go' }, { id: 'm-plan-explore', name: 'M Plan Explore' }, { id: 'm-plan-build', name: 'M Plan Build' }] };
};
const localProfile = (name: string, baseUrl: string): ChannelProfileV2 => ({
  version: 2, id: 'local-openai', name, baseUrl, auth: { type: 'none' }, models: [],
  operations: { chat: structuredClone(openAIStandardProfile.operations.chat!), 'models.list': listing },
});
const alibabaChatProfile = withChat({
  version: 2, id: 'alibaba-openai', name: '阿里云百炼 · 通用 API', baseUrl: 'https://dashscope.aliyuncs.com',
  auth: { type: 'bearer' }, operations: {}, models: [],
  docsUrl: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
  notes: ['默认北京通用 API；也可填写同地域业务空间域名。API Key、模型与地域必须一致。'],
}, '/compatible-mode/v1', ['qwen4-max']);
// The official Models API documents workspace hosts, not the legacy Beijing inference host.
delete alibabaChatProfile.operations['models.list'];

export const suppliers: Supplier[] = [
  { id: 'openai', name: 'OpenAI', group: '官方厂商', services: [service(openAIStandardProfile)] },
  { id: 'google', name: 'Google Gemini', group: '官方厂商', services: [service({ ...geminiNativeProfile, operations: { ...geminiNativeProfile.operations, 'models.list': { ...listing!, path: '/v1beta/models?pageSize=1000' } } })] },
  { id: 'anthropic', name: 'Anthropic', group: '官方厂商', services: [service({ ...anthropicProfile, operations: { ...anthropicProfile.operations, 'models.list': listing } })] },
  miniMax(false), miniMax(true),
  { id: 'volcengine', name: '火山引擎', group: '官方厂商', services: [
    service(arkInference(volcengineSeedanceProfile, 'doubao-seed-2-1-pro-260915', 'doubao'), 'ark', '方舟'),
    service(doubaoAudioProfile, 'doubao-voice', '豆包语音'), service(mediaKit, 'mediakit', 'MediaKit'),
  ] },
  { id: 'byteplus', name: 'BytePlus ModelArk', group: '官方厂商', services: [service(arkInference(bytePlusSeedanceProfile, 'dola-seed-2-1-turbo-260628', 'dola'))] },
  { id: 'alibaba', name: '阿里云百炼', group: '官方厂商', services: [
    service(alibabaChatProfile, 'openai', '通用 API'), service(wanVideoProfile, 'api', '万相 3.0（工作空间）'),
  ] },
  { id: 'vidu', name: 'Vidu', group: '官方厂商', services: [service(viduVideoProfile)] },
  { id: 'ppio', name: 'PPIO', group: '聚合平台', services: [service(withChat(ppioProfile, '/openai/v1', []))] },
  { id: 'grsai', name: 'GRSAI', group: '聚合平台', services: [service(grsaiProfile)] },
  { id: 'fal', name: 'fal', group: '聚合平台', services: [service(falProfile)] },
  { id: 'custom', name: '自定义渠道', group: '自定义渠道', services: [service(openAICompatibleProfile, 'openai', 'OpenAI 兼容'), service(genericAsyncProfile, 'async', '异步任务'), service(genericAudioProfile, 'audio', '音频 JSON')] },
  { id: 'local', name: '本地模型服务', group: '自定义渠道', services: [
    service(localProfile('Ollama', 'http://localhost:11434'), 'ollama', 'Ollama'),
    service(localProfile('LM Studio', 'http://localhost:1234'), 'lmstudio', 'LM Studio'),
    service(localProfile('vLLM', 'http://localhost:8000'), 'vllm', 'vLLM'),
    service(localProfile('本地 OpenAI 兼容', 'http://localhost:8000'), 'openai', 'OpenAI 兼容'),
  ] },
];

export function supplierProfile(supplier: Supplier, serviceId = supplier.services[0].id, plan?: string): ChannelProfileV2 {
  const selected = supplier.services.find(item => item.id === serviceId)!;
  const profile = structuredClone(selected.profile);
  profile.id = `${supplier.id}-${serviceId}-${plan ?? 'default'}`;
  profile.name = supplier.name + (supplier.services.length > 1 ? ` · ${selected.name}` : '');
  profile.connection = { vendor: supplier.id, service: serviceId, region: supplier.region, plan,
    ...(supplier.id === 'local' ? { local: true, runtime: serviceId as 'ollama' | 'lmstudio' | 'vllm' | 'openai' } : {}) };
  if (supplier.id.startsWith('minimax-') && plan?.startsWith('m-plan-')) {
    const included = new Set(miniMaxMPlanProfile.models.map(model => model.id));
    profile.models = profile.models.filter(model => included.has(model.id)
      && (plan !== 'm-plan-go' || model.id !== 'MiniMax-H3' && model.id !== 'MiniMax-H3-Image-Highspeed'));
  }
  if (serviceId === 'ollama') profile.operations['models.list'] = { ...listing!, path: '/api/tags' };
  if (serviceId === 'lmstudio') profile.operations['models.list'] = { ...listing!, path: '/api/v1/models' };
  if (supplier.id === 'ppio') profile.operations['models.list'] = { ...listing!, path: '/openai/v1/models' };
  return profile;
}
