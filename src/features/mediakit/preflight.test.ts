import { expect, it } from 'vitest';
import { preflightMediaKit, validateMediaKitImage, validateMediaKitVideo } from './preflight';

it('checks cloud media limits without rejecting MOV matting inputs', () => {
  const mov = { width: 1920, height: 1080, duration: 600, format: 'QuickTime' };
  expect(() => validateMediaKitVideo('matte-portrait-video', mov)).not.toThrow();
  expect(() => validateMediaKitVideo('face-swap-video', mov)).toThrow('MP4');
  expect(() => validateMediaKitVideo('face-swap-video', { ...mov, format: 'MP4' })).not.toThrow();
  expect(() => validateMediaKitVideo('face-swap-video', { ...mov, format: 'MP4', duration: 601 })).toThrow('10 分钟');
  expect(() => validateMediaKitVideo('enhance-video-generative', { ...mov, transfer: 'pq' })).toThrow('SDR');
  expect(() => validateMediaKitImage('enhance-image', { multiple: 4 }, 2160, 1440, 1000)).toThrow('降低倍数');
  expect(() => validateMediaKitImage('enhance-image', { multiple: 2 }, 2160, 1440, 1000)).not.toThrow();
  expect(() => validateMediaKitImage('erase-image', {}, 1440, 2560, 1000)).toThrow('高度');
  expect(() => validateMediaKitImage('remove-image-background', {}, 7680, 4320, 11 * 1024 * 1024)).toThrow('10 MB');
});

it.each(['mp4', 'flv', 'ts', 'avi', 'mov', 'wmv', 'mkv'])('accepts %s matting originals without local decoding', async extension => {
  for (const id of ['matte-portrait-video', 'matte-greenscreen-video'] as const) {
    await expect(preflightMediaKit(id, {}, { source: 'C:/app/videos/source.' + extension })).resolves.toBeUndefined();
  }
});

it('rejects unsupported video and attachment containers before decoding or upload', async () => {
  await expect(preflightMediaKit('drama-recap', {}, { source: 'first.mp4', additionalVideos: ['https://cdn.test/clip.m3u8?token=test'] })).rejects.toThrow('视频输入');
  await expect(preflightMediaKit('face-swap-video', {}, { source: 'face.mov', image: 'face.png' })).rejects.toThrow('MP4');
  await expect(preflightMediaKit('lip-sync', {}, { source: 'face.mp4', audio: 'drive.ogg' })).rejects.toThrow('音频输入');
  await expect(preflightMediaKit('matte-portrait-video', {}, { source: 'https://cdn.test/download.php?token=test' })).resolves.toBeUndefined();
  for (const format of ['QuickTime', 'WebM']) {
    expect(() => validateMediaKitVideo('lip-sync', { width: 640, height: 360, duration: 10, format })).toThrow('MP4');
  }
});
