// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createJSONStorage } from 'zustand/middleware';
import { ChannelModelEditor } from './ChannelModelEditor';
import { supplierProfile, suppliers } from '@/features/channels/presets/suppliers';
import { copyModelConnection } from '@/features/channels/application/modelConnection';
import { createChannel, updateChannel } from '@/features/channels/application/channelService';
import { channelProfileSchema, type ChannelProfileV2 } from '@/features/channels/domain/profile';
import type { HttpRequest } from '@/features/channels/domain/template';
import { channelProviderId, projectChannelProviders, useChannelStore } from '@/features/channels/store/channelStore';
import { listModelModes } from '@/features/channels/application/modelModes';
import { channelJobFromRequest } from '@/features/channels/runtime/channelExecution';
import { TemplateAdapter } from '@/features/channels/runtime/templateAdapter';
import { mapImageChannelGenerationParameters, mapVideoChannelGenerationParameters } from '@/features/canvas/application/generation/channelParameters';
import { buildVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let memory: Map<string, string>;
beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  memory = new Map();
  useChannelStore.persist.setOptions({ storage: createJSONStorage(() => ({
    getItem: key => memory.get(key) ?? null, setItem: (key, value) => { memory.set(key, value); }, removeItem: key => { memory.delete(key); },
  })) });
  useChannelStore.setState({ channels: [], migratedLegacyIds: [] });
  await useChannelStore.persist.rehydrate();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Surface({ profile }: { profile: ChannelProfileV2 }) {
  const [draft, setDraft] = useState(profile);
  const [saved, setSaved] = useState(false);
  return <><ChannelModelEditor profile={draft} onChange={setDraft} focusedModelId={profile.models[0].id} />
    <button onClick={async () => { await updateChannel(profile.id, draft); setSaved(true); }}>保存配置</button>
    {saved && <span>配置已保存</span>}</>;
}

it('enables legacy model capabilities without discarding their shared parameters or old default mode ID', async () => {
  const profile = supplierProfile(suppliers.find(item => item.id === 'volcengine')!, 'ark');
  const model = profile.models.find(item => item.id.includes('seedream-5-5'))!;
  profile.models = [model]; profile.auth = { type: 'none' };
  await createChannel(profile);
  render(<Surface profile={profile} />);
  const controls = within(screen.getByRole('region', { name: '模型能力配置' }));
  expect(controls.getAllByRole('checkbox')).toHaveLength(2);
  fireEvent.click(controls.getAllByRole('checkbox')[1]);
  fireEvent.click(controls.getByRole('button', { name: '全选' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存配置' })); });
  const saved = useChannelStore.getState().channels[0].profile.models[0];
  expect(saved.params).toEqual(model.params);
  expect(saved.modes?.[0]).toMatchObject({ id: 'default', enabled: true, operation: 'image.generate' });
  const mapped = mapImageChannelGenerationParameters({ model: `custom:${channelProviderId(profile.id, 'image')}:${model.id}`,
    prompt: '编辑图片', size: '', aspectRatio: '', referenceImages: ['data:image/png;base64,YQ=='] });
  expect(mapped.channelModeId).toBe(saved.modes?.[1].id);
  expect(mapped.extraParams?.size).toBe('2K');
});

it.each(['image', 'video'] as const)('saves %s capability selections and enforces them from node parameters through HTTP submission', async media => {
  const profile = supplierProfile(suppliers.find(item => item.id === 'volcengine')!, 'ark');
  const model = profile.models.find(item => item.id.includes(media === 'image' ? 'seedream-5-5' : 'seedance-2-5'))!;
  profile.id = `enabled-${media}`;
  profile.auth = { type: 'none' };
  profile.models = [copyModelConnection(profile, model, model.id, profile)];
  const original = structuredClone(profile.models[0]);
  const disabledId = original.modes![1].id;
  await createChannel(profile);
  render(<Surface profile={profile} />);
  const controls = within(screen.getByRole('region', { name: '模型能力配置' }));
  fireEvent.click(controls.getByRole('checkbox', { name: original.modes![1].label }));
  expect(controls.getByRole('checkbox', { name: original.modes![0].label }).getAttribute('aria-checked')).toBe('true');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存配置' })); });
  expect(screen.getByText('配置已保存')).toBeTruthy();
  const persisted = memory.get('channels-v2-storage')!;
  useChannelStore.setState({ channels: [] });
  memory.set('channels-v2-storage', persisted);
  await useChannelStore.persist.rehydrate();
  let saved = useChannelStore.getState().channels[0].profile;
  expect(saved.models[0].modes![1]).toEqual({ ...original.modes![1], enabled: false });
  expect(listModelModes(saved.models[0]).some(entry => entry.mode.id === disabledId)).toBe(false);
  const catalogId = `custom:${channelProviderId(profile.id, media)}:${model.id}`;
  const map = media === 'image' ? mapImageChannelGenerationParameters : mapVideoChannelGenerationParameters;
  expect(() => map({ model: catalogId, prompt: '本地验证', size: '', aspectRatio: '', channelModeId: disabledId })).toThrow();
  expect(() => channelJobFromRequest(saved, model.id, { model: catalogId, prompt: '本地验证', size: '', aspect_ratio: '', channel_mode_id: disabledId }, media)).toThrow('停用');
  if (media === 'video') {
    const entry = buildVideoModelCatalog(projectChannelProviders(useChannelStore.getState().channels)).find(entry => entry.modelId === model.id)!;
    expect(entry.modes?.map(mode => mode.mode.id)).toEqual(listModelModes(saved.models[0]).map(mode => mode.mode.id));
  }
  fireEvent.click(controls.getByRole('button', { name: '全选' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存配置' })); });
  saved = useChannelStore.getState().channels[0].profile;
  expect(saved.models[0].modes).toEqual(original.modes!.map(mode => ({ ...mode, enabled: true })));
  const http = vi.fn(async (_request: HttpRequest) => ({ status: 200, headers: {}, bodyText: JSON.stringify(media === 'image'
    ? { data: [{ url: 'https://fixture.invalid/result.png' }] } : { id: 'local-task' }) }));
  const adapter = new TemplateAdapter({ profile: saved, apiKey: '', http,
    resolveRef: async (ref, encoding) => encoding === 'url' ? ref.path : 'data:image/png;base64,YQ==' });
  for (const mode of listModelModes(saved.models[0])) {
    const slots = Object.fromEntries(mode.slots.filter(slot => slot.min).map(slot => [slot.key,
      Array.from({ length: slot.min! }, (_, i) => `https://fixture.invalid/${slot.key}-${i}.${slot.kind === 'image' ? 'png' : slot.kind === 'video' ? 'mp4' : 'mp3'}`)]));
    const mapped = map({ model: catalogId, prompt: '本地验证', size: '', aspectRatio: '', channelModeId: mode.mode.id, referenceSlots: slots });
    const job = channelJobFromRequest(saved, model.id, { model: catalogId, prompt: mapped.prompt,
      size: mapped.size, aspect_ratio: mapped.aspectRatio ?? '', channel_mode_id: mapped.channelModeId, reference_slots: slots, extra_params: mapped.extraParams }, media);
    expect(job.modeId).toBe(mode.mode.id);
    if (media === 'image') expect(job.params.size).toBe('2K');
    const result = await adapter.submit(job);
    expect(result).toMatchObject({ state: media === 'image' ? 'done' : 'submitted' });
    expect(http.mock.lastCall?.[0]).toMatchObject({ method: 'POST', body: { mode: 'json', json: { model: model.id } } });
  }
  expect(http).toHaveBeenCalledTimes(original.modes!.length);
  const disabledProfile = { ...saved, models: [{ ...saved.models[0], modes: saved.models[0].modes!.map(mode => ({ ...mode, enabled: false })) }] };
  expect(channelProfileSchema.safeParse(disabledProfile).success).toBe(false);
});

it('keeps unchecked capability definitions in exports and hides a disabled output modality from the node catalog', () => {
  const profile = supplierProfile(suppliers.find(item => item.id === 'volcengine')!, 'ark');
  const image = profile.models.find(item => item.id.includes('seedream-5-5'))!;
  const video = profile.models.find(item => item.id.includes('seedance-2-5'))!;
  const mixed = copyModelConnection(profile, image, 'mixed', profile);
  mixed.modes = [...mixed.modes!.map(mode => ({ ...mode, enabled: false })), ...listModelModes(video).map(mode => ({ ...mode.mode, params: mode.params }))];
  profile.models = [mixed];
  const roundTrip = channelProfileSchema.parse(JSON.parse(JSON.stringify(profile)));
  expect(roundTrip.models[0].modes?.filter(mode => mode.enabled === false)).toHaveLength(2);
  const providers = projectChannelProviders([{ profile: roundTrip, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }]);
  expect(providers.map(provider => provider.mediaType)).toEqual(['video']);
  useChannelStore.setState({ channels: [{ profile: roundTrip, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
  expect(() => mapImageChannelGenerationParameters({ model: `custom:${channelProviderId(profile.id, 'image')}:mixed`,
    prompt: '历史节点', size: '', aspectRatio: '', channelModeId: mixed.modes![0].id })).toThrow('停用');
});
