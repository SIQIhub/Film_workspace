// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CatalogEntry } from '../application/modelCatalog';
import { useSettingsStore } from '@/stores/settingsStore';
import { ModelConfigPicker } from './ModelConfigPicker';
import { miniMaxMPlanProfile } from '@/features/channels/presets/miniMaxMPlan';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { mapImageChannelGenerationParameters } from '../application/generation/channelParameters';

import { CanvasToolProcessor } from '../application/toolProcessor';
import { NODE_TOOL_TYPES } from '../domain/canvasNodes';
import type { AiGateway } from '../application/ports';

const fixtures = vi.hoisted(() => ({ catalog: [] as CatalogEntry[] }));
vi.mock('../application/modelCatalog', () => ({ useImageModelCatalog: () => fixtures.catalog, formatRatio: (ratio: string) => ratio }));
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })));
  useChannelStore.setState({ channels: [] });
  fixtures.catalog = [{ id: 'custom:available:image', providerId: 'available', providerLabel: 'Available provider', modelId: 'image', modelLabel: 'Available image',
    kind: 'custom', usable: true, supportedRatios: ['auto', '16:9'] }];
  useSettingsStore.setState({ lastModelConfigByPanel: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('does not overwrite or display another provider for an unavailable saved selection', () => {
  const selected = { entryId: 'custom:removed:image', ratio: '9:16', extraParams: { size: '576x1024' } };
  useSettingsStore.setState({ lastModelConfigByPanel: { lighting: selected } });
  render(<ModelConfigPicker panelKey="lighting" />);
  expect(useSettingsStore.getState().lastModelConfigByPanel?.lighting).toEqual(selected);
  expect(screen.queryByText('Available provider')).toBeNull();
  expect(screen.queryByText('Available image')).toBeNull();
});

it('initializes a default only when the panel has no saved selection', async () => {
  render(<ModelConfigPicker panelKey="lighting" />);
  await waitFor(() => expect(useSettingsStore.getState().lastModelConfigByPanel?.lighting).toEqual({ entryId: 'custom:available:image', ratio: 'auto' }));
  expect(screen.getByText('Available provider')).toBeTruthy();
});

it('carries the tool panel’s resolution and aspect ratio into the reference-edit request', async () => {
  const profile = miniMaxMPlanProfile, modelId = 'MiniMax-H3-Image';
  const entryId = `custom:${profile.id}:${modelId}`;
  useChannelStore.setState({ channels: [{ profile, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
  fixtures.catalog = [{ ...fixtures.catalog[0], id: entryId, modelId }];
  useSettingsStore.setState({ lastModelConfigByPanel: { lighting: { entryId, ratio: 'auto', extraParams: { size: '3104x2048' } } } });
  render(<ModelConfigPicker panelKey="lighting" />);
  fireEvent.click(screen.getByRole('button', { name: /^图像设置/ }));
  fireEvent.click(within(await screen.findByRole('group', { name: '分辨率' })).getByRole('button', { name: '2K' }));
  fireEvent.click(within(screen.getByRole('group', { name: '宽高比' })).getByRole('button', { name: '16:9' }));
  const picked = useSettingsStore.getState().lastModelConfigByPanel!.lighting;
  if (!picked) throw new Error('Expected saved tool configuration');
  const request = mapImageChannelGenerationParameters({ model: picked.entryId, prompt: 'Fixture', size: '', aspectRatio: '',
    referenceImages: ['reference.png'], extraParams: picked.extraParams });
  expect(request).toMatchObject({ channelModeId: 'image-edit', extraParams: { size: 'auto', area: '2K', aspect_ratio: '16:9' } });
});

it('uses the edit panel selection for both HD passes, and its 2K default when no size is selected', async () => {
  const profile = miniMaxMPlanProfile;
  const entryId = `custom:${profile.id}:MiniMax-H3-Image`;
  useChannelStore.setState({ channels: [{ profile, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
  const source = 'data:image/png;base64,b3JpZ2luYWw=';
  const sketch = 'data:image/png;base64,c2tldGNo';
  const gateway: AiGateway = {
    setApiKey: vi.fn(), generateImage: vi.fn(), submitGenerateVideoJob: vi.fn(), getGenerateVideoJob: vi.fn(),
    submitGenerateImageJob: vi.fn(async () => 'job'),
    getGenerateImageJob: vi.fn(async () => ({ job_id: 'job', status: 'succeeded' as const, result: sketch })),
  };
  const processor = new CanvasToolProcessor({ split: vi.fn() }, { next: () => 'id' }, gateway);
  useSettingsStore.setState({ lastModelConfigByPanel: { edit: { entryId, ratio: 'auto' } } });
  const chosen = { entryId, ratio: 'auto', extraParams: { area: '1K', aspect_ratio: '9:16' } };
  await processor.process(NODE_TOOL_TYPES.hd, source, { modelConfig: chosen });
  const calls = vi.mocked(gateway.submitGenerateImageJob).mock.calls.map(([request]) => mapImageChannelGenerationParameters(request));
  expect(calls.map(request => request.referenceImages)).toEqual([[source], [source, sketch]]);
  for (const request of calls) expect(request).toMatchObject({ model: entryId, extraParams: { area: '1K', aspect_ratio: '9:16', size: 'auto' } });

  await processor.process(NODE_TOOL_TYPES.inpainting, source, { maskImage: 'existing-mask' });
  const [request] = vi.mocked(gateway.submitGenerateImageJob).mock.calls[2];
  expect(request.extraParams?.maskImage).toBe('existing-mask');
  expect(mapImageChannelGenerationParameters(request)).toMatchObject({ model: entryId, extraParams: { area: '2K', size: 'auto' } });
});
