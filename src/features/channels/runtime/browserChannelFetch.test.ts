import { afterEach, expect, it, vi } from 'vitest';
import { browserChannelFetch } from './browserChannelFetch';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('sends multipart and streaming bodies unchanged through the local bridge exactly once', async () => {
  vi.stubEnv('DEV', true); vi.stubGlobal('location', { hostname: '127.0.0.1' });
  const response = new Response('data: result\n\n', { headers: { 'content-type': 'text/event-stream' } });
  const request = vi.fn().mockResolvedValue(response); vi.stubGlobal('fetch', request);
  const body = new FormData(); body.append('image', new Blob(['image bytes']), 'image.png');
  const signal = new AbortController().signal;
  expect(await browserChannelFetch('https://provider.example/edit', { method: 'POST', headers: { Authorization: 'Bearer fixture' }, body, signal })).toBe(response);
  expect(request).toHaveBeenCalledOnce();
  const [url, init] = request.mock.calls[0];
  expect(url).toBe('/__canvas_channel_http'); expect(init.body).toBe(body); expect(init.signal).toBe(signal);
  expect(init.headers.get('authorization')).toBe('Bearer fixture');
  expect(init.headers.get('x-canvas-channel-url')).toBe('https://provider.example/edit');
  expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'same-origin' });
});

it('never falls back or repeats a submit after an ambiguous bridge failure', async () => {
  vi.stubEnv('DEV', true); vi.stubGlobal('location', { hostname: '127.0.0.1' });
  const request = vi.fn().mockResolvedValue(new Response('Upstream connection failed', { status: 502, headers: { 'x-canvas-channel-error': '1' } }));
  vi.stubGlobal('fetch', request);
  await expect(browserChannelFetch('https://provider.example/generate', { method: 'POST' })).rejects.toThrow('Upstream connection failed');
  expect(request).toHaveBeenCalledOnce();
});

it('retains direct transport for local assets/services and production hosting', async () => {
  vi.stubEnv('DEV', true); vi.stubGlobal('location', { hostname: 'localhost' });
  const request = vi.fn().mockResolvedValue(new Response('ok')); vi.stubGlobal('fetch', request);
  for (const url of ['data:image/png;base64,AA==', 'blob:http://localhost/id', 'http://127.0.0.1:8188/output', 'https://localhost/models',
    'https://192.168.1.2/models', 'https://127.0.0.2/models', 'https://10.1.2.3/models', 'https://[fd00::1]/models', 'https://model.localhost/models']) {
    await browserChannelFetch(url); expect(request).toHaveBeenLastCalledWith(url, {});
  }
  vi.stubEnv('DEV', false);
  await browserChannelFetch('https://provider.example/models');
  expect(request).toHaveBeenLastCalledWith('https://provider.example/models', {});
});
