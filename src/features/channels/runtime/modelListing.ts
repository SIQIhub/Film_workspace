import type { CatalogEntry } from '../domain/modelCatalog';
import { getPathValues } from '../domain/response';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const strings = (values: unknown[]): string[] => values.flatMap(value => Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
  .filter((value): value is string => typeof value === 'string');
function modelModalities(row: ObjectValue, metadata: ObjectValue): string[] {
  const outputs = strings([record(row.modalities).output_modalities, row.output_modalities, record(row.inference_metadata).response_modality]);
  const values = outputs.length ? outputs : strings([row.modalities, row.domain, row.capabilities, metadata.category, row.model_type, row.type, row.supportedGenerationMethods]);
  const categories: Record<string, string> = {
    text: 'chat', chat: 'chat', llm: 'chat', vlm: 'chat', tg: 'chat', vu: 'chat', reasoning: 'chat', textgeneration: 'chat',
    imagegeneration: 'image', ig: 'image', videogeneration: 'video', vg: 'video',
    '3d': 'model', '3dgeneration': 'model', embedcontent: 'embedding',
  };
  return [...new Set(values.filter(value => !['model', 'generatecontent'].includes(value.toLowerCase())).map(value => {
    const lower = value.toLowerCase();
    return categories[lower] ?? (/-(?:to-)?image$/.test(lower) ? 'image' : /-(?:to-)?video$/.test(lower) ? 'video'
      : /-(?:to-)?(?:audio|speech)$/.test(lower) ? 'audio' : /-to-3d$/.test(lower) ? 'model' : lower);
  }))];
}
export function parseModelPage(payload: unknown, url: string, now = new Date()): { entries: CatalogEntry[]; next?: string } {
  const root = record(payload);
  if (root.success === false) throw new Error(String(root.message ?? root.code ?? '模型目录请求失败'));
  const output = record(root.output);
  const rows = [root.data, root.models, output.models].find(Array.isArray) as unknown[] | undefined;
  if (!rows) throw new Error('上游未返回可识别的模型目录');
  const entries = rows.map(value => {
    const row = record(value), metadata = record(row.metadata);
    const id = [row.id, row.model, row.endpoint_id, row.key, row.name].find(value => typeof value === 'string' && value.length) as string | undefined;
    if (!id) throw new Error('模型目录存在缺少 ID 的条目，未替换上次结果');
    const ppio = new URL(url).pathname.endsWith('/openai/v1/models');
    const rawStatus = String(row.lifecycle ?? (ppio ? ({ 1: 'active', 3: 'upcoming', 4: 'retired' } as Record<string, string>)[String(row.status)] : row.status) ?? metadata.status ?? '').toLowerCase();
    // Alibaba's nested deployment-specific offline map does not prove retirement of the whole model.
    const offline = record(row.inference_offline_info).offline_time;
    const retirement = row.retirement_date ?? row.retired_at ?? row.retires_at ?? row.shutdown_date ?? offline;
    const retirementDate = typeof retirement === 'string' && Number.isFinite(Date.parse(retirement)) ? retirement : undefined;
    const retirementTime = retirementDate && /^\d{4}-\d{2}-\d{2}$/.test(retirementDate)
      ? Date.parse(`${retirementDate}T23:59:59.999Z`) : retirementDate && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(retirementDate) ? Date.parse(retirementDate) : undefined;
    const ended = retirementTime !== undefined && retirementTime <= now.getTime();
    const explicitLifecycle = ['retired', 'removed', 'discontinued', 'offline'].includes(rawStatus) ? 'retired'
      : ['deprecated', 'legacy', 'retiring'].includes(rawStatus) ? 'deprecated'
      : ['active', 'available', 'online', 'published'].includes(rawStatus) ? 'active' : 'unknown';
    // Anthropic documents retires_at as a scheduled date; lifecycle remains authoritative.
    const authoritative = new URL(url).hostname === 'api.anthropic.com' && typeof row.lifecycle === 'string' && explicitLifecycle !== 'unknown';
    const lifecycle: CatalogEntry['lifecycle'] = authoritative ? explicitLifecycle : ended ? 'retired'
      : explicitLifecycle === 'retired' ? 'retired' : retirementDate ? 'deprecated' : explicitLifecycle;
    const label = [row.displayName, row.display_name, metadata.display_name, row.model ? row.name : undefined, row.title]
      .find((value): value is string => typeof value === 'string' && value.length > 0);
    return { id: id.replace(/^models\//, ''), label,
      modalities: modelModalities(row, metadata), lifecycle, retirementDate,
      access: row.available === false || row.authorized === false || ['upcoming', 'unavailable', 'maintenance'].includes(rawStatus) ? 'denied' as const : 'listed' as const,
      support: 'unconfigured' as const, sources: [url], ...(typeof row.state === 'string' ? { loaded: row.state === 'loaded' } : Array.isArray(row.loaded_instances) ? { loaded: row.loaded_instances.length > 0 } : {}) };
  });
  const nextUrl = new URL(url);
  let more = false;
  if (typeof root.nextPageToken === 'string' && root.nextPageToken) { nextUrl.searchParams.set('pageToken', root.nextPageToken); more = true; }
  else if (root.has_more === true || typeof root.next_cursor === 'string' && root.next_cursor) {
    const cursor = root.next_cursor ?? root.last_id;
    if (typeof cursor !== 'string' || !cursor) throw new Error('模型目录仍有下一页，但未提供分页游标');
    nextUrl.searchParams.set(root.next_cursor ? 'cursor' : 'after_id', cursor); more = true;
  } else if (typeof output.total === 'number') {
    const size = Number(output.page_size ?? nextUrl.searchParams.get('page_size') ?? rows.length);
    const page = Number(output.page_no ?? nextUrl.searchParams.get('page_no') ?? 1);
    if (!Number.isInteger(output.total) || output.total < 0 || !Number.isInteger(page) || page < 1 || (output.total > 0 && (!Number.isInteger(size) || size < 1))) throw new Error('模型分页元数据无效');
    if (page * size < output.total) {
      if (!size || !rows.length) throw new Error('模型分页未完整返回');
      nextUrl.searchParams.set('page_no', String(page + 1)); nextUrl.searchParams.set('page_size', String(size)); more = true;
    }
  }
  // Never follow upstream-provided links with credentials to another host.
  const nextLink = getPathValues(payload, 'links.next')[0] ?? root.next;
  if (!more && typeof nextLink === 'string' && nextLink) {
    const linked = new URL(nextLink, url);
    if (linked.origin !== nextUrl.origin || linked.pathname !== nextUrl.pathname || linked.username || linked.password) throw new Error('模型目录分页地址越过当前接口范围');
    return { entries, next: linked.href };
  }
  return { entries, ...(more ? { next: nextUrl.href } : {}) };
}
