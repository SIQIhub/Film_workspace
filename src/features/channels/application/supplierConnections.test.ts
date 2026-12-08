import { describe, expect, it, vi } from 'vitest';
import { suppliers, supplierProfile } from '../presets/suppliers';
import { validateProfile } from '../domain/profile';
import { discoverChannelModels } from './modelDiscovery';
import { parseModelPage } from '../runtime/modelListing';
import { parseOfficialCatalogDocument, applyPlanLifecycle } from './supplierCatalog';
import { renderPreview, renderRequest } from '../domain/template';
import { doubaoAudioProfile } from '../presets/volcengineAudio';
import { TemplateAdapter } from '../runtime/templateAdapter';
import type { JobInput } from '../runtime/types';
import { doubaoAudioReferences, pcmReferenceDuration } from '../domain/doubaoAudio';
import { copyModelConnection } from './modelConnection';
import { channelJobFromRequest } from '../runtime/channelExecution';

const response = (value: unknown) => ({ status: 200, headers: {}, bodyText: JSON.stringify(value) });
const profile = (id: string, service?: string, plan?: string) => supplierProfile(suppliers.find(item => item.id === id)!, service, plan);

describe('supplier connections and catalog boundaries', () => {
  it('keeps separate regions, services and complete MediaKit contracts without changing stored IDs', () => {
    for (const supplier of suppliers) for (const service of supplier.services) expect(validateProfile(supplierProfile(supplier, service.id)), `${supplier.id}/${service.id}`).toEqual([]);
    const cn = profile('minimax-china'), intl = profile('minimax-international');
    expect(cn.baseUrl).not.toBe(intl.baseUrl); expect(cn.connection?.region).not.toBe(intl.connection?.region);
    const kit = profile('volcengine', 'mediakit');
    expect(kit.models.map(model => model.processing?.operation)).toEqual(['enhance', 'depth']);
    expect(kit.models.map(model => model.modes?.[0].endpoint?.path)).toEqual(['/api/v1/tools/enhance-video-generative', '/api/v1/tools/video-depth']);
  });
  it('reads every page, carries metadata, and treats a failed second page as a failed refresh', async () => {
    const source = profile('custom', 'openai');
    source.auth = { type: 'none' };
    const http = vi.fn().mockResolvedValueOnce(response({ data: [{ id: 'first' }], has_more: true, last_id: 'first' }))
      .mockResolvedValueOnce(response({ data: [{ id: 'second', status: 'retired' }, { id: 'third', type: 'embedding' }], has_more: false }));
    const result = await discoverChannelModels(source, '', http, vi.fn());
    expect(result).toMatchObject({ ok: true, models: ['first'], catalog: { complete: true, entries: [
      { id: 'first', access: 'listed' }, { id: 'second', lifecycle: 'retired' }, { id: 'third', support: 'unsupported' },
    ] } });
    expect(http.mock.calls[1][0].url).toContain('after_id=first');
    http.mockResolvedValueOnce(response({ data: [{ id: 'first' }], has_more: true, last_id: 'first' })).mockResolvedValueOnce({ status: 429, headers: {}, bodyText: 'rate limited' });
    const previous = result.ok ? result.catalog : undefined;
    const failed = await discoverChannelModels({ ...source, catalog: previous }, '', http, vi.fn());
    expect(failed).toMatchObject({ ok: false, error: { category: 'rate_limit' } });
    expect(previous?.entries).toHaveLength(3);
  });
  it('supports Gemini, fal, Alibaba and Ollama pagination shapes without following foreign links', () => {
    expect(parseModelPage({ models: [{ name: 'models/gemini-test' }], nextPageToken: 'a/b' }, 'https://example.com/models').next).toContain('pageToken=a%2Fb');
    expect(parseModelPage({ models: [{ endpoint_id: 'fal-ai/test', metadata: { status: 'deprecated' } }], has_more: true, next_cursor: 'x' }, 'https://example.com/models').entries[0].lifecycle).toBe('deprecated');
    expect(parseModelPage({ output: { total: 2, models: [{ model: 'qwen' }] } }, 'https://example.com/models').next).toContain('page_no=2');
    expect(parseModelPage({ models: [{ name: 'llama:latest' }] }, 'http://localhost:11434/api/tags').entries[0].id).toBe('llama:latest');
    expect(() => parseModelPage({ data: [], next: 'https://other.example/models' }, 'https://example.com/models')).toThrow('范围');
  });
  it('keeps MiniMax plan aliases separate from retirement and never borrows China account permissions', () => {
    const entries = parseOfficialCatalogDocument('| MiniMax-M2.7 | 已下线 |\n| MiniMax-H3-Image | 图片 |', 'https://platform.minimax.cn/docs/faq/models.md');
    expect(applyPlanLifecycle(profile('minimax-china', 'api', 'payg'), entries)[0].lifecycle).toBe('retired');
    expect(applyPlanLifecycle(profile('minimax-china', 'api', 'm-plan-build'), entries)[0]).toMatchObject({ lifecycle: 'alias', aliasOf: 'MiniMax-M3.1-Flash' });
    expect(applyPlanLifecycle(profile('minimax-international'), [{ ...entries[0], lifecycle: 'unknown' }])[0].lifecycle).toBe('unknown');
    const music = ['Music-3.0-free', 'music-3.0', 'music-future'].map(id => ({ ...entries[0], id, lifecycle: 'unknown' as const }));
    expect(applyPlanLifecycle(profile('minimax-international'), music).map(entry => entry.lifecycle)).toEqual(['retired', 'deprecated', 'unknown']);
  });
  it('reads published rows, not navigation, and never retires replacement models or future EOS models', () => {
    const markdown = '# 第十批\n|**EOS** 模型服务下线 |2026-11-24|\n|模型 ID|建议迁移模型|\n|doubao-old|doubao-new|\n|doubao-later EOS 时间：2027-01-22|doubao-new|';
    const entries = parseOfficialCatalogDocument(`<script>window._ROUTER_DATA = {"MDContent":${JSON.stringify(markdown)}}</script>`, 'https://docs.volcengine.com/docs/zh/ark/model-deprecation-notice.md', new Date('2026-11-28'));
    expect(entries).toMatchObject([{ id: 'doubao-old', lifecycle: 'retired' }, { id: 'doubao-later', lifecycle: 'deprecated', retirementDate: '2027-01-22' }]);
    expect(parseOfficialCatalogDocument('<table><tr>\n<th>Shutdown date</th>\n<th>Affected model</th><th>Recommended replacement</th></tr><tr><td>Dec 1, 2027</td><td>gpt-old</td><td>gpt-new</td></tr></table>', 'https://developers.openai.com/api/docs/deprecations', new Date('2026-11-28'))).toMatchObject([{ id: 'gpt-old', lifecycle: 'deprecated' }]);
    expect(parseOfficialCatalogDocument('| Model | viduq3-pro | viduq3-turbo |', 'https://platform.vidu.com/docs/model-map.md').map(entry => entry.id)).toEqual(['viduq3-pro', 'viduq3-turbo']);
  });
  it('separates installed local models from loaded models without applying cloud retirement rules', async () => {
    const http = vi.fn().mockResolvedValueOnce(response({ models: [{ name: 'llama:latest', status: 'retired' }, { name: 'qwen:latest' }] }))
      .mockResolvedValueOnce(response({ models: [{ name: 'qwen:latest' }] }));
    const result = await discoverChannelModels(profile('local', 'ollama'), '', http, vi.fn());
    expect(result).toMatchObject({ ok: true, catalog: { entries: [{ id: 'llama:latest', lifecycle: 'unknown', loaded: false }, { id: 'qwen:latest', loaded: true }] } });
    expect(http.mock.calls[1][0].url).toBe('http://localhost:11434/api/ps');
    expect(parseModelPage({ models: [{ key: 'llama', type: 'llm', loaded_instances: [] }] }, 'http://localhost:1234/api/v1/models').entries[0]).toMatchObject({ id: 'llama', loaded: false });
  });
});

