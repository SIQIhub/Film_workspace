// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VideoModelControls } from './VideoParams';
import { buildVideoModelCatalog, resolveVideoCatalogInputSchema, resolveVideoModelConfig } from '../application/videoModelCatalog';
import { coerceVideoConfigToMode } from '../application/videoModelSelection';
import { volcengineSeedanceProfile } from '@/features/channels/presets/videoModels';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
const model = volcengineSeedanceProfile.models[0];
const provider: CustomProviderConfig = { id: 'test', label: 'Video', mediaType: 'video', baseUrl: 'https://example.test', apiKey: '', apiStyle: 'openai',
  models: [model.id], supportsWebSearch: false, extraParams: { allowNoApiKey: true, channelProfileId: 'test', channelModels: [model] } };
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps all catalog capabilities while selecting exact first/last-frame limits', () => {
  const entry = buildVideoModelCatalog([provider])[0];
  expect(entry.inputSchema.video.enabled).toBe(true);
  expect(entry.inputSchema.audio.enabled).toBe(true);
  expect(resolveVideoCatalogInputSchema(entry, 'text-to-video').images.enabled).toBe(false);
  expect(resolveVideoCatalogInputSchema(entry, 'first-last-frame').images).toMatchObject({ min: 2, max: 2, roles: ['firstFrame', 'lastFrame'] });
  const value = resolveVideoModelConfig([entry])!;
  expect(coerceVideoConfigToMode({ ...value, aspectRatio: '16:9' }, entry.modes!.find(item => item.mode.id === 'first-frame')!)).toEqual({ aspectRatio: 'adaptive' });
});

it('connects the source audio/watermark controls to declared boolean fields without duplicate controls', async () => {
  const catalog = buildVideoModelCatalog([provider]);
  const value = resolveVideoModelConfig(catalog)!;
  const changed = vi.fn();
  render(<VideoModelControls catalog={catalog} value={value} imageCount={0} onChange={changed}
    channel={{ modeId: 'text-to-video', slots: {}, references: [], onChange: vi.fn() }} />);
  const settings = document.querySelector<HTMLButtonElement>('button.composer-chip[aria-haspopup="dialog"]:not(.composer-chip--icon)')!;
  fireEvent.click(settings);
  const audio = await screen.findByRole('switch', { name: '生成声音' });
  const watermark = screen.getByRole('switch', { name: '添加水印' });
  expect(audio.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(audio);
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ extraParams: expect.objectContaining({ generate_audio: false }) }));
  fireEvent.click(watermark);
  expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ extraParams: expect.objectContaining({ watermark: true }) }));
  expect(screen.getAllByRole('switch', { name: '添加水印' })).toHaveLength(1);
  expect(screen.queryByText('生成同步声音')).toBeNull();
});
