// @vitest-environment jsdom
import type { ChangeEventHandler, ImgHTMLAttributes } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CharacterImageLibrary, CharacterVoiceLibrary } from './character-media-library';

const ports = vi.hoisted(() => ({ list: vi.fn(), error: vi.fn() }));
vi.mock('./hostBridge', () => ({
  loadAssetLibraryPage: ports.list,
  useDebouncedValue: (value: string) => value,
  resourceIdFromStorageKey: (value: string) => value,
  CachedResourceImage: ({ storageKey: _key, variant: _variant, ...props }: ImgHTMLAttributes<HTMLImageElement> & { storageKey?: string; variant?: string }) => <img {...props} />,
  getResourceAccess: vi.fn(), resolveResourceAccessURL: vi.fn(), playCharacterAudio: vi.fn(),
}));
vi.mock('antd', () => ({
  App: { useApp: () => ({ message: { error: ports.error } }) },
  Input: ({ value, placeholder, onChange }: { value: string; placeholder: string; onChange: ChangeEventHandler<HTMLInputElement> }) => <input value={value} placeholder={placeholder} onChange={onChange} />,
}));

type MediaKind = 'image' | 'audio';
const observers: Array<{ callback: IntersectionObserverCallback; active: boolean }> = [];
const clients: QueryClient[] = [];
const page = (kind: MediaKind, number: number) => ({ total: 3, assets: [{ id: `${kind}-${number}`, title: `素材 ${number}`, kind, coverUrl: '/test.png', data: { storageKey: `${kind}-${number}` } }] });
const trigger = () => { for (const observer of observers.filter(value => value.active)) observer.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); };
function mount(kind: MediaKind) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const onPick = vi.fn();
  const props = { currentResourceId: '', busyKey: '', onPick, onUpload: vi.fn() };
  render(<QueryClientProvider client={client}>{kind === 'image' ? <CharacterImageLibrary {...props} /> : <CharacterVoiceLibrary {...props} />}</QueryClientProvider>);
  return onPick;
}
beforeEach(() => {
  vi.clearAllMocks(); observers.length = 0;
  vi.stubGlobal('IntersectionObserver', class {
    entry: { callback: IntersectionObserverCallback; active: boolean };
    constructor(callback: IntersectionObserverCallback) { this.entry = { callback, active: true }; observers.push(this.entry); }
    observe() {} disconnect() { this.entry.active = false; }
  });
});
afterEach(() => { cleanup(); clients.splice(0).forEach(client => client.clear()); vi.unstubAllGlobals(); });

it.each<MediaKind>(['image', 'audio'])('%s keeps loaded media after a page error and resumes pagination only after manual retry', async kind => {
  let fail = true;
  ports.list.mockImplementation(async ({ page: number }: { page: number }) => {
    if (number === 2 && fail) throw new Error('续页读取失败');
    return page(kind, number);
  });
  const onPick = mount(kind);
  await screen.findByText('素材 1');
  await act(async () => trigger());
  await screen.findByRole('alert');
  expect(screen.getByText('素材 1')).toBeTruthy();
  const calls = ports.list.mock.calls.length;
  await act(async () => { trigger(); trigger(); trigger(); });
  expect(ports.list).toHaveBeenCalledTimes(calls);
  // Existing selection actions remain usable while another page is unavailable.
  fireEvent.click(kind === 'image' ? screen.getByTitle('素材 1') : screen.getByRole('button', { name: '使用' }));
  expect(onPick.mock.calls[0][0]).toBe(`${kind}-1`);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('素材 2');
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async () => trigger());
  await screen.findByText('素材 3');
  expect(ports.list.mock.calls.map(([query]) => query.page)).toEqual([1, 2, 2, 3]);
});

it.each<MediaKind>(['image', 'audio'])('%s shows a recoverable initial error without a false empty-library state', async kind => {
  ports.list.mockRejectedValueOnce(new Error('素材库读取失败')).mockImplementation(async () => page(kind, 1));
  mount(kind);
  expect((await screen.findByRole('alert')).textContent).toContain('素材库读取失败');
  expect(screen.queryByText(/素材库里还没有/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('素材 1');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(ports.list.mock.calls.map(([query]) => query.page)).toEqual([1, 1]);
});
