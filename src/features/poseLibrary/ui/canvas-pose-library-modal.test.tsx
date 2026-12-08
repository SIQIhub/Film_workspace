// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useProjectStore } from '@/stores/projectStore';
import type { PoseCanvasImage, PoseLibraryCatalog } from '../domain/types';
import { CanvasPoseLibraryModal } from './canvas-pose-library-modal';

const ports = vi.hoisted(() => ({ list: vi.fn(), copy: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('../application/api', () => ({ listPoseLibrary: ports.list, copyPoseLibraryItems: ports.copy, poseLibraryFileUrl: () => '/test.png', POSE_LIBRARY_MAX_USE: 16 }));
vi.mock('antd', () => ({
  App: { useApp: () => ({ message: { error: ports.error, warning: ports.warning } }) },
  Button: ({ children, onClick, disabled }: { children?: ReactNode; onClick?(): void; disabled?: boolean }) => <button disabled={disabled} onClick={onClick}>{children}</button>,
  Input: ({ value, onChange, 'aria-label': label }: { value: string; onChange: React.ChangeEventHandler<HTMLInputElement>; 'aria-label'?: string }) => <input aria-label={label} value={value} onChange={onChange} />,
}));
vi.mock('@/features/canvas/siqi/app-modal', () => ({ AppModal: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null }));
vi.mock('./host-ui', () => ({
  useDebouncedValue: (value: string) => value,
  SegmentedControl: () => null,
  WorkspaceState: ({ title }: { title: string }) => <div>{title}</div>,
  WorkspaceNoResultsState: () => <div>没有匹配的姿势</div>,
  WorkspaceErrorState: ({ title, onRetry }: { title: string; onRetry(): void }) => <div role="alert">{title}<button onClick={onRetry}>重试</button></div>,
}));

const observers: Array<{ callback: IntersectionObserverCallback; active: boolean }> = [];
const page = (pageNumber: number, total = 48): PoseLibraryCatalog => ({ page: pageNumber, pageSize: 24, total,
  poses: [{ key: `group-${pageNumber}`, code: '', name: `姿势 ${pageNumber}`, sourceKey: 'test', system: '验收', category: '站姿', items: [{ id: `item-${pageNumber}`, angle: '正面', width: 100, height: 200, version: 1 }] }],
  facets: { systems: [{ name: '验收', count: 2 }], categories: [], angles: [] },
});
const trigger = () => { for (const observer of observers.filter((value) => value.active)) observer.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); };
function mount(onInsert = vi.fn(), onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><CanvasPoseLibraryModal open onInsert={onInsert} onClose={onClose} onManage={vi.fn()} /></QueryClientProvider>);
  return { onInsert, onClose };
}
beforeEach(() => {
  vi.clearAllMocks(); observers.length = 0;
  useProjectStore.setState({ currentProjectId: 'project-a' });
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    entry: { callback: IntersectionObserverCallback; active: boolean };
    constructor(callback: IntersectionObserverCallback) { this.entry = { callback, active: true }; observers.push(this.entry); }
    observe() {} disconnect() { this.entry.active = false; }
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('retains loaded cards after a page failure, stops automatic retries, and retries only on request', async () => {
  ports.list.mockImplementation(async ({ page: number }: { page: number }) => page(number));
  let fail = true;
  ports.list.mockImplementation(async ({ page: number }: { page: number }) => { if (number === 2 && fail) throw new Error('读取失败'); return page(number); });
  mount();
  await screen.findByRole('button', { name: '选择 姿势 1 正面' });
  await act(async () => trigger());
  await screen.findByText('更多姿势加载失败');
  expect(screen.getByRole('button', { name: '选择 姿势 1 正面' })).toBeTruthy();
  const calls = ports.list.mock.calls.length;
  await act(async () => { trigger(); trigger(); trigger(); });
  expect(ports.list).toHaveBeenCalledTimes(calls);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '选择 姿势 2 正面' });
  expect(screen.queryByText('更多姿势加载失败')).toBeNull();
});

it('rejects insertion after the project changes during original copying and retains the selection', async () => {
  ports.list.mockResolvedValue(page(1, 1));
  let finish!: (images: PoseCanvasImage[]) => void;
  ports.copy.mockImplementation(() => new Promise<PoseCanvasImage[]>((resolve) => { finish = resolve; }));
  const { onInsert, onClose } = mount();
  fireEvent.click(await screen.findByRole('button', { name: '选择 姿势 1 正面' }));
  fireEvent.click(screen.getByRole('button', { name: '插入画布' }));
  await waitFor(() => expect(ports.copy).toHaveBeenCalledWith(['item-1']));
  await act(async () => { useProjectStore.setState({ currentProjectId: 'project-b' }); finish([]); });
  expect(onInsert).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(ports.error).toHaveBeenCalledWith('画布已切换，请重新选择插入位置');
  expect(screen.getByRole('button', { name: '取消选择 姿势 1 正面' })).toBeTruthy();
});
