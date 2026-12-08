import * as http from 'node:http';
import * as https from 'node:https';
import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

export const CHANNEL_HTTP_PATH = '/__canvas_channel_http';
const MAX_REQUEST_TIME_MS = 30 * 60 * 1000;
const DNS_TIMEOUT_MS = 10_000;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const HOP_HEADERS = new Set([
  'connection', 'proxy-connection', 'keep-alive', 'transfer-encoding',
  'upgrade', 'te', 'trailer', 'proxy-authenticate', 'proxy-authorization',
]);
const REQUEST_PRIVATE_HEADERS = new Set([
  'host', 'cookie', 'cookie2', 'origin', 'referer', 'forwarded', 'via', 'expect',
]);
const RESPONSE_HEADERS = new Set([
  'content-type', 'content-length', 'content-encoding', 'content-language',
  'content-disposition', 'retry-after', 'etag', 'last-modified', 'x-tt-logid',
]);

class BridgeError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function ipv6Words(address) {
  let normalized = address.toLowerCase();
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    const bytes = normalized.slice(lastColon + 1).split('.').map(Number);
    normalized = `${normalized.slice(0, lastColon)}:${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }
  const halves = normalized.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const words = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return words.map((word) => parseInt(word, 16));
}

/** Fail closed for private, special-use, mapped, and transition addresses. */
export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 192 && b === 88 && c === 99)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113));
  }
  if (family === 6) {
    const [a, b] = ipv6Words(address);
    // Global unicast only; exclude IANA special-use, documentation and 6to4.
    return (a & 0xe000) === 0x2000
      && !(a === 0x2001 && ((b & 0xfe00) === 0 || b === 0x0db8))
      && a !== 0x2002
      && !(a === 0x3fff && (b & 0xf000) === 0);
  }
  return false;
}

function isLoopbackAddress(address) {
  if (!address) return false;
  if (isIP(address) === 4) return address.split('.')[0] === '127';
  if (isIP(address) !== 6) return false;
  const words = ipv6Words(address);
  return (words.slice(0, 7).every((word) => word === 0) && words[7] === 1)
    || (words.slice(0, 5).every((word) => word === 0)
      && words[5] === 0xffff && (words[6] >> 8) === 127);
}

export function isLoopbackServerHost(host) {
  return host === undefined || host === false || host === 'localhost'
    || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function singleHeader(request, name) {
  const value = request.headers[name];
  let count = 0;
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i].toLowerCase() === name) count += 1;
  }
  return count === 1 && typeof value === 'string' ? value : undefined;
}

function validateCaller(request) {
  if (!isLoopbackAddress(request.socket.remoteAddress)
    || !isLoopbackAddress(request.socket.localAddress)) {
    throw new BridgeError(403, 'channel_bridge_local_only');
  }
  const host = singleHeader(request, 'host');
  let localUrl;
  try {
    const protocol = request.socket.encrypted ? 'https:' : 'http:';
    localUrl = new URL(`${protocol}//${host ?? ''}`);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(localUrl.hostname)
      || localUrl.username || localUrl.password || localUrl.pathname !== '/'
      || localUrl.search || localUrl.hash || localUrl.host !== host?.toLowerCase()
      || Number(localUrl.port || (protocol === 'https:' ? 443 : 80)) !== request.socket.localPort) {
      throw new Error();
    }
  } catch {
    throw new BridgeError(403, 'channel_bridge_invalid_host');
  }
  const origin = singleHeader(request, 'origin');
  const hasOrigin = request.rawHeaders.some((value, i) => i % 2 === 0 && value.toLowerCase() === 'origin');
  if (hasOrigin ? origin !== localUrl.origin : singleHeader(request, 'sec-fetch-site') !== 'same-origin') {
    throw new BridgeError(403, 'channel_bridge_invalid_origin');
  }
  if (singleHeader(request, 'x-canvas-channel-request') !== '1') {
    throw new BridgeError(403, 'channel_bridge_missing_control');
  }
  if (!METHODS.has(request.method)) {
    throw new BridgeError(405, 'channel_bridge_method_not_allowed');
  }
}

