// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useNodeActions } from './nodeActions';
import type { CanvasNode } from '../domain/canvasNodes';

const mocks = vi.hoisted(() => ({ save: vi.fn(), download: vi.fn(async () => undefined), invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: mocks.invoke, convertFileSrc: (s: string) => s }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }));
vi.mock('@/features/assets/ui/AssetMedia', () => ({ downloadAssetSource: mocks.download }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
beforeEach(() => { vi.clearAllMocks(); useSettingsStore.setState({ downloadPresetPaths: ['C:/unused-desktop-folder'] }); });
afterEach(cleanup);

describe('canvas browser media toolbar download', () => {
  it.each([
    { id: 'audio', type: 'audioNode', position: { x: 0, y: 0 }, data: { audioUrl: 'asset-media:audio%2Fmp4:hash', sourceFileName: 'voice.m4a' } },
    { id: 'video', type: 'videoNode', position: { x: 0, y: 0 }, data: { videoUrl: 'asset-media:video%2Fmp4:hash', aspectRatio: '16:9', sourceFileName: 'clip.mp4' } },
  ] as CanvasNode[])('downloads $id via the browser with a valid media filename', async node => {
    useCanvasStore.getState().setCanvasData([node], []);
    const { result } = renderHook(() => useNodeActions(node));
    const action = result.current.find(item => item.id === 'download');
    if (action?.effect.kind !== 'download') throw new Error('Download action missing');
    expect(action.effect.targets).toHaveLength(1);
    expect(await action.effect.targets[0].save()).toBe(true);
    expect(mocks.download).toHaveBeenCalledWith(node.data.audioUrl || node.data.videoUrl, node.data.sourceFileName);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
  it.each([
    { id: 'edited-audio', type: 'audioNode', position: { x: 0, y: 0 }, data: { audioUrl: 'asset-media:audio%2Fmp4:hash', sourceFileName: 'asset-media:audio%2Fmp4:hash', displayName: '音轨片段' } },
    { id: 'edited-video', type: 'videoNode', position: { x: 0, y: 0 }, data: { videoUrl: 'asset-media:video%2Fwebm:hash', aspectRatio: '16:9', displayName: '裁剪视频' } },
  ] as CanvasNode[])('uses the title and actual format for $id with no original file', async node => {
    useCanvasStore.getState().setCanvasData([node], []);
    const { result } = renderHook(() => useNodeActions(node));
    const action = result.current.find(item => item.id === 'download');
    if (action?.effect.kind !== 'download') throw new Error('Download action missing');
    await action.effect.targets[0].save();
    expect(mocks.download).toHaveBeenCalledWith(node.data.audioUrl || node.data.videoUrl, node.type === 'audioNode' ? '音轨片段.m4a' : '裁剪视频.webm');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
