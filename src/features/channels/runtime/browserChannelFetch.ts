const localGrants = new Map<string, { token: string; expires: number }>();
export async function browserChannelFetch(url: string, init: RequestInit = {}, configuredLocalBase?: string): Promise<Response> {
  const localDevelopment = import.meta.env.DEV && typeof location !== 'undefined'
    && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (!localDevelopment || !/^https?:/.test(url)) return fetch(url, init);
  const host = new URL(url).hostname;
  const local = !host.includes('.') || host.endsWith('.localhost') || host.endsWith('.local')
    || host.startsWith('[') || /^(\d+\.){3}\d+$/.test(host);
  if (local && !configuredLocalBase) return fetch(url, init);
  if (!configuredLocalBase && !url.startsWith('https://')) return fetch(url, init);
  const headers = new Headers(init.headers);
  if (configuredLocalBase) {
    const base = new URL(configuredLocalBase), target = new URL(url);
    const prefix = base.pathname.replace(/\/+$/, '');
    if (base.origin !== target.origin || (prefix && target.pathname !== prefix && !target.pathname.startsWith(`${prefix}/`))) throw new Error('本地请求越过已配置连接范围');
    let grant = localGrants.get(base.href);
    if (!grant || grant.expires < Date.now()) {
      const response = await fetch('/__canvas_channel_local', { method: 'POST', headers: {
        'x-canvas-channel-request': '1', 'x-canvas-channel-base': base.href,
      }, credentials: 'omit', redirect: 'error', signal: init.signal });
      if (!response.ok) throw new Error(`本地连接登记失败：${await response.text()}`);
      const value = await response.json() as { token: string };
      grant = { token: value.token, expires: Date.now() + 4 * 60_000 }; localGrants.set(base.href, grant);
    }
    headers.set('x-canvas-channel-local-token', grant.token);
  }
  headers.set('x-canvas-channel-request', '1');
  headers.set('x-canvas-channel-url', url);
  const response = await fetch('/__canvas_channel_http', { ...init, headers,
    credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'same-origin' });
  if (response.headers.get('x-canvas-channel-error') === '1') throw new Error(await response.text());
  return response;
}
