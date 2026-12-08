// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChannelRequestPreview } from './ChannelRequestPreview';
import { supplierProfile, suppliers } from '@/features/channels/presets/suppliers';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('previews multiple capabilities, supports all/none and preserves the model configuration', () => {
  const profile = supplierProfile(suppliers.find(s => s.id === 'volcengine')!, 'ark');
  profile.models = profile.models.filter(model => model.id === 'doubao-seedream-5-5-261028');
  const original = structuredClone(profile);
  const view = render(<ChannelRequestPreview profile={profile} />);
  const count = () => view.container.querySelectorAll('section').length;
  expect(count()).toBe(2);
  const requests = [...view.container.querySelectorAll('pre')].map(pre => JSON.parse(pre.textContent!));
  expect(requests[0].body.json.image).toBeUndefined();
  expect(requests[1].body.json.image).toEqual(['<image 1: png>']);
  fireEvent.click(screen.getByText('rework.channels.operation · 2/2'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'image.edit' }));
  expect(count()).toBe(1);
  fireEvent.click(screen.getByRole('checkbox', { name: 'ui.channels.setup.selectAll' }));
  expect(count()).toBe(2);
  fireEvent.click(screen.getByRole('checkbox', { name: 'ui.channels.setup.selectAll' }));
  expect(count()).toBe(0);
  fireEvent.click(screen.getByRole('checkbox', { name: 'image.edit' }));
  expect(count()).toBe(1);
  expect(profile).toEqual(original);
});

it('keeps all eight video modes independently selectable and closes with Escape', () => {
  const profile = supplierProfile(suppliers.find(s => s.id === 'volcengine')!, 'ark');
  profile.models = profile.models.filter(model => model.id === 'doubao-seedance-2-5-260628');
  const view = render(<ChannelRequestPreview profile={profile} />);
  expect(view.container.querySelectorAll('section')).toHaveLength(8);
  fireEvent.click(screen.getByRole('button', { name: 'rework.channels.operation · 8/8' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '首帧生视频 · video.generate' }));
  expect(view.container.querySelectorAll('section')).toHaveLength(7);
  fireEvent.click(screen.getByRole('checkbox', { name: 'ui.channels.setup.selectAll' }));
  expect(view.container.querySelectorAll('section')).toHaveLength(8);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'rework.channels.operation' })).toBeNull();
});
