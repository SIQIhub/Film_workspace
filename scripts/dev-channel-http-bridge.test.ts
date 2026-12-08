// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { gzipSync } from 'node:zlib';
import {
  CHANNEL_HTTP_PATH,
  channelHttpBridgePlugin,
  createChannelHttpBridge,
  isLoopbackServerHost,
  isPublicAddress,
  resolvePublicTarget,
  resolveConfiguredLocalTarget,
} from './dev-channel-http-bridge.mjs';

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});

describe('explicit local connection grants', () => {
  it('forwards only the registered origin and prefix, isolates credentials, and rejects redirects and foreign callers', async () => {
    const received: http.IncomingHttpHeaders[] = [];
    const port = await listen((request, response) => {
      received.push(request.headers);
      if (request.url?.endsWith('/redirect')) { response.writeHead(302, { Location: 'http://other.local/' }); response.end(); return; }
      response.setHeader('content-type', 'application/json'); response.setHeader('x-tt-logid', 'local-log');
      response.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
    });
    const bridge = createChannelHttpBridge();
    const bridgePort = await listen((request, response) => bridge(request, response, () => response.end()));
    const base = `http://127.0.0.1:${port}/prefix`;
    const registration = await call(bridgePort, { path: '/__canvas_channel_local', method: 'POST', headers: { ...headers(bridgePort), 'x-canvas-channel-base': base } });
    expect(registration.status).toBe(200);
    const token = JSON.parse(registration.body.toString()).token;
    const localHeaders = { ...headers(bridgePort), 'x-canvas-channel-local-token': token, 'x-canvas-channel-url': `${base}/v1/models`, authorization: 'Bearer fixture-key', cookie: 'unrelated-cookie' };
    const result = await call(bridgePort, { headers: localHeaders });
    expect(result.status).toBe(200); expect(result.headers['x-tt-logid']).toBe('local-log');
    expect(received[0].authorization).toBe('Bearer fixture-key'); expect(received[0].cookie).toBeUndefined(); expect(received[0]['x-canvas-channel-local-token']).toBeUndefined();
    for (const patch of [{ 'x-canvas-channel-url': `http://127.0.0.1:${port}/outside` }, { 'x-canvas-channel-url': 'http://127.0.0.1:1/prefix/v1/models' }, { origin: 'https://foreign.example' }, { 'x-canvas-channel-local-token': 'invalid' }]) expect((await call(bridgePort, { headers: { ...localHeaders, ...patch } })).status).toBe(403);
    expect(received).toHaveLength(1);
    expect((await call(bridgePort, { headers: { ...localHeaders, 'x-canvas-channel-url': `${base}/redirect` } })).status).toBe(502);
  });
  it('allows explicitly configured IPv6 loopback and LAN but never metadata or mixed public DNS', async () => {
    expect((await resolveConfiguredLocalTarget('http://[::1]:1234/v1')).address).toBe('::1');
    expect((await resolveConfiguredLocalTarget('http://192.168.2.3:8000/prefix')).address).toBe('192.168.2.3');
    await expect(resolveConfiguredLocalTarget('http://169.254.169.254')).rejects.toThrow('not_local');
    await expect(resolveConfiguredLocalTarget('http://test.local', async () => [{ address: '127.0.0.1', family: 4 }, { address: '8.8.8.8', family: 4 }])).rejects.toThrow('not_local');
  });
});

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

