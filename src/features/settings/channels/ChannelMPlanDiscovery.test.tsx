// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { testChannelModels } from '@/features/channels/application/channelService';
import { suppliers, supplierProfile } from '@/features/channels/presets/suppliers';
import type { ModelCatalog } from '@/features/channels/domain/modelCatalog';
import { openAICompatibleProfile } from '@/features/channels/presets/openai';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import { ChannelTemplateConnection } from './ChannelTemplateConnection';
import { ChannelModelEditor } from './ChannelModelEditor';

vi.mock('@/features/channels/application/channelService', () => ({ testChannelModels: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

const imageId = 'MiniMax-H3-Image';
const voiceId = 'speech-2.8-hd';
const chatId = 'MiniMax-M3.1-Flash';
const miniMax = supplierProfile(suppliers.find(item => item.id === 'minimax-china')!, 'api', 'm-plan-build');
const directory: ModelCatalog = { entries: [chatId, imageId, voiceId].map(id => ({ id, modalities: [], lifecycle: 'active', access: 'listed', support: 'supported', sources: [] })), complete: true, readAt: '2026-11-28', scope: '', sources: [], warnings: [] };
const baseUrl = 'https://api.minimax.cn/v1';

function checkMediaContracts(profile: ChannelProfileV2) {
  const endpoint = (id: string, operation: string) =>
    profile.models.find((model) => model.id === id)?.modes?.find((mode) => mode.operation === operation)?.endpoint?.path;
  expect(endpoint(imageId, 'image.generate')).toBe('/v1/images/generations');
  expect(endpoint(voiceId, 'audio.generate')).toBe('/v1/t2a_v2');
}

it('imports supported official models while preserving errors and excluding unbound IDs', async () => {
  const choose = vi.fn();
  render(<ChannelTemplateConnection template={miniMax} onChoose={choose} />);
  const address = screen.getByPlaceholderText(miniMax.baseUrl);
  fireEvent.change(address, { target: { value: baseUrl } });
  fireEvent.change(screen.getByPlaceholderText('粘贴你的密钥'), { target: { value: 'test-only' } });
  const read = screen.getByRole('button', { name: '获取模型列表' });
  vi.mocked(testChannelModels).mockResolvedValueOnce({ ok: false, error: { category: 'auth', message: '401', retryable: false } });
  fireEvent.click(read);
  expect((await screen.findByRole('alert')).textContent).toBe('401');
  expect(screen.queryByRole('checkbox')).toBeNull();

  vi.mocked(testChannelModels).mockResolvedValue({ ok: true, models: [chatId, imageId, voiceId, 'another-text-model'], catalog: { ...directory, entries: [...directory.entries, { ...directory.entries[0], id: 'another-text-model' }] } });
  fireEvent.click(read);
  fireEvent.click(await screen.findByRole('checkbox', { name: '接入 ' + imageId }));
  fireEvent.click(screen.getByRole('checkbox', { name: '接入 ' + voiceId }));
  expect(screen.queryByRole('checkbox', { name: '接入 another-text-model' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /下一步/ }));
  checkMediaContracts(choose.mock.calls[0][0]);

  vi.mocked(testChannelModels).mockResolvedValue({ ok: true, models: [chatId] });
  fireEvent.change(address, { target: { value: 'https://example.com/v1' } });
  fireEvent.click(read);
  await screen.findByRole('checkbox', { name: '接入 ' + chatId });
  expect(screen.queryByRole('checkbox', { name: '接入 ' + imageId })).toBeNull();
});

it('imports image and speech together into an existing text channel with their own endpoints', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const update = vi.fn();
  const profile = { ...miniMax, baseUrl, catalog: directory, models: [openAICompatibleProfile.models[0]] };
  render(<ChannelModelEditor profile={profile} onChange={update} discoveredModels={[chatId]} />);
  fireEvent.click(screen.getByRole('button', { name: 'ui.channels.manage.importModels' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: imageId }));
  fireEvent.click(screen.getByRole('checkbox', { name: voiceId }));
  fireEvent.click(screen.getByRole('button', { name: 'ui.channels.manage.addSelected' }));
  checkMediaContracts(update.mock.calls[0][0]);
  expect(update.mock.calls[0][0].models[0]).toEqual(profile.models[0]);
});
