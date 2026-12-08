// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChannelTemplateConnection } from './ChannelTemplateConnection';
import { mediaKitEnhanceProfile, mediaKitDepthProfile } from '@/features/channels/presets/volcengineMediaKit';
import { channelProfileSchema, type ChannelProfileV2 } from '@/features/channels/domain/profile';
import { buildVideoProcessingCatalog } from '@/features/canvas/siqi/video/video-processing-adapter';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);
it.each([mediaKitEnhanceProfile,mediaKitDepthProfile])('preserves $id processing contract through the real template review callback', async template => {
  const choose=vi.fn(); render(<ChannelTemplateConnection template={template} onChoose={choose}/>);
  expect((screen.getByPlaceholderText(template.baseUrl) as HTMLInputElement).value).toBe(template.baseUrl);
  fireEvent.change(screen.getByPlaceholderText('粘贴你的密钥'),{target:{value:'fixture-key'}});
  fireEvent.click(screen.getByRole('button',{name:/下一步/}));
  expect(choose).toHaveBeenCalledTimes(1);
  const profile=channelProfileSchema.parse(choose.mock.calls[0][0]) as ChannelProfileV2;
  expect(profile.models[0].processing).toEqual(template.models[0].processing);
  expect(profile.models[0].modes?.[0].endpoint).toEqual(template.operations['video.generate']);
  const restored=channelProfileSchema.parse(JSON.parse(JSON.stringify(profile)));
  expect(buildVideoProcessingCatalog([{profile:restored,origin:'native',migrationIssues:[],createdAt:1,updatedAt:1}])).toMatchObject([{model:{processing:template.models[0].processing}}]);
});
