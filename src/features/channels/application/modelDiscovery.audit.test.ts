import { describe, expect, it, vi } from 'vitest';
import { discoverChannelModels } from './modelDiscovery';
import { suppliers, supplierProfile } from '../presets/suppliers';

const profile = (vendor: string, service?: string) => supplierProfile(suppliers.find(item => item.id === vendor)!, service);
const response = (value: unknown) => ({ status: 200, headers: {}, bodyText: JSON.stringify(value) });

describe('discovery keeps authenticated catalogs separate from public notices', () => {
  it('reads Ark model API using its inference credential and does not pollute it with historical notices', async () => {
    const source = profile('volcengine', 'ark');
    const http = vi.fn().mockResolvedValue(response({ data: [{ id: 'doubao-seed-2-1-pro-260915', domain: 'VLM', status: 'Published' }] }));
    const readDocument = vi.fn(async (url: string) => url.includes('deprecat')
      ? '|模型 ID|状态|\n|doubao-seed-2-1-pro-260915|已下线|\n|doubao-history|已下线|'
      : '# 文本生成能力\n|模型 ID|能力|\n|doubao-seed-2-1-pro-260915|文本|');
    const result = await discoverChannelModels(source, 'fixture-key', http, readDocument);
    expect(http.mock.calls[0][0].url).toBe('https://ark.cn-beijing.volces.com/api/v3/models');
    expect(http.mock.calls[0][0].headers.Authorization).toBe('Bearer fixture-key');
    expect(result).toMatchObject({ ok: true, authenticated: true, models: ['doubao-seed-2-1-pro-260915'], catalog: { entries: [{ id: 'doubao-seed-2-1-pro-260915', lifecycle: 'active' }] } });
  });

  it('keeps successful API results when an optional document cannot be read, and marks the refresh partial', async () => {
    const source = profile('ppio');
    source.catalog = { scope: JSON.stringify([source.baseUrl, source.connection]), readAt: '2025-01-01', complete: true, sources: [], warnings: [], entries: [{ id: 'stale', modalities: ['chat'], lifecycle: 'active', access: 'listed', support: 'supported', sources: [] }] };
    const result = await discoverChannelModels(source, 'fixture-key', vi.fn().mockResolvedValue(response({ data: [{ id: 'deepseek/current', model_type: 'chat', status: 1 }] })), vi.fn().mockRejectedValue(new Error('offline')));
    expect(result).toMatchObject({ ok: true, models: ['deepseek/current'], catalog: { complete: false, entries: [{ id: 'deepseek/current' }] } });
    expect(result.ok && result.retained).not.toBe(true);
  });

  it('does not add unknown historical IDs from notice-only documents', async () => {
    const result = await discoverChannelModels(profile('ppio'), 'fixture-key', vi.fn().mockResolvedValue(response({ data: [{ id: 'qwen/current', model_type: 'chat', status: 1 }] })), vi.fn(async (url: string) => /changelog|announcement/.test(url)
      ? '|模型 ID|状态|\n|qwen/obsolete|已下线|'
      : '# 文档索引'));
    expect(result.ok && result.catalog?.entries.map(entry => entry.id)).toEqual(['qwen/current']);
  });

  it('keeps public fal discovery unauthenticated and filters unsupported endpoints from usable models', async () => {
    const http = vi.fn().mockResolvedValue(response({ models: [{ endpoint_id: 'fal-ai/nano-banana-pro', metadata: { category: 'text-to-image', status: 'active' } }, { endpoint_id: 'vendor/unsupported', metadata: { category: 'text-to-video', status: 'active' } }], has_more: false }));
    const result = await discoverChannelModels(profile('fal'), 'must-not-forward', http, vi.fn());
    expect(http.mock.calls[0][0].headers.Authorization).toBeUndefined();
    expect(result).toMatchObject({ ok: true, authenticated: false, models: ['fal-ai/nano-banana-pro'] });
    expect(result.ok && result.catalog?.entries.find(entry => entry.id === 'vendor/unsupported')?.support).toBe('unsupported');
  });

  it('restores BytePlus model listing but never sends Ark queries to the separate voice service', async () => {
    const http = vi.fn().mockResolvedValue(response({ data: [] }));
    const docs = vi.fn(async () => '# No model rows');
    await discoverChannelModels(profile('byteplus'), 'fixture-key', http, docs);
    expect(http.mock.calls[0][0].url).toBe('https://ark.ap-southeast.bytepluses.com/api/v3/models');
    http.mockClear();
    const voice = await discoverChannelModels(profile('volcengine', 'doubao-voice'), 'fixture-key', http, docs);
    expect(http).not.toHaveBeenCalled();
    expect(voice.ok && voice.models).toEqual(['seed-audio-1.0']);
  });

  it('does not add public Singapore models missing from an authoritative regional BytePlus API result', async () => {
    const source = profile('byteplus');
    source.baseUrl = 'https://ark.eu-west.bytepluses.com';
    const result = await discoverChannelModels(source, 'fixture-key', vi.fn().mockResolvedValue(response({ data: [] })), vi.fn(async () => '# Text generation\n|Model ID|Capability|\n|dola-seed-2-1-turbo-260628|Text|'));
    expect(result.ok && result.catalog?.entries).toEqual([]);
  });

  it('retains a previous web-only catalog as partial when no current directory is readable', async () => {
    const source = profile('grsai');
    source.catalog = { scope: JSON.stringify([source.baseUrl, source.connection]), readAt: '2025-01-01', complete: true, sources: [], warnings: [], entries: [{ id: 'nano-banana-pro', modalities: ['image'], lifecycle: 'active', access: 'unknown', support: 'supported', sources: [] }] };
    const result = await discoverChannelModels(source, 'fixture-key', vi.fn(), vi.fn().mockRejectedValue(new Error('offline')));
    expect(result).toMatchObject({ ok: true, retained: true, models: ['nano-banana-pro'], catalog: { complete: false, readAt: '2025-01-01' } });
  });

  it('uses Alibaba listing only on documented hosts and labels the public-page fallback incomplete', async () => {
    const source = profile('alibaba', 'openai');
    delete source.operations['models.list'];
    const http = vi.fn().mockResolvedValue(response({ success: true, output: { total: 0, page_no: 1, page_size: 100, models: [] } }));
    const docs = vi.fn(async () => '# Text generation\n|Model ID|Capability|\n|qwen-plus|Text|');
    const result = await discoverChannelModels(source, 'fixture-key', http, docs);
    expect(http).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, authenticated: false, catalog: { complete: false } });
    expect(result.ok && result.catalog?.warnings.join('')).toContain('目录不完整');
    for (const host of ['llm-fixture.cn-beijing.maas.aliyuncs.com', 'dashscope-us.aliyuncs.com']) {
      source.baseUrl = `https://${host}`;
      await discoverChannelModels(source, 'fixture-key', http, docs);
      expect(http.mock.lastCall?.[0].url).toBe(`https://${host}/api/v1/models?page_no=1&page_size=100`);
    }
  });

  it('preserves the routing target when a Google notice turns an API model into an alias', async () => {
    const result = await discoverChannelModels(profile('google'), 'fixture-key', vi.fn().mockResolvedValue(response({ models: [{ name: 'models/gemini-3.7-flash' }] })), vi.fn(async () => '# Stable models\n|Model|Shutdown date|Recommended replacement|\n|gemini-3.7-flash|Already automatically routes|gemini-3.8-flash|'));
    expect(result).toMatchObject({ ok: true, catalog: { entries: [{ id: 'gemini-3.7-flash', lifecycle: 'alias', aliasOf: 'gemini-3.8-flash' }] } });
  });
});
