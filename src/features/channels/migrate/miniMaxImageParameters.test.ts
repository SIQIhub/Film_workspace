import { expect, it } from 'vitest';
import type { ChannelProfileV2, ModeSpec, ParamSpec } from '../domain/profile';
import { channelProfileSchema } from '../domain/profile';
import { resolveModelMode } from '../application/modelModes';
import { miniMaxMPlanProfile } from '../presets/miniMaxMPlan';
import { upgradeMiniMaxImageParameters } from './miniMaxImageParameters';
import { channelPersistenceStorage } from '../store/channelPersistence';
import { ensureChannelStoresHydrated, useChannelStore } from '../store/channelStore';

function savedChannel(): ChannelProfileV2 {
  const params: ParamSpec[] = [
    { key: 'size', label: '我的尺寸', type: 'text', default: '1800x1200' },
    { key: 'n', label: '数量', type: 'number', default: 2, max: 3 },
  ];
  const modes: ModeSpec[] = (['image.generate', 'image.edit'] as const).map((operation) => ({
    id: operation, label: operation, operation,
    endpoint: { ...structuredClone(miniMaxMPlanProfile.operations[operation]!),
      template: { model: '{{model}}', prompt: '{{prompt}}', size: '{{param.size}}', n: '{{param.n}}', response_format: 'url' } },
  }));
  return { version: 2, id: 'user-channel', name: 'OpenAI 兼容中转', baseUrl: 'https://api.minimax.cn/v1',
    auth: { type: 'bearer' }, operations: {}, models: [{ id: 'MiniMax-H3-Image', operations: ['image.generate', 'image.edit'], params, modes }] };
}

it('upgrades stored mode endpoints while preserving explicit pixel sizes and edited count limits', () => {
  const old = savedChannel();
  const next = upgradeMiniMaxImageParameters(old);
  expect(channelProfileSchema.safeParse(next).success).toBe(true);
  for (const mode of next.models[0].modes!) {
    const active = resolveModelMode(next.models[0], mode.id);
    expect(active.params.find((param) => param.key === 'size')).toMatchObject({ default: '1800x1200', label: '我的尺寸', options: expect.any(Array) });
    expect(active.params.find((param) => param.key === 'area')?.options?.map((option) => option.value)).toEqual(['1K', '2K', '4K']);
    expect(active.params.find((param) => param.key === 'n')).toEqual(old.models[0].params[1]);
    expect(active.operationSpec?.template).toMatchObject({ area: '{{param.area}}', aspect_ratio: '{{param.aspect_ratio}}' });
  }
  expect(upgradeMiniMaxImageParameters(next)).toBe(next);
  const relay = { ...old, baseUrl: 'https://other.example/v1' };
  expect(upgradeMiniMaxImageParameters(relay)).toBe(relay);
});

it('changes only the matching native mode in a profile with a custom edit endpoint', () => {
  const old = savedChannel();
  const edit = old.models[0].modes![1];
  edit.endpoint!.path = '/custom/edits';
  const next = upgradeMiniMaxImageParameters(old);
  expect(resolveModelMode(next.models[0], 'image.generate').params.some((param) => param.key === 'area')).toBe(true);
  expect(resolveModelMode(next.models[0], 'image.edit')).toEqual(resolveModelMode(old.models[0], 'image.edit'));
  expect(next.models[0].modes![1]).toBe(edit);
  expect(upgradeMiniMaxImageParameters(next)).toBe(next);
});

it('loads an existing v2 channel with the new parameter list and the original stored pixel default', async () => {
  await ensureChannelStoresHydrated();
  const profile = savedChannel();
  const record = { profile, origin: 'native', createdAt: 1, updatedAt: 2, migrationIssues: [] };
  channelPersistenceStorage.setItem('channels-v2-storage', JSON.stringify({ version: 2, state: { channels: [record], migratedLegacyIds: [] } }));
  try {
    await useChannelStore.persist.rehydrate();
    const hydrated = useChannelStore.getState().channels[0];
    expect(hydrated.updatedAt).toBe(2);
    expect(hydrated.profile.models[0].params.map((param) => param.key)).toEqual(['area', 'aspect_ratio', 'size', 'n']);
    expect(hydrated.profile.models[0].params[2].default).toBe('1800x1200');
  } finally {
    channelPersistenceStorage.removeItem('channels-v2-storage');
  }
});