describe('Doubao audio contract', () => {
  const job: JobInput = { jobId: 'fixture', channelId: 'voice', modelId: 'seed-audio-1.0', operation: 'audio.generate', prompt: '你好', params: {}, refs: [], count: 1 };
  it('uses X-Api-Key, format-dependent sample rate and the documented nested watermark object', async () => {
    const rendered = await renderRequest(doubaoAudioProfile, { ...job, params: { format: 'mp3', aigc_watermark: true, speaker: 'fixture-speaker' } }, 'test-key', vi.fn());
    expect(rendered.request.headers['X-Api-Key']).toBe('test-key');
    expect(rendered.request.body).toMatchObject({ mode: 'json', json: { model: 'seed-audio-1.0', references: [{ speaker: 'fixture-speaker' }], audio_config: { format: 'mp3', sample_rate: 44100 }, watermark: { aigc_watermark: true } } });
    expect(() => renderPreview(doubaoAudioProfile, { ...job, params: { format: 'mp3', sample_rate: 40000 } })).toThrow('采样率');
  });
  it('requires explicit PCM reference metadata and computes duration without treating raw samples as MP3', () => {
    const source = `data:audio/pcm;base64,${btoa('\0'.repeat(32000))}`;
    expect(() => pcmReferenceDuration(source, {})).toThrow('PCM 无文件头');
    expect(pcmReferenceDuration(source, { reference_pcm_sample_rate: 16000, reference_pcm_channels: 1, reference_pcm_bits: 16 })).toBe(1);
    expect(pcmReferenceDuration('data:audio/wav;base64,AAAA', {})).toBeUndefined();
  });
  it('preserves audio ordering and rejects mixed image/audio, bad indices, oversized files and long clips', () => {
    const refs = [{ kind: 'audio' as const, path: 'data:audio/wav;base64,UklGRg==', mime: 'audio/wav', assetId: 'a', durationSeconds: 1 }];
    expect(doubaoAudioReferences({ ...job, refs, prompt: '@音频1 说话' }, [refs[0].path], 'speaker')).toEqual([{ audio_data: 'UklGRg==' }, { speaker: 'speaker' }]);
    expect(() => doubaoAudioReferences({ ...job, refs, prompt: '@音频3' }, [refs[0].path], '')).toThrow('不存在');
    expect(() => doubaoAudioReferences({ ...job, refs: [{ ...refs[0], durationSeconds: 31 }] }, [refs[0].path], '')).toThrow('30 秒');
    expect(() => doubaoAudioReferences({ ...job, refs: [{ ...refs[0], kind: 'image' }] }, ['data:image/png;base64,AA=='], 'speaker')).toThrow('不能');
    expect(() => doubaoAudioReferences({ ...job, refs }, [`data:audio/wav;base64,${'A'.repeat(14 * 1024 * 1024)}`], '')).toThrow('10MB');
    expect(() => renderPreview(doubaoAudioProfile, { ...job, refs })).not.toThrow();
    const configured = { ...doubaoAudioProfile, models: [copyModelConnection(doubaoAudioProfile, doubaoAudioProfile.models[0], job.modelId, doubaoAudioProfile)] };
    expect(channelJobFromRequest(configured, job.modelId, { model: job.modelId, size: '', aspect_ratio: '', prompt: '声音', reference_audios: [refs[0].path] }, 'audio').refs[0].kind).toBe('audio');
  });
  it('persists actual audio format and subtitles, preferring base64 over a temporary URL', async () => {
    const http = vi.fn().mockResolvedValue({ ...response({ audio: btoa('RIFFxxxxWAVEdata'), url: 'https://expires.example/a.mp3', duration: 2, subtitle: { text: '你好' } }), headers: { 'x-tt-logid': 'test-log' } });
    const adapter = new TemplateAdapter({ profile: doubaoAudioProfile, apiKey: 'test-key', http, resolveRef: vi.fn() });
    expect(await adapter.submit(job)).toMatchObject({ state: 'done', outputs: [{ kind: 'audio', source: { type: 'base64', mime: 'audio/wav' }, metadata: { duration: 2, subtitle: { text: '你好' }, logId: 'test-log' } }] });
    http.mockResolvedValueOnce(response({ audio: 'AAAAAA==' }));
    expect(await adapter.submit({ ...job, params: { format: 'pcm' } })).toMatchObject({ outputs: [{ source: { mime: 'audio/pcm' } }] });
  });
});
