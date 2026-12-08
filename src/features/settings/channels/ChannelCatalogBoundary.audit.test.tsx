// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChannelTemplateConnection } from './ChannelTemplateConnection';
import { ChannelModelEditor } from './ChannelModelEditor';
import { suppliers, supplierProfile } from '@/features/channels/presets/suppliers';
import { testChannelModels } from '@/features/channels/application/channelService';
import type { ModelCatalog } from '@/features/channels/domain/modelCatalog';

vi.mock('@/features/channels/application/channelService', () => ({ testChannelModels: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

const profile = supplierProfile(suppliers.find(item => item.id === 'minimax-china')!, 'api', 'm-plan-build');
const catalog: ModelCatalog = { readAt: '2026-11-29', complete: true, scope: '', warnings: [], sources: [], entries: [
  { id: 'MiniMax-M3.1-Flash', modalities: ['chat'], support: 'supported', lifecycle: 'active', access: 'listed', sources: [] },
  { id: 'text-embedding-retained', modalities: ['embedding'], support: 'unsupported', lifecycle: 'active', access: 'listed', sources: [] },
  { id: 'MiniMax-M2-retired-fixture', modalities: ['chat'], support: 'supported', lifecycle: 'retired', access: 'listed', sources: [] },
] };

it('shows only usable fetched models and keeps official protocol choices within their supplier', async () => {
  vi.mocked(testChannelModels).mockResolvedValue({ ok: true, models: ['MiniMax-M3.1-Flash'], catalog });
  render(<ChannelTemplateConnection template={profile} onChoose={vi.fn()} />);
  fireEvent.change(screen.getByPlaceholderText('粘贴你的密钥'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }));
  await screen.findByRole('checkbox', { name: '接入 MiniMax-M3.1-Flash' });
  expect(screen.queryByText('text-embedding-retained')).toBeNull();
  expect(screen.queryByText('MiniMax-M2-retired-fixture')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'MiniMax-M3.1-Flash 请求协议' }));
  expect(await screen.findByRole('option', { name: /MiniMax 国内 · chat/ })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('option', { name: /OpenAI 标准/ })).toBeNull());
  expect(screen.queryByRole('option', { name: /PPIO/ })).toBeNull();
});

it('imports a discovered local chat model without cloud example models', async () => {
  const local = supplierProfile(suppliers.find(item => item.id === 'local')!, 'ollama');
  const model = { id: 'llama3.2:latest', modalities: ['chat'], support: 'supported' as const,
    lifecycle: 'active' as const, access: 'listed' as const, sources: [] };
  vi.mocked(testChannelModels).mockResolvedValue({ ok: true, models: [model.id], catalog: { ...catalog, entries: [model] } });
  const choose = vi.fn();
  render(<ChannelTemplateConnection template={local} onChoose={choose} />);
  fireEvent.click(screen.getByRole('button', { name: '获取模型列表' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: `接入 ${model.id}` }));
  fireEvent.click(screen.getByRole('button', { name: '下一步：审阅模型与参数' }));
  expect(choose).toHaveBeenCalledOnce();
  const imported = choose.mock.calls[0][0];
  expect(imported.models).toHaveLength(1);
  expect(imported.models[0]).toMatchObject({ id: model.id, operations: ['chat'] });
  expect(imported.baseUrl).toBe('http://localhost:11434');
});

it('also filters unsupported and retired rows when importing into an existing connection', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  render(<ChannelModelEditor profile={{ ...profile, models: [], catalog }} onChange={vi.fn()} discoveredModels={catalog.entries.map(item => item.id)} />);
  fireEvent.click(screen.getByRole('button', { name: 'ui.channels.manage.importModels' }));
  await screen.findByRole('checkbox', { name: 'MiniMax-M3.1-Flash' });
  expect(screen.queryByRole('checkbox', { name: 'text-embedding-retained' })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: 'MiniMax-M2-retired-fixture' })).toBeNull();
});
