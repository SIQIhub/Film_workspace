export function isMiniMaxChinaApiRoot(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return (url.origin === 'https://api.minimax.cn' || url.origin === 'https://api.minimaxi.com')
    && !url.username && !url.password && !url.search && !url.hash && /^\/(?:v1\/?)?$/.test(url.pathname);
}

export function isMiniMaxApiRoot(value: string): boolean {
  if (isMiniMaxChinaApiRoot(value)) return true;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return url.origin === 'https://api.minimax.io' && !url.username && !url.password
    && !url.search && !url.hash && /^\/(?:v1\/?)?$/.test(url.pathname);
}

export const miniMaxH3ImageIds = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'] as const;

export function isMiniMaxH3ImageModel(id: string): boolean {
  return miniMaxH3ImageIds.some((modelId) => modelId === id);
}
