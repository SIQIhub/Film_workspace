// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { MediaKitToolsHost, openMediaKitTool, pickMediaKitFiles } from './MediaKitTools';
import { prepareMediaKitSource } from './execution';
import type { MediaKitToolId } from './catalog';

const h = vi.hoisted(() => ({ open: vi.fn(), audio: vi.fn(), video: vi.fn(), image: vi.fn(), status: vi.fn(), create: vi.fn(), preflight: vi.fn(), update: vi.fn(), invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke: h.invoke }));
vi.mock('@tauri-apps/api/path', async original => ({ ...await original<typeof import('@tauri-apps/api/path')>(), appDataDir: () => 'C:/app', join: (...parts: string[]) => parts.join('/') }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: h.open }));
vi.mock('@/commands/image', async original => ({ ...await original<typeof import('@/commands/image')>(), saveAudioSourceToPath: h.audio, persistVideoSource: h.video, persistImageSource: h.image }));
vi.mock('@/commands/mediakit', () => ({ getMediaKitStatus: h.status }));
vi.mock('@/features/secrets/secretStore', async original => {
  const actual = await original<typeof import('@/features/secrets/secretStore')>();
  return { ...actual, secretStore: { ...actual.secretStore, has: () => true } };
});
vi.mock('./preflight', () => ({ preflightMediaKit: h.preflight }));
vi.mock('@/commands/ai', async original => ({ ...await original<typeof import('@/commands/ai')>(), createGenerationJob: h.create, updateGenerationJob: h.update }));
vi.mock('@/features/canvas/siqi/app-modal', () => ({ AppModal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => <>{children}{footer}</> }));
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  h.status.mockResolvedValue({ installed: true });
  h.invoke.mockResolvedValue({ success: false, error: { message: 'fixture stop' } });
  h.video.mockImplementation(async (path: string) => path);
  h.image.mockImplementation(async (path: string) => path);
  useCanvasStore.getState().setCanvasData([], []);
  useProjectStore.setState({ currentProjectId: 'test', currentProject: { id: 'test' } as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>,
    saveCurrentProject: vi.fn(), waitForProjectPersistence: vi.fn() });
});
it('uses the native audio writer under appData/audio for both picked and portable media', async () => {
  h.audio.mockImplementation(async (_source, path) => path + '.wav');
  h.open.mockResolvedValue('C:/downloads/voice.wav');
  await pickMediaKitFiles('audio', false, 'lip-sync');
  await prepareMediaKitSource('data:audio/x-wav;base64,YQ==', 'audio');
  for (const [source, destination] of h.audio.mock.calls) {
    expect(source).toBeTruthy();
    expect(destination).toMatch(/^C:\/app\/audio\/mediakit-[\da-f-]{36}$/);
  }
  expect(h.audio).toHaveBeenCalledTimes(2);
});
it('imports absolute local media into managed dirs before MediaKit (A07)', async () => {
  h.video.mockResolvedValue('C:/app/videos/imported.mp4');
  h.image.mockResolvedValue('C:/app/images/imported.png');
  h.audio.mockImplementation(async (_source, path) => `${path}.wav`);
  expect(await prepareMediaKitSource('C:/downloads/outside.mp4', 'video')).toBe('C:/app/videos/imported.mp4');
  expect(h.video).toHaveBeenCalledWith('C:/downloads/outside.mp4');
  expect(await prepareMediaKitSource('C:/downloads/outside.png', 'image')).toBe('C:/app/images/imported.png');
  expect(h.image).toHaveBeenCalledWith('C:/downloads/outside.png');
  expect(await prepareMediaKitSource('C:/downloads/outside.wav', 'audio')).toMatch(/^C:\/app\/audio\/mediakit-[\da-f-]{36}\.wav$/);
  expect(await prepareMediaKitSource('https://cdn.example/clip.mp4', 'video')).toBe('https://cdn.example/clip.mp4');
  expect(h.video).toHaveBeenCalledTimes(1);
});
it('resolves a live browser audio blob before passing it to the native writer', async () => {
  const blob = new Blob(['audio'], { type: 'audio/mp4' });
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, blob: async () => blob } as Response);
  try {
    await prepareMediaKitSource('blob:http://localhost/audio-fixture', 'audio');
    expect(h.audio).toHaveBeenCalledWith('data:audio/mp4;base64,YXVkaW8=', expect.stringContaining('/audio/mediakit-'));
  } finally { fetch.mockRestore(); }
});
it.each([
  ['matte-portrait-video', ['mp4', 'flv', 'ts', 'avi', 'mov', 'wmv', 'mkv']],
  ['face-swap-video', ['mp4']], ['lip-sync', ['mp4']],
] as const)('filters picked videos for %s', async (tool, expected) => {
  await pickMediaKitFiles('video', true, tool);
  expect(h.open.mock.calls[0][0].filters[0].extensions.toSorted()).toEqual([...expected].sort());
});

