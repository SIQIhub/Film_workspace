const MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/flac': 'flac', 'audio/pcm': 'pcm', 'audio/opus': 'opus',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
};

/** A durable media handle identifies bytes, never a user-facing filename. */
export function mediaSourceExtension(source: string, fallback = ''): string {
  try {
    const mime = source.startsWith('asset-media:') ? decodeURIComponent(source.split(':')[1] ?? '')
      : /^data:([^;,]+)/i.exec(source)?.[1];
    if (mime) return MIME_EXTENSIONS[mime.split(';')[0].toLowerCase()] || fallback;
    if (source.startsWith('blob:')) return fallback;
    const pathname = /^https?:/i.test(source) ? new URL(source).pathname : source.split(/[?#]/)[0];
    return /\.([a-z0-9]{2,5})$/i.exec(pathname)?.[1].toLowerCase() || fallback;
  } catch { return fallback; }
}

export function resolveMediaDownloadName(source: string, name = 'asset'): string {
  const extension = mediaSourceExtension(source);
  const label = /^(?:asset-media:|data:|blob:|https?:)/i.test(name) ? '' : name.trim();
  const stem = label.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\.+$/, '').trim() || 'asset';
  return extension && !/\.[a-z0-9]{2,5}$/i.test(stem) ? `${stem}.${extension}` : stem;
}
