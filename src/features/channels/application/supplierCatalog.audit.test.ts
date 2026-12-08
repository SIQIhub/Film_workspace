import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CatalogEntry } from '../domain/modelCatalog';
import { suppliers, supplierProfile } from '../presets/suppliers';
import { applyPlanLifecycle, modelContractFor, parseOfficialCatalogDocument } from './supplierCatalog';

const now = new Date('2026-11-29T04:00:00Z');
const fixture = (name: string) => readFileSync(new URL(`./tests/fixtures/supplier-catalog/${name}.md`, import.meta.url), 'utf8');
const profile = (vendor: string, service?: string, plan?: string) => supplierProfile(suppliers.find(item => item.id === vendor)!, service, plan);
const entry = (id: string, modalities: string[] = []): CatalogEntry => ({ id, modalities, lifecycle: 'unknown', access: 'unknown', support: 'unconfigured', sources: [] });

describe('official supplier catalogue audit', () => {
  it('reads exact OpenAI model link IDs, not display families', () => {
    const rows = parseOfficialCatalogDocument(fixture('openai-models'), 'https://developers.openai.com/api/docs/models/all.md', now);
    expect(rows.find(row => row.id === 'gpt-image-2.6-flare')).toMatchObject({ modalities: ['image'] });
    expect(rows.find(row => row.id === 'chat-latest')).toBeDefined();
    expect(rows.some(row => row.id === 'GPT-6.2' || row.id === 'GPT-Image-2.6')).toBe(false);
  });

  it('reads historical affected models without retiring replacements or restricted service tiers', () => {
    const rows = parseOfficialCatalogDocument(fixture('openai-deprecations'), 'https://developers.openai.com/api/docs/deprecations.md', now);
    expect(rows.find(row => row.id === 'gpt-image-1')).toMatchObject({ lifecycle: 'retired', retirementDate: '2026-10-23' });
    expect(rows.find(row => row.id === 'gpt-5.4')).toBeUndefined();
    expect(rows.find(row => row.id === 'gpt-6.1-sol')).toBeUndefined();
  });

  it('keeps calendar dates and Anthropic lifecycle promises distinct', () => {
    const rows = parseOfficialCatalogDocument(fixture('anthropic-deprecations'), 'https://platform.claude.com/docs/en/about-claude/model-deprecations.md', now);
    expect(rows.find(row => row.id === 'claude-sonnet-4-5-20250929')).toMatchObject({ lifecycle: 'deprecated', retirementDate: '2026-11-30' });
    expect(rows.find(row => row.id === 'claude-sonnet-4-5')).toMatchObject({ lifecycle: 'deprecated', retirementDate: '2026-11-30' });
    expect(rows.find(row => row.id === 'claude-haiku-4-5-20251001')).toMatchObject({ lifecycle: 'active', retirementDate: undefined });
    const future = parseOfficialCatalogDocument('| API model name | Current state | Tentative retirement date |\n| claude-delayed | Deprecated | November 1, 2026 |', 'https://platform.claude.com/docs/en/about-claude/model-deprecations.md', now);
    expect(future[0].lifecycle).toBe('deprecated');
  });

  it('retains Google aliases and separates stable image IDs from shutdown previews', () => {
    const rows = parseOfficialCatalogDocument(fixture('google-deprecations'), 'https://aistudio.google.com/docs/deprecations.md', now);
    expect(rows.find(row => row.id === 'gemini-3.7-flash')).toMatchObject({ lifecycle: 'alias', aliasOf: 'gemini-3.8-flash' });
    expect(rows.find(row => row.id === 'gemini-3.1-flash-image')?.lifecycle).not.toBe('retired');
    expect(rows.find(row => row.id === 'gemini-3.1-flash-image-preview')).toMatchObject({ lifecycle: 'retired' });
    expect(rows.find(row => row.id === 'gemini-nano-banana-2.1')).toMatchObject({ modalities: ['image'] });
    const routed = parseOfficialCatalogDocument(fixture('google-deprecations'), 'https://aistudio.google.com/docs/deprecations.md', new Date('2026-12-02'));
    expect(routed.find(row => row.id === 'gemini-2.5-flash')).toMatchObject({ lifecycle: 'alias', aliasOf: 'gemini-3.5-flash-lite' });
  });

  it('preserves PPIO namespaces and reads the shutdown column only', () => {
    const rows = parseOfficialCatalogDocument(fixture('ppio-announcement'), 'https://ppio.com/docs/announcement/announcement.md', now);
    expect(rows.find(row => row.id === 'minimax/minimax-m2.7')).toMatchObject({ lifecycle: 'deprecated', retirementDate: '2026-12-10' });
    expect(rows.find(row => row.id === 'zai-org/autoglm-phone-9b-multilingual')).toMatchObject({ lifecycle: 'retired', retirementDate: '2026-11-27' });
    expect(rows.some(row => row.id === 'minimax/minimax-m3.1-flash')).toBe(false);
  });

  it('inherits Ark output sections through subheadings without treating visual input as image generation', () => {
    const rows = parseOfficialCatalogDocument(fixture('ark-models'), 'https://docs.volcengine.com/docs/zh/ark/model-list.md', now);
    expect(rows.find(row => row.id === 'doubao-seed-2-1-pro-260915')?.modalities).toContain('chat');
    expect(rows.find(row => row.id === 'doubao-seed-2-1-pro-260915')?.modalities).not.toContain('image');
    expect(rows.find(row => row.id === 'doubao-seedream-5-5-261028')?.modalities).toContain('image');
  });

  it('does not apply BytePlus Europe-only retirement to the default region or retire EOM-only embeddings', () => {
    const rows = parseOfficialCatalogDocument(fixture('byteplus-deprecations'), 'https://docs.byteplus.com/en/docs/modelark/model-deprecation-notice?redirect=1', now);
    expect(rows.find(row => row.id === 'seedream-5-0-lite-260128')?.lifecycle).not.toBe('retired');
    expect(rows.find(row => /embedding/.test(row.id))?.lifecycle).not.toBe('retired');
    expect(rows.find(row => row.id === 'deepseek-v3-2-251201')).toMatchObject({ lifecycle: 'retired', retirementDate: '2026-11-11' });
  });

  it('reads API-supported model declarations and preserves plus suffixes', () => {
    const rows = parseOfficialCatalogDocument('当前支持模型：`MiniMax-H3-Image`、`MiniMax-H3-Image-Highspeed`，两者参数与限制相同。\n|other|table|', 'https://platform.minimax.cn/docs/api-reference/image-generation-h3-generations.md', now);
    expect(rows.map(row => row.id)).toEqual(['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed']);
    const music = parseOfficialCatalogDocument(fixture('minimax-models'), 'https://platform.minimax.io/docs/faq/models.md', now);
    expect(music.some(row => row.id === 'Music-2.5+')).toBe(true);
    const named = parseOfficialCatalogDocument('| Model ID |\n| `qwen4-max` |\n| `wan3.0-video-prime` |\n| `ft-o4-mini-2025-04-16` |', 'https://www.alibabacloud.com/help/en/model-studio/models', now);
    expect(named.map(row => row.id)).toEqual(['qwen4-max', 'wan3.0-video-prime', 'ft-o4-mini-2025-04-16']);
  });

  it('never treats maintenance as active or permanent retirement', () => {
    const [model] = parseOfficialCatalogDocument('<h4>nano-banana-2-lite</h4><p>图片模型 · 维护中</p>', 'https://grsai.ai/zh/models', now);
    expect(model).toMatchObject({ lifecycle: 'unknown', access: 'denied' });
  });
});