async function readBody(request: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function harness(handler: http.RequestListener, options: {
  addresses?: LookupAddress[];
  timeoutMs?: number;
  resolveDns?: () => Promise<LookupAddress[]>;
} = {}) {
  const upstreamPort = await listen(handler);
  const requests: http.RequestOptions[] = [];
  const resolveDns = vi.fn(options.resolveDns ?? (async () => options.addresses ?? [{ address: '93.184.215.14', family: 4 }]));
  // Only the test transport redirects a validated public destination to this local fixture.
  const requestTransport: typeof http.request = ((requestOptions: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    requests.push(requestOptions);
    return http.request({ ...requestOptions, protocol: 'http:', hostname: '127.0.0.1', port: upstreamPort, family: 4 }, callback);
  }) as typeof http.request;
  const bridge = createChannelHttpBridge({ resolveDns, requestHttp: requestTransport, requestHttps: requestTransport, timeoutMs: options.timeoutMs });
  const port = await listen((request, response) => bridge(request, response, () => {
    response.statusCode = 404;
    response.end('not found');
  }));
  return { port, requests, resolveDns };
}

function headers(port: number) {
  return {
    origin: `http://127.0.0.1:${port}`,
    'x-canvas-channel-request': '1',
    'x-canvas-channel-url': 'https://provider.example/v1/generate?token=test-secret',
  };
}

async function call(port: number, options: { method?: string; headers?: http.OutgoingHttpHeaders; body?: Buffer | string; path?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1', port, path: options.path ?? CHANNEL_HTTP_PATH,
      method: options.method ?? 'GET', headers: options.headers ?? headers(port),
    }, (response) => {
      void readBody(response).then((body) => resolve({ status: response.statusCode!, headers: response.headers, body }), reject);
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

describe('public destination validation', () => {
  it.each([
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.100.100.200', '127.0.0.1',
    '169.254.169.254', '172.16.2.3', '192.168.1.1', '192.0.0.1', '192.0.2.1',
    '192.88.99.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1',
    '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '::ffff:8.8.8.8', 'fc00::1', 'fe80::1', 'ff02::1', '64:ff9b::a00:1',
    '2001:db8::1', '2002:7f00:1::', '2001::a00:1', '3fff::1', 'not-an-ip',
  ])('rejects non-public destination %s', (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(['1.1.1.1', '8.8.8.8', '93.184.215.14', '2606:4700:4700::1111', '2001:4860:4860::8888'])('allows public address %s', (address) => expect(isPublicAddress(address)).toBe(true));

  it.each(['file:///test', 'ftp://example.com/a', 'https://user:secret@example.com/a', 'https://example.com/#secret', 'http://2130706433/a', 'http://[::ffff:127.0.0.1]/'])('rejects unsafe URL %s', async (url) => {
    await expect(resolvePublicTarget(url, async () => [{ address: '93.184.215.14', family: 4 }])).rejects.toThrow(/channel_bridge_/);
  });

  it('rejects a mixed public/private DNS answer instead of choosing the public one', async () => {
    await expect(resolvePublicTarget('https://provider.example', async () => [
      { address: '93.184.215.14', family: 4 }, { address: '10.1.2.3', family: 4 },
    ])).rejects.toThrow('channel_bridge_target_not_public');
  });

  it('fails closed for empty, malformed, and failed DNS results without exposing resolver errors', async () => {
    await expect(resolvePublicTarget('https://provider.example', async () => [])).rejects.toThrow('channel_bridge_target_not_public');
    await expect(resolvePublicTarget('https://provider.example', async () => [{ address: '93.184.215.14', family: 6 }])).rejects.toThrow('channel_bridge_target_not_public');
    await expect(resolvePublicTarget('https://provider.example', async () => { throw new Error('secret-url'); })).rejects.toThrow('channel_bridge_dns_failed');
  });
});

describe('local origin and method boundary', () => {
  it.each([true, '0.0.0.0', '::', '192.168.1.5', 'evil.localhost'])('disables the plugin for non-local listening host %s', (host) => {
    expect(isLoopbackServerHost(host)).toBe(false);
    const use = vi.fn();
    const plugin = channelHttpBridgePlugin();
    (plugin.configureServer as Function)({ config: { server: { host } }, middlewares: { use } });
    expect(use).not.toHaveBeenCalled();
  });

  it.each([undefined, false, 'localhost', '127.0.0.1', '::1'])('enables a loopback listener %s', (host) => expect(isLoopbackServerHost(host)).toBe(true));

  it('accepts a same-origin GET without Origin only with same-origin Fetch Metadata', async () => {
    const fixture = await harness((_request, response) => response.end('ok'));
    const requestHeaders: http.OutgoingHttpHeaders = { ...headers(fixture.port), 'sec-fetch-site': 'same-origin' };
    delete requestHeaders.origin;
    expect((await call(fixture.port, { headers: requestHeaders })).status).toBe(200);
    delete requestHeaders['sec-fetch-site'];
    expect((await call(fixture.port, { headers: requestHeaders })).status).toBe(403);
    expect(fixture.requests).toHaveLength(1);
  });

  it('rejects foreign, null, mismatching-port Origin, spoofed Host, and missing controls before DNS', async () => {
    const fixture = await harness((_request, response) => response.end('ok'));
    const base = headers(fixture.port);
    for (const patch of [
      { origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'http://127.0.0.1:1' },
      { host: `evil.localhost:${fixture.port}` }, { host: '127.0.0.1:1' },
      { 'x-canvas-channel-request': '0' },
    ]) {
      const result = await call(fixture.port, { headers: { ...base, ...patch } });
      expect(result.status).toBe(403);
      expect(result.headers['x-canvas-channel-error']).toBe('1');
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['access-control-allow-origin']).toBeUndefined();
      expect(result.body.toString()).not.toContain('test-secret');
    }
    expect(fixture.resolveDns).not.toHaveBeenCalled();
    expect(fixture.requests).toHaveLength(0);
  });

  it('rejects OPTIONS even with valid headers and does not enable CORS', async () => {
    const fixture = await harness((_request, response) => response.end('ok'));
    const result = await call(fixture.port, { method: 'OPTIONS' });
    expect(result.status).toBe(405);
    expect(result.headers['access-control-allow-origin']).toBeUndefined();
    expect(fixture.requests).toHaveLength(0);
  });

  it('rejects a non-loopback peer even if its Host and Origin look local', () => {
    const response = { setHeader: vi.fn(), on: vi.fn(), end: vi.fn(), headersSent: false };
    const fakeRequest = {
      url: CHANNEL_HTTP_PATH, method: 'GET', headers: headers(1427), rawHeaders: [],
      socket: { remoteAddress: '192.168.1.2', localAddress: '127.0.0.1', localPort: 1427 }, on: vi.fn(),
    };
    createChannelHttpBridge()(fakeRequest as unknown as http.IncomingMessage, response as unknown as http.ServerResponse, vi.fn());
    expect(response.end).toHaveBeenCalledWith(expect.stringContaining('channel_bridge_local_only'));
  });
});

describe('raw forwarding and failure semantics', () => {
  it('preserves POST multipart bytes and provider credentials while removing private and connection-nominated headers', async () => {
    const raw = Buffer.concat([Buffer.from('--abc\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\n\r\n'), Buffer.from([0, 255, 3, 10]), Buffer.from('\r\n--abc--\r\n')]);
    let receivedBody: Buffer | undefined;
    let receivedHeaders: http.IncomingHttpHeaders | undefined;
    const fixture = await harness(async (request, response) => {
      receivedHeaders = request.headers;
      receivedBody = await readBody(request);
      response.setHeader('Content-Type', 'application/json');
      response.end('{"ok":true}');
    });
    const result = await call(fixture.port, { method: 'POST', body: raw, headers: {
      ...headers(fixture.port), authorization: 'Bearer test-provider-key', 'x-api-key': 'test-key',
      'content-type': 'multipart/form-data; boundary=abc', 'content-length': String(raw.length),
      cookie: 'private=1', referer: 'http://127.0.0.1/private',
      connection: 'keep-alive, x-do-not-forward', 'x-do-not-forward': 'private',
      'x-forwarded-for': 'private', 'x-canvas-custom': 'private', 'sec-fetch-site': 'same-origin',
    } });
    expect(result.status).toBe(200);
    expect(receivedBody).toEqual(raw);
    expect(receivedHeaders).toMatchObject({ authorization: 'Bearer test-provider-key', 'x-api-key': 'test-key', 'content-type': 'multipart/form-data; boundary=abc' });
    for (const name of ['cookie', 'origin', 'referer', 'x-canvas-channel-request', 'x-canvas-channel-url', 'x-canvas-custom', 'x-do-not-forward', 'x-forwarded-for', 'sec-fetch-site']) expect(receivedHeaders?.[name]).toBeUndefined();
    expect(fixture.requests[0]).toMatchObject({ protocol: 'https:', hostname: 'provider.example', path: '/v1/generate?token=test-secret', method: 'POST', agent: false, family: 4, autoSelectFamily: false });
    const pinnedLookup = fixture.requests[0].lookup as Function;
    const pinned = vi.fn();
    pinnedLookup('provider.example', { all: false }, pinned);
    expect(pinned).toHaveBeenCalledWith(null, '93.184.215.14', 4);
    const pinnedAll = vi.fn();
    pinnedLookup('provider.example', { all: true }, pinnedAll);
    expect(pinnedAll).toHaveBeenCalledWith(null, [{ address: '93.184.215.14', family: 4 }]);
    expect(fixture.resolveDns).toHaveBeenCalledTimes(1);
  });

  it('preserves compressed bytes and their encoding, strips cookies and upstream spoofed error markers', async () => {
    const compressed = gzipSync(Buffer.from([1, 2, 3, 0, 255]));
    const fixture = await harness((_request, response) => {
      response.writeHead(200, {
        'Content-Type': 'image/png', 'Content-Encoding': 'gzip', 'Content-Length': compressed.length,
        'Set-Cookie': 'secret=1', 'x-canvas-channel-error': '1', 'Cache-Control': 'public, max-age=999',
      });
      response.end(compressed);
    });
    const result = await call(fixture.port);
    expect(result.body).toEqual(compressed);
    expect(result.headers['content-encoding']).toBe('gzip');
    expect(result.headers['content-length']).toBe(String(compressed.length));
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(result.headers['x-canvas-channel-error']).toBeUndefined();
    expect(result.headers['cache-control']).toBe('no-store');
  });

  it('streams SSE before the upstream completes', async () => {
    let finish: (() => void) | undefined;
    const fixture = await harness((_request, response) => {
      response.setHeader('Content-Type', 'text/event-stream');
      response.write('data: first\n\n');
      finish = () => response.end('data: last\n\n');
    });
    await new Promise<void>((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: fixture.port, path: CHANNEL_HTTP_PATH, headers: headers(fixture.port) }, (response) => {
        let text = '';
        response.on('data', (chunk) => {
          text += chunk.toString();
          if (text === 'data: first\n\n') finish?.();
        });
        response.on('end', () => { expect(text).toBe('data: first\n\ndata: last\n\n'); resolve(); });
        response.on('error', reject);
      }).on('error', reject);
    });
  });

  it.each([302, 303])('marks redirect %s unknown without following it or exposing its Location or body', async (status) => {
    const fixture = await harness((_request, response) => {
      response.writeHead(status, { Location: 'https://other.example/?secret=test-secret' });
      response.end('private-redirect-body');
    });
    const result = await call(fixture.port, { method: 'POST', body: 'input' });
    expect(result.status).toBe(502);
    expect(result.headers['x-canvas-channel-error']).toBe('1');
    expect(result.headers.location).toBeUndefined();
    expect(result.body.toString()).toContain('channel_bridge_redirect_not_allowed');
    expect(result.body.toString()).not.toMatch(/test-secret|private-redirect-body/);
    expect(fixture.requests).toHaveLength(1);
  });

  it('preserves real provider HTTP errors without adding the transport error marker', async () => {
    const fixture = await harness((_request, response) => {
      response.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '10' });
      response.end('{"error":"rate limited"}');
    });
    const result = await call(fixture.port, { method: 'POST', body: 'input' });
    expect(result.status).toBe(429);
    expect(result.headers['retry-after']).toBe('10');
    expect(result.headers['x-canvas-channel-error']).toBeUndefined();
    expect(result.body.toString()).toBe('{"error":"rate limited"}');
    expect(fixture.requests).toHaveLength(1);
  });

  it('marks a post-submit disconnect as a transport error, never retries the POST, and redacts its message', async () => {
    const fixture = await harness(async (request) => {
      await readBody(request);
      request.socket.destroy();
    });
    const result = await call(fixture.port, { method: 'POST', body: 'input' });
    expect(result.status).toBe(502);
    expect(result.headers['x-canvas-channel-error']).toBe('1');
    expect(result.body.toString()).toBe('{"error":{"message":"channel_bridge_upstream_interrupted"}}');
    expect(fixture.requests).toHaveLength(1);
  });

  it('bounds requests and marks timeout without resubmitting', async () => {
    const fixture = await harness(() => {}, { timeoutMs: 40 });
    const result = await call(fixture.port, { method: 'POST', body: 'input' });
    expect(result.status).toBe(504);
    expect(result.headers['x-canvas-channel-error']).toBe('1');
    expect(result.body.toString()).toContain('channel_bridge_timeout');
    expect(fixture.requests).toHaveLength(1);
  });

  it('does not send a late POST after a request expires during DNS', async () => {
    let finishLookup!: (addresses: LookupAddress[]) => void;
    const fixture = await harness((_request, response) => response.end('unexpected'), {
      timeoutMs: 30, resolveDns: () => new Promise((resolve) => { finishLookup = resolve; }),
    });
    const result = await call(fixture.port, { method: 'POST', body: 'input' });
    expect(result.status).toBe(504);
    finishLookup([{ address: '93.184.215.14', family: 4 }]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fixture.requests).toHaveLength(0);
  });

  it('cancels the upstream stream when the browser disconnects', async () => {
    let upstreamClosed!: () => void;
    const closed = new Promise<void>((resolve) => { upstreamClosed = resolve; });
    const fixture = await harness((_request, response) => {
      response.on('close', upstreamClosed);
      response.write('first bytes');
    });
    await new Promise<void>((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port: fixture.port, path: CHANNEL_HTTP_PATH, headers: headers(fixture.port) }, (response) => {
        response.once('data', () => { response.destroy(); resolve(); });
      }).on('error', reject);
    });
    await closed;
    expect(fixture.requests).toHaveLength(1);
  });

  it('fails a truncated upstream stream instead of completing partial media', async () => {
    const fixture = await harness((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '100' });
      response.write('partial');
      setImmediate(() => response.destroy());
    });
    await expect(call(fixture.port)).rejects.toThrow();
    expect(fixture.requests).toHaveLength(1);
  });
});
