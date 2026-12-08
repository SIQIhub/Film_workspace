import type { ChannelCapability } from './channelCapabilities';
import type { ChannelProfileV2 } from '../domain/profile';
import { isMiniMaxChinaApiRoot } from '../domain/miniMax';
import { miniMaxMPlanProfile } from '../presets/miniMaxMPlan';

export function miniMaxPlanCatalog(baseUrl: string, auth: ChannelProfileV2['auth']): ChannelProfileV2 | undefined {
  if (auth.type === 'bearer' && isMiniMaxChinaApiRoot(baseUrl)) return miniMaxMPlanProfile;
}

/** Keep the upstream result separate from models listed in the provider's plan documentation. */
export function catalogAdditions(reported: readonly string[], catalog?: ChannelProfileV2): string[] {
  return catalog?.models.map((model) => model.id).filter((id) => !reported.includes(id)) ?? [];
}

/** A suggestion for review, never an executable protocol or a verified upstream capability. */
export function suggestModelCapability(id: string): ChannelCapability {
  if (/(?:tts|speech|audio|voice|whisper|music|suno)/i.test(id)) return 'audio';
  if (/(?:seedance|video|sora|veo|kling|vidu|wan[-_.]?\d|hailuo)/i.test(id)) return 'video';
  if (/(?:image|dall-e|flux|stable-diffusion|seedream|imagen|recraft)/i.test(id)) return 'image';
  if (/(?:hunyuan.?3d|trellis|tripo|mesh|3d)/i.test(id)) return 'model';
  return 'chat';
}


import { TemplateAdapter, type HttpTransport } from '../runtime/templateAdapter';
import type { ChannelError } from '../runtime/types';
import { catalogScope, selectableCatalogEntry, type CatalogEntry, type ModelCatalog } from '../domain/modelCatalog';
import { resolveChannelEndpoint } from '../domain/template';
import { connectionTemplate, officialCatalogSources, parseOfficialCatalogDocument, applyPlanLifecycle } from './supplierCatalog';

export type ModelDiscoveryResult = { ok: true; models: string[]; catalog?: ModelCatalog; authenticated?: boolean; retained?: boolean }
  | { ok: false; error: ChannelError };