describe('supplier-specific executable contracts', () => {
  it('keeps unowned relay models available for manual configuration without allowing unsupported outputs', () => {
    const relay = { ...profile('openai'), baseUrl: 'https://relay.example', connection: undefined };
    const rows = applyPlanLifecycle(relay, [entry('available'), entry('vector-model', ['embedding']), entry('asset-generator', ['model'])], now);
    expect(rows.map(row => row.support)).toEqual(['unconfigured', 'unsupported', 'unsupported']);
    const custom = { ...relay, connection: { vendor: 'custom' }, operations: {}, models: [] };
    expect(applyPlanLifecycle(custom, [entry('available'), entry('vector-model', ['embedding'])], now)
      .map(row => row.support)).toEqual(['unconfigured', 'unsupported']);
    expect(applyPlanLifecycle(profile('openai'), [entry('available')], now)[0].support).toBe('unsupported');
  });
  it('keeps unsupported OpenAI protocols separate from Chat Completions', () => {
    const p = profile('openai');
    for (const id of ['gpt-5.5-pro', 'gpt-5.3-codex', 'gpt-live-1', 'gpt-realtime-2.1', 'gpt-oss-120b', 'gpt-future']) expect(modelContractFor(p, id), id).toBeUndefined();
    for (const id of ['gpt-6.2-sol', 'gpt-4o-mini-2024-07-18', 'chat-latest']) expect(modelContractFor(p, id)?.model.operations, id).toContain('chat');
  });
  it('recognizes Nano Banana but not Google audio/video/agent/embedding protocols as chat', () => {
    const p = profile('google');
    expect(modelContractFor(p, 'gemini-nano-banana-2.1')?.model.operations).toContain('image.generate');
    for (const id of ['gemini-3.8-live', 'gemini-3.8-flash-tts', 'gemini-omni-1.2-flash', 'gemini-embedding-2', 'gemini-decision-1']) expect(modelContractFor(p, id), id).toBeUndefined();
  });
  it('never routes a supplier model through another supplier or sibling service', () => {
    expect(modelContractFor(profile('volcengine', 'mediakit'), 'doubao-seed-2-1-pro-260915')).toBeUndefined();
    expect(modelContractFor(profile('anthropic'), 'gpt-6.2-sol')).toBeUndefined();
    expect(modelContractFor(profile('openai'), 'deepseek-v4')).toBeUndefined();
    expect(modelContractFor(profile('alibaba', 'api'), 'qwen3.7-plus', entry('qwen3.7-plus', ['chat']))).toBeUndefined();
    expect(modelContractFor(profile('ppio'), 'deepseek/current', entry('deepseek/current', ['chat']))?.model.operations).toContain('chat');
    expect(modelContractFor(profile('local', 'ollama'), 'asset-generator', entry('asset-generator', ['model']))).toBeUndefined();
    expect(modelContractFor(profile('local', 'ollama'), 'vector-model', entry('vector-model', ['embedding']))).toBeUndefined();
  });
  it('applies documented MiniMax plan aliases and exclusions in both regions', () => {
    for (const vendor of ['minimax-china', 'minimax-international']) {
      const ids = ['MiniMax-M2.7', 'MiniMax-M2.1', 'MiniMax-H3', 'MiniMax-H3-Image-Highspeed', 'MiniMax-M3.1-Flash-Preview'];
      const go = applyPlanLifecycle(profile(vendor, 'api', 'm-plan-go'), ids.map(id => entry(id)), now);
      expect(go[0]).toMatchObject({ lifecycle: 'alias', aliasOf: 'MiniMax-M3.1-Flash' });
      expect(go[1].lifecycle).not.toBe('alias');
      expect(go[2].access).toBe('denied');
      expect(go[3].access).toBe('denied');
      expect(go[4]).toMatchObject({ lifecycle: 'alias', aliasOf: 'MiniMax-M3.1-Flash' });
      expect(applyPlanLifecycle(profile(vendor, 'api', 'payg'), [entry('MiniMax-M2.7')], now)[0].lifecycle).toBe('retired');
    }
  });
});
