import { beforeEach, describe, expect, it, vi } from 'vitest';

const tauriMocks = vi.hoisted(() => ({
  isTauri: vi.fn<() => boolean>(),
  invoke: vi.fn<(command: string, args?: unknown) => Promise<string>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: tauriMocks.isTauri,
  invoke: tauriMocks.invoke,
}));

import { persistImageSource, saveAudioSourceToPath, saveImageSourceToPath, saveVideoSourceToPath } from './image';
import * as mediaStorage from '@/features/assets/application/assetMediaStorage';
import 'fake-indexeddb/auto';

describe('image persistence runtime routing', () => {
  beforeEach(() => {
    tauriMocks.isTauri.mockReset();
    tauriMocks.invoke.mockReset();
  });

  it('keeps a browser data URL for project image-pool persistence without invoking Tauri', async () => {
    tauriMocks.isTauri.mockReturnValue(false);
    const source = 'data:image/png;base64,cGl4ZWxz';

    await expect(persistImageSource(source)).resolves.toBe(source);
    expect(tauriMocks.invoke).not.toHaveBeenCalled();
  });

  it('persists image data through the native command in Tauri', async () => {
    tauriMocks.isTauri.mockReturnValue(true);
    tauriMocks.invoke.mockResolvedValue('/saved/snapshot.png');

    await expect(persistImageSource('data:image/png;base64,cGl4ZWxz')).resolves.toBe('/saved/snapshot.png');
    expect(tauriMocks.invoke).toHaveBeenCalledWith('persist_image_source', {
      source: 'data:image/png;base64,cGl4ZWxz',
    });
  });
});

it.each([
  ['video/mp4', saveVideoSourceToPath, 'save_video_source_to_path'],
  ['image/png', saveImageSourceToPath, 'save_image_source_to_path'],
  ['audio/wav', saveAudioSourceToPath, 'save_audio_source_to_path'],
] as const)('resolves %s bytes before saving to the native destination', async (type, save, command) => {
  const handle = await mediaStorage.persistAssetBlob(new Blob(['fixture'], { type }));
  // Emulate WebView FileReader for the Blob retrieved from the test IndexedDB.
  vi.stubGlobal('FileReader', class {
    result = '';
    onload = () => {};
    async readAsDataURL(blob: Blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onload();
    }
  });
  try {
    tauriMocks.invoke.mockClear();
    await save(handle, 'out');
    expect(tauriMocks.invoke).toHaveBeenCalledWith(command, { source: `data:${type};base64,Zml4dHVyZQ==`, targetPath: 'out' });
    await expect(save(handle + '-missing', 'out')).rejects.toThrow('missing');
    expect(tauriMocks.invoke).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});