const lifecycleSource = (source: string): boolean => /deprecat|depreciat|changelog|updates|announcement/i.test(new URL(source).pathname);
export async function discoverChannelModels(profile: ChannelProfileV2, credential: string,
  http: HttpTransport, readDocument: (url: string, signal?: AbortSignal) => Promise<string>, signal?: AbortSignal): Promise<ModelDiscoveryResult> {
  const template = connectionTemplate(profile);
  const owner = profile.connection ?? template?.connection;
  const service = owner?.service ?? template?.connection?.service;
  const sources = owner?.local || owner?.vendor === 'custom' ? []
    : ['doubao-voice', 'mediakit'].includes(service ?? '') ? template?.docsUrl ? [template.docsUrl] : []
    : [...(officialCatalogSources[owner?.vendor ?? ''] ?? [])];
  const discoveryProfile = structuredClone(profile);
  const vendor = owner?.vendor;
  if (vendor === 'fal') {
    discoveryProfile.baseUrl = 'https://api.fal.ai'; discoveryProfile.auth = { type: 'none' }; discoveryProfile.headers = {};
    discoveryProfile.operations['models.list'] = { method: 'GET', path: '/v1/models?limit=100', body: 'none', response: { mode: 'sync', outputs: [] } };
  }
  if (vendor === 'alibaba') {
    const host = new URL(discoveryProfile.baseUrl).hostname;
    const workspaceHost = /^[^.]+\.[^.]+\.maas\.aliyuncs\.com$/i.test(host) && !host.startsWith('trial.');
    if (workspaceHost || host === 'dashscope-us.aliyuncs.com') {
      discoveryProfile.operations['models.list'] = { method: 'GET', path: '/api/v1/models?page_no=1&page_size=100', body: 'none', response: { mode: 'sync', outputs: [] } };
    }
  }
  if (vendor === 'volcengine' && service === 'ark' || vendor === 'byteplus') {
    discoveryProfile.operations['models.list'] = { method: 'GET', path: '/api/v3/models', body: 'none', response: { mode: 'sync', outputs: [] } };
  }
  const entries = new Map<string, CatalogEntry>();
  const apiEntries = new Map<string, CatalogEntry>();
  const declared = new Set([...(template?.models ?? []), ...profile.models].map(model => model.id));
  const warnings: string[] = [];
  const readSources: string[] = [];
  let authenticated = false;
  let complete = true;
  let listingSucceeded = false;
  let currentCatalog = false;
  if (vendor === 'alibaba' && !discoveryProfile.operations['models.list']) {
    complete = false;
    warnings.push('当前地址没有已核实的模型枚举接口；官方页面仅提供部分型号，目录不完整且账号权限未验证');
  }
  if (discoveryProfile.operations['models.list']) {
    const result = await new TemplateAdapter({ profile: discoveryProfile, apiKey: vendor === 'fal' ? '' : credential,
      http, resolveRef: async () => { throw new Error('目录请求不能读取素材'); } }).listModels(signal);
    if (!result.ok) {
      if (owner?.local) return { ok: false, error: { ...result.error, message: result.error.category === 'network' ? '本地模型服务离线或无法连接，请检查已配置地址和端口' : result.error.message } };
      if (!sources.length || ![404, 405].includes(result.error.status ?? 0)) return result;
      complete = false;
      warnings.push('此连接不提供模型枚举接口，使用官方公开目录；账号权限未验证');
    } else {
      listingSucceeded = true;
      currentCatalog = true;
      for (const entry of result.entries) {
        const item = owner?.local ? { ...entry, lifecycle: 'unknown' as const, retirementDate: undefined } : entry;
        entries.set(entry.id, item);
        apiEntries.set(entry.id, item);
      }
      authenticated = vendor !== 'fal' && discoveryProfile.auth.type !== 'none';
      readSources.push(resolveChannelEndpoint(new URL(discoveryProfile.baseUrl), discoveryProfile.operations['models.list']!.path, 'base').href,
        ...result.entries.flatMap(entry => entry.sources));
    }
    if (owner?.runtime === 'ollama') {
      const running = structuredClone(discoveryProfile); running.operations['models.list']!.path = '/api/ps';
      const result = await new TemplateAdapter({ profile: running, apiKey: credential, http, resolveRef: async () => '' }).listModels(signal);
      if (result.ok) for (const entry of entries.values()) entry.loaded = result.models.includes(entry.id);
      else warnings.push('运行状态读取失败，未把模型判定为不存在');
    }
  }
  if (template && ['doubao-voice', 'mediakit'].includes(service ?? '')) {
    currentCatalog = true;
    for (const model of template.models) if (!entries.has(model.id)) entries.set(model.id, {
      id: model.id, label: model.label, modalities: model.operations, lifecycle: 'unknown', access: 'unknown', support: 'supported',
      sources: template.docsUrl ? [template.docsUrl] : [],
    });
    if (!sources.length) { complete = false; warnings.push('仅保留已配置工具，未取得官方目录来源；账号权限未验证'); }
  }
  const documents = await Promise.allSettled(sources.map(async source => ({ source, text: await readDocument(source, signal) })));
  if (vendor === 'ppio') {
    const index = documents.find(result => result.status === 'fulfilled' && result.value.source.endsWith('/llms.txt'));
    if (index?.status === 'fulfilled') {
      const pages = [...new Set([...index.value.text.matchAll(/https:\/\/ppio\.com\/docs\/(?:models|model)\/reference-[\w-]+\.md/g)].map(match => match[0]))]
        .filter(url => !/reference-(?:llm-|authentication|error-code|task-|upload|download)/.test(url));
      // Only the supplier's documented model pages are followed; no arbitrary links or credential forwarding.
      for (let start = 0; start < pages.length; start += 8) {
        const batch = pages.slice(start, start + 8); sources.push(...batch);
        documents.push(...await Promise.allSettled(batch.map(async source => ({ source, text: await readDocument(source, signal) }))));
      }
    }
  }
  const fetched: { source: string; text: string }[] = [];
  for (const [index, result] of documents.entries()) {
    if (result.status === 'rejected') { complete = false; warnings.push(`官方目录读取失败：${sources[index]}`); }
    else fetched.push(result.value);
  }
  // Build the present catalog before applying historical notices; replacements never become retired entries.
  fetched.sort((left, right) => Number(lifecycleSource(left.source)) - Number(lifecycleSource(right.source)));
  for (const document of fetched) {
    readSources.push(document.source);
    if (document.source.endsWith('/llms.txt')) continue;
    const notice = lifecycleSource(document.source);
    const parsed = parseOfficialCatalogDocument(document.text, document.source);
    if (!notice && parsed.length) currentCatalog = true;
    if (!parsed.length && !notice && !['doubao-voice', 'mediakit'].includes(service ?? '')) {
      complete = false; warnings.push(`官方页面未提供可解析的模型清单：${document.source}`);
    }
    for (const entry of parsed) {
      const old = entries.get(entry.id);
      const accountCatalog = vendor === 'byteplus' || vendor === 'volcengine' && service === 'ark';
      if (!old && (notice || listingSucceeded && (accountCatalog || !declared.has(entry.id)))) continue;
      const api = apiEntries.get(entry.id);
      entries.set(entry.id, old ? {
        ...old,
        label: old.label ?? entry.label,
        modalities: api?.modalities.length ? api.modalities : [...new Set([...old.modalities, ...entry.modalities])],
        ...(entry.lifecycle !== 'unknown' && (!api || api.lifecycle === 'unknown')
          ? { lifecycle: entry.lifecycle, retirementDate: entry.retirementDate, aliasOf: entry.aliasOf } : {}),
        ...(!api && entry.access === 'denied' ? { access: entry.access } : {}),
        sources: [...new Set([...old.sources, ...entry.sources])],
      } : entry);
    }
  }
  const scope = catalogScope(profile.baseUrl, profile.connection);
  const previous = profile.catalog?.scope === scope ? profile.catalog : undefined;
  if (!currentCatalog) {
    if (previous) return { ok: true, models: previous.entries.filter(selectableCatalogEntry).map(entry => entry.id),
      catalog: { ...previous, complete: false, warnings }, authenticated, retained: true };
    return { ok: false, error: { category: 'validation', message: '没有取得可用的模型枚举结果或官方目录，原目录已保留。', retryable: false } };
  }
  const catalog: ModelCatalog = { entries: applyPlanLifecycle({ ...profile, connection: owner }, [...entries.values()]),
    readAt: new Date().toISOString(), complete, scope, sources: [...new Set(readSources)], warnings };
  return { ok: true, models: catalog.entries.filter(selectableCatalogEntry).map(entry => entry.id), catalog, authenticated };
}
