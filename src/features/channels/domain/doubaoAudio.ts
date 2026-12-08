import type { JobInput, JsonValue } from '../runtime/types';

export const audioFormatMime: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', pcm: 'audio/pcm', ogg_opus: 'audio/ogg' };
export function normalizeDoubaoAudioParams(params: Record<string, JsonValue>): void {
  const format = String(params.format ?? 'wav');
  if (!audioFormatMime[format]) throw new Error('音频格式不受支持');
  const defaults: Record<string, number> = { wav: 40000, pcm: 40000, mp3: 44100, ogg_opus: 48000 };
  if (params.sample_rate === undefined || params.sample_rate === 'auto') params.sample_rate = defaults[format];
  const rates = format === 'ogg_opus' ? [48000] : format === 'mp3' ? [8000, 16000, 24000, 32000, 44100, 48000] : [8000, 16000, 24000, 32000, 40000, 44100, 48000];
  if (!rates.includes(Number(params.sample_rate))) throw new Error(`${format} 不支持采样率 ${params.sample_rate}`);
}
export function doubaoAudioReferences(job: JobInput, values: string[], speaker: unknown, summaries = false): JsonValue[] {
  if ([...job.prompt].length > 3000) throw new Error('音频提示词最多 3000 字');
  const audio = job.refs.filter(ref => ref.kind === 'audio');
  const images = job.refs.filter(ref => ref.kind === 'image');
  const speakers = typeof speaker === 'string' && speaker.trim() ? [speaker.trim()] : [];
  if (audio.length + speakers.length > 3 || images.length > 1 || job.refs.some(ref => ref.kind === 'video')) throw new Error('最多引用 3 段音频或音色，或者 1 张图片');
  if (images.length && (audio.length || speakers.length)) throw new Error('参考图片不能与参考音频或音色 ID 同时使用');
  for (const match of job.prompt.matchAll(/@音频(\d+)/g)) if (Number(match[1]) < 1 || Number(match[1]) > audio.length + speakers.length) throw new Error(`引用 ${match[0]} 不存在，请按参考顺序编号`);
  const references: JsonValue[] = job.refs.map((ref, index) => {
    if (summaries) return { [ref.kind === 'audio' ? 'audio_data' : 'image_data']: values[index] };
    const data = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(values[index]);
    if (!data) throw new Error('参考素材未读取为有效的 Base64 数据');
    const allowed = ref.kind === 'image' ? ['image/jpeg', 'image/png', 'image/webp'] : ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/pcm', 'audio/ogg', 'audio/opus'];
    if (!allowed.includes(data[1].toLowerCase())) throw new Error(`不支持的参考格式：${data[1]}`);
    const encoded = data[2].replace(/\s/g, '');
    const bytes = encoded.length * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
    if (bytes > 10 * 1024 * 1024) throw new Error('每份参考素材不能超过 10MB');
    if (ref.kind === 'audio' && ref.durationSeconds !== undefined && (ref.durationSeconds <= 0 || ref.durationSeconds > 30)) throw new Error('每段参考音频必须为 0–30 秒');
    if (data[1] === 'audio/ogg' && !atob(encoded.slice(0, 256)).includes('OpusHead')) throw new Error('OGG 参考音频必须使用 Opus 编码');
    return { [ref.kind === 'audio' ? 'audio_data' : 'image_data']: encoded };
  });
  return [...references, ...speakers.map(id => ({ speaker: id }))];
}

export function detectAudioMime(data: string, format?: string): string {
  const header = atob(data.replace(/\s/g, '').slice(0, 64));
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WAVE') return 'audio/wav';
  if (header.startsWith('OggS')) return 'audio/ogg';
  if (header.startsWith('fLaC')) return 'audio/flac';
  if (header.startsWith('ID3') || (header.charCodeAt(0) === 255 && (header.charCodeAt(1) & 0xe0) === 0xe0)) return 'audio/mpeg';
  return audioFormatMime[format ?? ''] ?? 'application/octet-stream';
}

export function pcmReferenceDuration(source: string, params: Record<string, JsonValue>): number | undefined {
  if (!source.startsWith('data:audio/pcm;')) return;
  const rate = Number(params.reference_pcm_sample_rate), channels = Number(params.reference_pcm_channels), bits = Number(params.reference_pcm_bits);
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000 || !Number.isInteger(channels) || channels < 1 || channels > 8 || ![8, 16, 24, 32].includes(bits)) throw new Error('PCM 无文件头，请在高级参数填写参考音频的采样率、声道数和位深');
  const base64 = source.slice(source.indexOf(',') + 1).replace(/\s/g, '');
  const bytes = base64.length * 3 / 4 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  return bytes / (rate * channels * bits / 8);
}