async function resolveAddresses(hostname, resolveDns) {
  const literalFamily = isIP(hostname);
  let addresses;
  let timer;
  try {
    addresses = literalFamily ? [{ address: hostname, family: literalFamily }]
      : await Promise.race([
        resolveDns(hostname, { all: true, verbatim: true }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new BridgeError(504, 'channel_bridge_dns_timeout')), DNS_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError(502, 'channel_bridge_dns_failed');
  } finally {
    clearTimeout(timer);
  }
  return addresses;
}

export async function resolvePublicTarget(rawUrl, resolveDns = lookup) {
  let url;
  try {
    if (typeof rawUrl !== 'string' || rawUrl.length > 16_384) throw new Error();
    url = new URL(rawUrl);
    if (!['http:', 'https:'].includes(url.protocol)
      || url.username || url.password || url.hash) throw new Error();
  } catch {
    throw new BridgeError(400, 'channel_bridge_invalid_target');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await resolveAddresses(hostname, resolveDns);
  if (!Array.isArray(addresses) || addresses.length === 0
    || addresses.some(({ address, family }) => !isPublicAddress(address) || isIP(address) !== family)) {
    throw new BridgeError(403, 'channel_bridge_target_not_public');
  }
  return { url, hostname, address: addresses[0].address, family: addresses[0].family };
}


export async function resolveConfiguredLocalTarget(raw, resolveDns = lookup) {
  let url;
  try {
    url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search || url.port === '0') throw new Error();
  } catch { throw new BridgeError(400, 'channel_bridge_invalid_local_connection'); }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await resolveAddresses(hostname, resolveDns);
  const allowed = (address) => {
    if (isLoopbackAddress(address)) return true;
    if (isIP(address) === 4) {
      const [a, b] = address.split('.').map(Number);
      return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
    }
    return isIP(address) === 6 && (ipv6Words(address)[0] & 0xfe00) === 0xfc00;
  };
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(item => !allowed(item.address) || isIP(item.address) !== item.family)) throw new BridgeError(403, 'channel_bridge_target_not_local');
  return { url, hostname, ...addresses[0] };
}

function connectionHeaders(headers) {
  const value = headers.connection;
  return new Set((Array.isArray(value) ? value.join(',') : value ?? '')
    .split(',').map((name) => name.trim().toLowerCase()).filter(Boolean));
}

function forwardRequestHeaders(headers) {
  const blocked = connectionHeaders(headers);
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_HEADERS.has(name) && !REQUEST_PRIVATE_HEADERS.has(name)
      && !blocked.has(name) && !name.startsWith('x-canvas-')
      && !name.startsWith('x-forwarded-') && !name.startsWith('sec-')) {
      result[name] = value;
    }
  }
  return result;
}

function forwardResponseHeaders(headers, response) {
  const blocked = connectionHeaders(headers);
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && RESPONSE_HEADERS.has(name) && !blocked.has(name)) {
      response.setHeader(name, value);
    }
  }
  response.setHeader('Cache-Control', 'no-store');
}

