import { useEffect, useState } from 'react';
import { resolvePluginMedia } from './media';
export function usePluginMedia(source: string | undefined) {
  const [value, setValue] = useState({ source: '', url: '', error: '' });
  useEffect(() => {
    let active = true;
    if (source) void resolvePluginMedia(source).then(url => { if (active) setValue({ source, url, error: '' }); }, error => { if (active) setValue({ source, url: '', error: error instanceof Error ? error.message : '素材无法读取' }); });
    return () => { active = false; };
  }, [source]);
  return source && source === value.source ? value : { source: source ?? '', url: '', error: '' };
}
