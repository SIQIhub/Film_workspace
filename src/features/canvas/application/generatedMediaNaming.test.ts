import { describe, expect, it } from 'vitest';
import { extractFileNameFromPath, resolveGeneratedVideoSaveFileName } from './generatedMediaNaming';

describe('video download naming', () => {
  it('uses edited node titles and the stored media MIME instead of durable handles', () => {
    const url = 'asset-media:video%2Fwebm:hash';
    expect(resolveGeneratedVideoSaveFileName({ videoUrl: url, sourceFileName: url, displayName: '片段裁剪' })).toBe('片段裁剪.webm');
    expect(resolveGeneratedVideoSaveFileName({ videoUrl: url })).toBe('生成视频.webm');
    expect(resolveGeneratedVideoSaveFileName({ videoUrl: url, sourceFileName: 'webm:hash' })).toBe('生成视频.webm');
  });
  it('retains explicit upload, generated and renamed file names', () => {
    expect(resolveGeneratedVideoSaveFileName({ sourceFileName: 'my clip.mov' })).toBe('my clip.mov');
    expect(resolveGeneratedVideoSaveFileName({ generatedFileName: 'genvideo_20261128_0001.mp4' })).toBe('genvideo_20261128_0001.mp4');
    expect(resolveGeneratedVideoSaveFileName({ generatedNamingMode: 'custom', displayName: '新片名', sourceFileName: 'old.mp4' })).toBe('新片名.mp4');
    expect(resolveGeneratedVideoSaveFileName({ generatedSequence: 3, generatedDateStamp: '20261128' })).toBe('genvideo_20261128_0003.mp4');
  });
  it('extracts only real filenames, without URL credentials, queries or binary data', () => {
    expect(extractFileNameFromPath('https://example.com/media/a%20b.mp4?token=secret')).toBe('a b.mp4');
    expect(extractFileNameFromPath('C:\\Media\\clip.mp4')).toBe('clip.mp4');
    expect(extractFileNameFromPath('asset-media:video%2Fmp4:hash')).toBeNull();
    expect(extractFileNameFromPath('data:video/mp4;base64,AQID')).toBeNull();
    expect(extractFileNameFromPath('blob:http://localhost/id')).toBeNull();
  });
});