/** Dependencies are injectable for isolated tests; the Vite plugin always uses Node defaults. */
export function createChannelHttpBridge({
  resolveDns = lookup,
  requestHttp = http.request,
  requestHttps = https.request,
  timeoutMs = MAX_REQUEST_TIME_MS,
} = {}) {
  const localGrants = new Map();
  return function channelHttpBridge(request, response, next) {
    if (request.url !== CHANNEL_HTTP_PATH && request.url !== '/__canvas_channel_local') return next();
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    let upstream;
    let upstreamResponse;
    let settled = false;
    let timer;

    const stop = () => {
      settled = true;
      clearTimeout(timer);
      upstream?.destroy();
      upstreamResponse?.destroy();
    };
    const fail = (status, code) => {
      if (settled) return;
      stop();
      // A partially delivered response must fail its stream, not look like a complete result.
      if (response.headersSent) {
        response.destroy();
      } else {
        response.statusCode = status;
        response.setHeader('x-canvas-channel-error', '1');
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify({ error: { message: code } }));
      }
    };
    request.on('aborted', stop);
    request.on('error', () => fail(400, 'channel_bridge_request_interrupted'));
    response.on('close', stop);
    timer = setTimeout(() => fail(504, 'channel_bridge_timeout'), Math.min(timeoutMs, MAX_REQUEST_TIME_MS));
    timer.unref?.();

    void (async () => {
      try {
        validateCaller(request);
        const origin = request.headers.origin || `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
        if (request.url === '/__canvas_channel_local') {
          if (request.method !== 'POST') throw new BridgeError(405, 'channel_bridge_method_not_allowed');
          const base = singleHeader(request, 'x-canvas-channel-base');
          const target = await resolveConfiguredLocalTarget(base, resolveDns);
          if (settled || request.aborted || response.destroyed) return;
          for (const [token, grant] of localGrants) if (grant.expires <= Date.now()) localGrants.delete(token);
          if (localGrants.size >= 500) throw new BridgeError(429, 'channel_bridge_too_many_connections');
          const token = randomUUID();
          localGrants.set(token, { ...target, origin, expires: Date.now() + 5 * 60_000 });
          clearTimeout(timer); settled = true;
          response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ token })); return;
        }
        const localToken = singleHeader(request, 'x-canvas-channel-local-token');
        let target;
        if (localToken) {
          const grant = localGrants.get(localToken);
          if (!grant || grant.origin !== origin || grant.expires <= Date.now()) throw new BridgeError(403, 'channel_bridge_local_connection_expired');
          const url = new URL(singleHeader(request, 'x-canvas-channel-url'));
          const prefix = grant.url.pathname.replace(/\/+$/, '');
          if (url.username || url.password || url.hash || url.origin !== grant.url.origin || (prefix && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) throw new BridgeError(403, 'channel_bridge_outside_configured_connection');
          target = { ...grant, url };
        } else target = await resolvePublicTarget(singleHeader(request, 'x-canvas-channel-url'), resolveDns);
        if (settled || request.aborted || response.destroyed) return;
        const createRequest = target.url.protocol === 'https:' ? requestHttps : requestHttp;
        upstream = createRequest({
          protocol: target.url.protocol,
          hostname: target.hostname,
          port: target.url.port || undefined,
          path: `${target.url.pathname}${target.url.search}`,
          method: request.method,
          headers: forwardRequestHeaders(request.headers),
          // Disable pooled sockets: every request uses the address just validated above.
          agent: false,
          family: target.family,
          autoSelectFamily: false,
          lookup: (_hostname, options, callback) => {
            const pinned = { address: target.address, family: target.family };
            if (options?.all) callback(null, [pinned]);
            else callback(null, pinned.address, pinned.family);
          },
        }, (incoming) => {
          upstreamResponse = incoming;
          if (settled) {
            incoming.destroy();
            return;
          }
          response.statusCode = incoming.statusCode || 502;
          incoming.on('error', () => fail(502, 'channel_bridge_response_interrupted'));
          incoming.on('aborted', () => fail(502, 'channel_bridge_response_interrupted'));
          if (response.statusCode >= 300 && response.statusCode < 400) {
            // Never follow redirects or pass their URL to a browser with provider credentials.
            // A POST redirect can mean the provider already accepted the job, so this is unknown.
            fail(502, 'channel_bridge_redirect_not_allowed');
            return;
          }
          forwardResponseHeaders(incoming.headers, response);
          response.flushHeaders();
          incoming.pipe(response);
        });
        upstream.on('error', () => fail(502, 'channel_bridge_upstream_interrupted'));
        request.pipe(upstream);
      } catch (error) {
        if (error instanceof BridgeError) fail(error.status, error.message);
        else fail(502, 'channel_bridge_upstream_interrupted');
      }
    })();
  };
}

export function channelHttpBridgePlugin() {
  return {
    name: 'canvas-local-channel-http',
    configureServer(server) {
      if (isLoopbackServerHost(server.config.server.host)) {
        server.middlewares.use(createChannelHttpBridge());
      }
    },
    configurePreviewServer(server) {
      if (isLoopbackServerHost(server.config.preview.host)) {
        server.middlewares.use(createChannelHttpBridge());
      }
    },
  };
}
