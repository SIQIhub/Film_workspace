import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { prepareVideoNodeDataFromFile, prepareVideoNodeDataFromSource } from './videoUpload';
import { prepareAudioNodeDataFromFile, prepareAudioNodeDataFromSource } from './audioUpload';
import { persistVideoSource, loadAudioSourceDataUrl } from '@/commands/image';
import { readWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: vi.fn(), convertFileSrc: (s: string) => s }));
beforeAll(() => {
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', { createElement: () => ({
    videoWidth: 1920, videoHeight: 1080, duration: 3.5, onloadedmetadata: undefined as (() => void) | undefined,
    set src(_value: string) { queueMicrotask(() => this.onloadedmetadata?.()); },
    removeAttribute() {}, load() {},
  }) });
  vi.stubGlobal('FileReader', class {
    result = ''; onload?: () => void; onerror?: () => void;
    readAsDataURL(blob: Blob) { void blob.arrayBuffer().then(bytes => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); }
  });
});
afterAll(() => vi.unstubAllGlobals());

describe('browser canvas media upload boundary', () => {
  it('commits video file bytes before returning a reloadable handle and metadata', async () => {
    const file = new File(['video-original-bytes'], 'clip.mp4', { type: 'video/mp4' });
    const data = await prepareVideoNodeDataFromFile(file);
    expect(data).toMatchObject({ aspectRatio: '16:9', durationSeconds: 3.5, sourceFileName: 'clip.mp4' });
    expect(data.videoUrl).toMatch(/^asset-media:video%2Fmp4:/);
    expect(data.localVideoUrl).toBe(data.videoUrl);
    const stored = await readWorkspaceRecord<Blob>('media', data.videoUrl!);
    expect(await stored!.text()).toBe('video-original-bytes');
    expect((await prepareVideoNodeDataFromSource(data.videoUrl!, 'clip.mp4')).videoUrl).toBe(data.videoUrl);
    expect((await prepareVideoNodeDataFromSource(data.videoUrl!)).sourceFileName).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('persists audio through the same library and restores portable provider bytes', async () => {
    const data = await prepareAudioNodeDataFromFile(new File(['audio-original-bytes'], 'voice.wav', { type: 'audio/wav' }));
    expect(data.audioUrl).toMatch(/^asset-media:audio%2Fwav:/);
    expect((await prepareAudioNodeDataFromSource(data.audioUrl!, 'voice.wav')).localAudioUrl).toBe(data.audioUrl);
    expect((await prepareAudioNodeDataFromSource(data.audioUrl!)).sourceFileName).toBeNull();
    const portable = await loadAudioSourceDataUrl(data.audioUrl!);
    expect(portable).toBe(`data:audio/wav;base64,${Buffer.from('audio-original-bytes').toString('base64')}`);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('persists a generated data video via the command boundary without invoking desktop APIs', async () => {
    const handle = await persistVideoSource('data:video/mp4;base64,AQIDBA==');
    const stored = await readWorkspaceRecord<Blob>('media', handle);
    expect([...new Uint8Array(await stored!.arrayBuffer())]).toEqual([1, 2, 3, 4]);
    expect(handle).toMatch(/^asset-media:video%2Fmp4:/);
    expect(invoke).not.toHaveBeenCalled();
  });
});