function openTool(tool: MediaKitToolId, kind: 'audio' | 'image' | 'video') {
  const canvas = useCanvasStore.getState();
  const source = canvas.addNode(CANVAS_NODE_TYPES.video, { x: 0, y: 0 }, { localVideoUrl: 'C:/app/videos/main.mp4' });
  const extra = canvas.addNode(kind === 'audio' ? CANVAS_NODE_TYPES.audio : kind === 'image' ? CANVAS_NODE_TYPES.exportImage : CANVAS_NODE_TYPES.video, { x: 100, y: 0 },
    { displayName: '画布附件', ...({ audio: { audioUrl: 'audio.wav' }, image: { imageUrl: 'face.png' }, video: { localVideoUrl: 'extra.mp4' } }[kind]) });
  openMediaKitTool(tool, source);
  render(<MediaKitToolsHost />);
  fireEvent.click(screen.getByRole('button', { name: '选择画布素材' }));
  fireEvent.click(screen.getByRole('option', { name: '画布附件' }));
  return extra;
}
it.each([
  ['lip-sync', 'audio', 'deleted'], ['face-swap-video', 'image', 'locked'], ['analyze-video-storyline', 'video', 'replaced'],
] as const)('withholds %s when its canvas extra is %s / %s', async (tool, kind, reason) => {
  const extra = openTool(tool, kind);
  const canvas = useCanvasStore.getState();
  if (reason === 'deleted') act(() => canvas.deleteNode(extra));
  if (reason === 'locked') h.create.mockImplementation(() => { canvas.updateNodeData(extra, { enabled: false }); });
  if (reason === 'replaced') h.update.mockImplementation(request => {
    if (request.status === 'submitting') canvas.updateNodeData(extra, { localVideoUrl: 'changed.mp4' });
  });
  fireEvent.click(screen.getByRole('button', { name: '开始处理' }));
  if (reason === 'replaced') {
    await waitFor(() => expect(h.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' })));
  } else {
    await screen.findByRole('alert');
    if (reason === 'deleted') expect(h.status).not.toHaveBeenCalled();
  }
  expect(h.invoke.mock.calls.map(([command]) => command)).not.toContain('mediakit_execute');
});
it('keeps file and canvas identities aligned when ordered clips are moved and removed', async () => {
  const extra = openTool('analyze-video-storyline', 'video');
  h.open.mockResolvedValue(['picked-1.mp4', 'picked-2.mp4']);
  fireEvent.click(screen.getByRole('button', { name: '选择文件' }));
  await screen.findByText('3. picked-2.mp4');
  fireEvent.click(screen.getAllByRole('button', { name: '上移' })[1]);
  fireEvent.click(screen.getAllByRole('button', { name: '移除' })[0]);
  act(() => useCanvasStore.getState().deleteNode(extra));
  fireEvent.click(screen.getByRole('button', { name: '开始处理' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('mediakit_execute', expect.objectContaining({
    params: expect.objectContaining({ video_urls: ['C:/app/videos/main.mp4', 'picked-2.mp4', 'picked-1.mp4'] }),
  })));
});
