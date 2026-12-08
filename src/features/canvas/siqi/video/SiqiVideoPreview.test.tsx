// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
import { SiqiVideoPreview } from './SiqiVideoPreview';

vi.mock('@/features/assets/application/assetMediaStorage', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/assets/application/assetMediaStorage')>(),
  getAssetDisplaySource: vi.fn(async (source: string) => source),
}));
vi.mock('./video-poster', () => ({ captureVideoPoster: vi.fn(), detectVideoAudioTrack: () => undefined, detectVideoAudioTrackFromUrl: async () => undefined }));

beforeEach(() => {
  vi.mocked(getAssetDisplaySource).mockReset().mockImplementation(async source => source);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('video node drag and playback control boundary', () => {
  it('resolves the same durable asset again after a failed load when retry is clicked', async () => {
    vi.mocked(getAssetDisplaySource).mockRejectedValueOnce(new Error('Asset temporarily unavailable'))
      .mockResolvedValueOnce('blob:recovered-video');
    const { container } = render(<SiqiVideoPreview data={{ videoUrl: 'asset-media:video/mp4:retry', aspectRatio: '16:9' }} title="片段" />);
    fireEvent.click(screen.getByRole('button', { name: '播放 片段' }));
    fireEvent.click(await screen.findByRole('button', { name: '重试加载视频' }));
    await waitFor(() => expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:recovered-video'));
    expect(getAssetDisplaySource).toHaveBeenCalledTimes(2);
  });

  it.each([0.47, 1, 2.54])('lets the playing image initiate native node dragging at zoom %s while controls remain interactive', zoom => {
    const drag = vi.fn();
    const { container } = render(<div data-testid="flow-node"><SiqiVideoPreview data={{ videoUrl: '/22.mp4', aspectRatio: '16:9' }} title="22.mp4" /></div>);
    const node = screen.getByTestId('flow-node');
    // Flow attaches its native mousedown listener below React's event delegation root.
    node.addEventListener('mousedown', event => {
      if (!(event.target as Element).closest('.nodrag')) drag();
    });
    const play = screen.getByRole('button', { name: '播放 22.mp4' });
    fireEvent.mouseDown(play);
    expect(drag).not.toHaveBeenCalled();
    fireEvent.click(play);
    const video = container.querySelector('video')!;
    expect(video.controls).toBe(true);
    Object.defineProperty(video, 'offsetHeight', { value: 288 });
    vi.spyOn(video, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 100, width: 384 * zoom, height: 288 * zoom,
      top: 100, bottom: 100 + 288 * zoom, left: 0, right: 384 * zoom, toJSON() {} });
    fireEvent.mouseDown(video, { clientY: 100 + 100 * zoom });
    expect(drag).toHaveBeenCalledOnce();
    fireEvent.mouseDown(video, { clientY: 100 + 270 * zoom });
    expect(drag).toHaveBeenCalledOnce();
    fireEvent.pause(video);
    fireEvent.mouseDown(video, { clientY: 100 + 80 * zoom });
    expect(drag).toHaveBeenCalledTimes(2);
  });

  it('returns a replaced original to static activation without a stale player', () => {
    const { container, rerender } = render(<SiqiVideoPreview data={{ videoUrl: '/old.mp4', aspectRatio: '16:9' }} title="片段" />);
    fireEvent.click(screen.getByRole('button', { name: '播放 片段' }));
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/old.mp4');
    rerender(<SiqiVideoPreview data={{ videoUrl: '/new.mp4', aspectRatio: '16:9' }} title="片段" />);
    expect(container.querySelector('video')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '播放 片段' }));
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/new.mp4');
  });

  it('keeps the player and user pause through signed URL renewal and repeated canplay', () => {
    const { container, rerender } = render(<SiqiVideoPreview data={{ videoUrl: 'https://cdn.test/clip.mp4?token=old', aspectRatio: '16:9' }} title="片段" />);
    fireEvent.click(screen.getByRole('button', { name: '播放 片段' }));
    const video = container.querySelector('video')!;
    fireEvent.canPlay(video);
    expect(video.play).toHaveBeenCalledTimes(1);
    video.currentTime = 2.5;
    fireEvent.timeUpdate(video); fireEvent.pause(video); fireEvent.canPlay(video);
    expect(video.play).toHaveBeenCalledTimes(1);
    rerender(<SiqiVideoPreview data={{ videoUrl: 'https://cdn.test/clip.mp4?token=new', aspectRatio: '16:9' }} title="片段" />);
    expect(container.querySelector('video')).toBe(video);
    Object.defineProperty(video, 'duration', { value: 12 });
    fireEvent.loadedMetadata(video); fireEvent.canPlay(video);
    expect(video.currentTime).toBe(2.5);
    expect(video.play).toHaveBeenCalledTimes(1);
  });
});
