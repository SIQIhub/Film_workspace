import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse, request } from 'node:http';
import type { LookupAddress } from 'node:dns';

export const CHANNEL_HTTP_PATH: string;
export function isPublicAddress(address: string): boolean;
export function isLoopbackServerHost(host: string | boolean | undefined): boolean;
type ResolveDns = (hostname: string, options: { all: true; verbatim: true }) => Promise<LookupAddress[]>;
export function resolvePublicTarget(rawUrl: string | undefined, resolveDns?: ResolveDns): Promise<{
  url: URL; hostname: string; address: string; family: number;
}>;
export function createChannelHttpBridge(options?: {
  resolveDns?: ResolveDns;
  requestHttp?: typeof request;
  requestHttps?: typeof request;
  timeoutMs?: number;
}): (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
export function channelHttpBridgePlugin(): Plugin;
