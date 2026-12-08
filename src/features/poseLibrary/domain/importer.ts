// Ported from SIQI backend/internal/poselibrary/importer.go; persistence stays in the host service.
import { POSE_LIBRARY_ANGLES, POSE_LIBRARY_DEFAULT_BASE_URL, POSE_LIBRARY_UPSTREAM_REPO, POSE_LIMITS, type AdminPoseLibrarySource, type PoseLibraryPackPreview } from './types';

type Entry = { key: string; group: string; code: string; system: string; category: string; name: string; angle: string; thumb: string; image: string; keywords: string[] };
export const clip = (value: unknown, max: number) => Array.from(typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '').slice(0, max).join('');
export function normalizeAngle(value: unknown): string {
  const angle = clip(value, 20);
  const aliases: Record<string, string> = { front: '正面', diag: '斜侧', diagonal: '斜侧', 'three-quarter': '斜侧', '斜前': '斜侧', side: '侧面', profile: '侧面', back: '背面', rear: '背面', high: '俯视', top: '俯视', low: '仰视', bottom: '仰视' };
  return aliases[angle.toLowerCase()] || angle || '正面';
}
export const angleRank = (value: string) => { const i = (POSE_LIBRARY_ANGLES as readonly string[]).indexOf(value); return i < 0 ? POSE_LIBRARY_ANGLES.length : i; };
export const isAdultPoseSystem = (name: string) => /性感|缠绵|成人|18\+|NSFW/i.test(name);
const record = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('姿势包条目必须是对象'); return value as Record<string, unknown>; };

export function validatePoseRemoteUrl(raw: string): string {
  if (raw.length > 1200 || /[\\\u0000-\u001f]/.test(raw)) throw new Error('图片地址无效');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('图片地址无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('图片地址只支持无凭据的 HTTP/HTTPS');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || !host.includes('.') || /^(?:127|0|10)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) || /^(?:fc|fd|fe80|::)/i.test(host)) throw new Error('图片来源不能是本机或私网地址');
  return url.href;
}
export function resolvePoseRemote(baseRaw: string, reference: string): string {
  const ref = reference.trim();
  if (!ref) return '';
  if (ref.length > 600 || /[\\\u0000]/.test(ref)) throw new Error('图片路径无效');
  if (/^[a-z][a-z\d+.-]*:/i.test(ref) || ref.startsWith('//')) return validatePoseRemoteUrl(ref);
  if (!baseRaw) throw new Error('缺少图片来源地址');
  if (ref.startsWith('/') || ref.includes('..') || decodeURIComponent(ref).includes('..')) throw new Error('图片路径不能以 / 开头或包含 ..');
  return validatePoseRemoteUrl(new URL(ref, baseRaw.endsWith('/') ? baseRaw : `${baseRaw}/`).href);
}

export function parsePosePack(text: string): { format: PoseLibraryPackPreview['format']; source: Omit<AdminPoseLibrarySource, 'createdAt' | 'updatedAt'>; entries: Entry[] } {
  if (new TextEncoder().encode(text).length > POSE_LIMITS.importBytes) throw new Error('导入文件不能超过 16 MB');
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '').trim()); } catch { throw new Error('文件不是有效的 JSON'); }
  const make = (input: unknown, upstream: boolean): Entry => {
    const row = record(input); const key = clip(row[upstream ? 'id' : 'key'], 160);
    const group = upstream ? key.slice(0, key.lastIndexOf('_') > 0 ? key.lastIndexOf('_') : key.length) : clip(row.group, 160) || key;
    return { key, group, code: clip(row[upstream ? '姿势编号' : 'code'], 40), system: clip(row[upstream ? '体系' : 'system'], 80) || '未分类', category: clip(row[upstream ? '分类' : 'category'], 80) || '其他', name: clip(row[upstream ? '姿势名称' : 'name'], 160), angle: normalizeAngle(row[upstream ? '角度' : 'angle']), thumb: clip(row[upstream ? '缩略图' : 'thumb'], 601), image: clip(row[upstream ? '原图' : 'image'], 601), keywords: Array.isArray(row.keywords) ? row.keywords.map((v) => clip(v, 80)) : [] };
  };
  if (Array.isArray(raw)) {
    if (!raw.length || typeof record(raw[0]).id !== 'string' || typeof record(raw[0])['姿势名称'] !== 'string') throw new Error('不是 ai-pose-gallery-zh 的 pose-zh.json');
    if (raw.length > POSE_LIMITS.importItems) throw new Error('单次最多导入 20000 条姿势');
    return { format: 'ai-pose-gallery-zh', source: { key: 'ai-pose-gallery-zh', name: 'AI 姿势参考图库（ai-pose-gallery-zh）', attribution: '姿势素体原作者 ギア（@giaaibusi），中文整理 Anhao', homepage: POSE_LIBRARY_UPSTREAM_REPO, baseUrl: POSE_LIBRARY_DEFAULT_BASE_URL }, entries: raw.map((v) => make(v, true)) };
  }
  const pack = record(raw); const source = record(pack.source);
  if (pack.format !== 'yingce-pose-library' || pack.version !== 1 || !Array.isArray(pack.items)) throw new Error('姿势包须声明 format="yingce-pose-library"、version=1 和 items');
  if (pack.items.length > POSE_LIMITS.importItems) throw new Error('单次最多导入 20000 条姿势');
  const key = clip(source.key, 65);
  if (!/^[a-z0-9_-]{2,64}$/.test(key) || key === 'custom') throw new Error('来源 key 须为 2–64 位小写字母、数字、- 或 _，不能为 custom');
  return { format: 'yingce-pose-library', source: { key, name: clip(source.name, 120) || key, attribution: clip(source.attribution, 300), homepage: clip(source.homepage, 500), baseUrl: clip(source.baseUrl, 601) }, entries: pack.items.map((v) => make(v, false)) };
}
export function previewPoseLibraryPack(text: string): PoseLibraryPackPreview {
  const pack = parsePosePack(text); const systems = new Map<string, number>();
  for (const item of pack.entries) systems.set(item.system, (systems.get(item.system) || 0) + 1);
  return { format: pack.format, sourceName: pack.source.name, baseUrl: pack.source.baseUrl, total: pack.entries.length, systems: [...systems].map(([name, count]) => ({ name, count })) };
}
