import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadPoseImage } from './media';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('pose download execution with isolated HTTP responses', () => {
  it('reads actual streamed bytes without credentials or redirects', async () => {
    const fetcher = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.enqueue(new Uint8Array([3])); controller.close(); },
    }), { headers: { 'content-type': 'image/png; charset=binary' } }));
    vi.stubGlobal('fetch', fetcher);
    const blob = await downloadPoseImage('https://example.invalid/pose.png', 3);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]); expect(blob.type).toBe('image/png');
    expect(fetcher).toHaveBeenCalledWith('https://example.invalid/pose.png', expect.objectContaining({ credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' }));
  });
  it('rejects declared and streamed overflow and reports HTTP and cross-origin failures', async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([1]), { headers: { 'content-length': '4' } }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3, 4])); }, cancel })))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetcher);
    await expect(downloadPoseImage('https://example.invalid/pose.png', 3)).rejects.toThrow('大小限制');
    await expect(downloadPoseImage('https://example.invalid/pose.png', 3)).rejects.toThrow('大小限制'); expect(cancel).toHaveBeenCalledOnce();
    await expect(downloadPoseImage('https://example.invalid/pose.png', 3)).rejects.toThrow('HTTP 404');
    await expect(downloadPoseImage('https://example.invalid/pose.png', 3)).rejects.toThrow('跨域');
  });
  it('propagates user cancellation and keeps it distinct from the download deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    })));
    const controller = new AbortController();
    const stopped = downloadPoseImage('https://example.invalid/pose.png', 3, controller.signal);
    const stoppedAssertion = expect(stopped).rejects.toMatchObject({ name: 'AbortError', message: '停止同步' });
    controller.abort(new DOMException('停止同步', 'AbortError')); await stoppedAssertion;
    const timeout = downloadPoseImage('https://example.invalid/pose.png', 3);
    const timeoutAssertion = expect(timeout).rejects.toThrow('图片下载超时');
    await vi.advanceTimersByTimeAsync(30000); await timeoutAssertion;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects pre-cancelled and unsafe sources before any request', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(); controller.abort();
    await expect(downloadPoseImage('https://example.invalid/pose.png', 3, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(downloadPoseImage('http://127.0.0.1/pose.png', 3)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
