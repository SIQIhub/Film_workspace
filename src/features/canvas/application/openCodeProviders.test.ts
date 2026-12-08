import { afterEach, expect, it, vi } from 'vitest';
import { copyModelConnection } from '@/features/channels/application/modelConnection';
import { miniMaxMPlanProfile } from '@/features/channels/presets/miniMaxMPlan';
import { projectChannelProviders, useChannelStore } from '@/features/channels/store/channelStore';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import { buildChatModelCatalog } from './chatModelCatalog';
import { buildOpenCodeProviderSyncCatalog, canUseOpenCodeProvider } from './openCodeProviders';
import { openAIStandardProfile, openAiSolId, upgradeOfficialOpenAiSol } from '@/features/channels/presets/openai';
import { modelContractFor } from '@/features/channels/application/supplierCatalog';
import { adaptChannelChatPayload } from '@/features/channels/runtime/channelChatPayload';
import { validateProfile } from '@/features/channels/domain/profile';

afterEach(() => vi.restoreAllMocks());

function configuredChatModels(profile: ChannelProfileV2) {
  const record = { profile, origin: 'native' as const, migrationIssues: [], createdAt: 1, updatedAt: 1 };
  vi.spyOn(useChannelStore, 'getState').mockReturnValue({ ...useChannelStore.getState(), channels: [record] });
  return buildChatModelCatalog(projectChannelProviders([record]));
}

it('upgrades only the unmodified official model and sends its tools and explicit reasoning to Responses', () => {
  const profile = structuredClone(openAIStandardProfile);
  profile.connection = { vendor: 'openai', service: 'api' };
  const legacy = copyModelConnection(profile, profile.models[0], openAiSolId, profile);
  legacy.modes![0].label = '文本对话';
  const fresh = modelContractFor(profile, openAiSolId)!.model;
  expect(fresh.modes![0].endpoint!.path).toBe('/v1/responses');
  profile.models.push(legacy);
  const upgraded = upgradeOfficialOpenAiSol(profile);
  expect(validateProfile(upgraded)).toEqual([]);
  expect(upgradeOfficialOpenAiSol(upgraded)).toBe(upgraded);
  expect(upgraded.models[0]).toBe(profile.models[0]);
  const fixed = upgraded.models.at(-1)!;
  fixed.params.find(p => p.key === 'reasoning_effort')!.default = 'low';
  const [other, selected] = configuredChatModels(upgraded);
  expect(other.agentProtocol).toBe('openai-chat-completions');
  expect(selected).toMatchObject({ modelId: openAiSolId, supportsTools: true, agentProtocol: 'openai-responses' });
  const synced = buildOpenCodeProviderSyncCatalog(selected).providers[0];
  expect(synced).toMatchObject({id: profile.id, package: '@ai-sdk/openai', baseUrl: 'https://api.openai.com/v1', models: [{ id: openAiSolId, reasoningEffort: 'low' }]});
  expect(adaptChannelChatPayload(upgraded, { messages: [{ role: 'user', content: 'test' }], reasoning_effort: 'high',
    tools: [{ type: 'function', function: { name: 'query', parameters: {} } }] }, openAiSolId))
    .toMatchObject({ reasoning: {effort: 'high'}, tools: [{type: 'function', name: 'query'}] });
  const changed = (change: (p: ChannelProfileV2) => void) => { const p = structuredClone(profile); change(p); expect(upgradeOfficialOpenAiSol(p)).toBe(p); };
  changed(p => { p.baseUrl = 'https://relay.example'; });
  changed(p => { p.connection!.vendor = 'custom'; });
  changed(p => { p.operations.chat!.path = '/custom/chat/completions'; });
  changed(p => { p.models.at(-1)!.modes![0].endpoint!.path = '/custom/chat/completions'; });
  changed(p => { p.models.at(-1)!.params.find(k => k.key === 'reasoning_effort')!.default = 'high'; });
});

it('projects only configured Chat Completions reasoning effort', () => {
  const profile: ChannelProfileV2 = { version: 2, id: 'chat', name: 'Chat', auth: { type: 'none' }, baseUrl: 'http://localhost:9999',
    operations: { chat: { method: 'POST', path: '/v1/chat/completions', body: 'json',
      template: { messages: '{{messages}}', reasoning_effort: '{{param.reasoning_effort}}' }, response: { mode: 'sync', outputs: [] } } },
    models: [{ id: 'gpt-6.2-sol', operations: ['chat'], params: [{ key: 'reasoning_effort', type: 'text', label: '推理强度' }] }] };
  const [entry] = configuredChatModels(profile);
  const selected = () => buildOpenCodeProviderSyncCatalog(entry).providers[0].models[0];
  expect(selected().reasoningEffort).toBeUndefined();
  profile.models[0].params[0].default = 'high';
  expect(selected().reasoningEffort).toBe('high');
});

it('uses the selected MiniMax alias route and never attaches differently routed models to it', () => {
  const profile: ChannelProfileV2 = { ...miniMaxMPlanProfile, baseUrl: 'https://api.minimax.cn/v1', auth: { type: 'none' }, models: [] };
  const source = miniMaxMPlanProfile.models[0];
  const selected = copyModelConnection(miniMaxMPlanProfile, source, 'MiniMax-M2.7', profile);
  const sibling = copyModelConnection(miniMaxMPlanProfile, source, source.id, profile);
  sibling.modes![0].endpoint!.path = '/other/v1/chat/completions';
  profile.models = [sibling, selected];
  const [, model] = configuredChatModels(profile);
  expect(model.supportsTools).toBe(true);
  expect(canUseOpenCodeProvider(model)).toBe(true);
  expect(buildOpenCodeProviderSyncCatalog(model)).toMatchObject({ defaultModel: `${profile.id}/MiniMax-M2.7`, providers: [{
    baseUrl: 'https://api.minimax.cn/v1', package: '@ai-sdk/openai-compatible', models: [{ id: 'MiniMax-M2.7', modelId: 'MiniMax-M2.7' }],
  }] });
  expect(buildOpenCodeProviderSyncCatalog(model).providers[0].models).toHaveLength(1);
  selected.modes![0].endpoint!.path = '/v1/text/chatcompletion_v2';
  expect(canUseOpenCodeProvider(model)).toBe(false);
});
