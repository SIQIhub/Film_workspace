import { describe, expect, it } from 'vitest';
import { catalogScope, isCatalogModelSelectable, selectableCatalogEntry, type CatalogEntry } from './modelCatalog';
import { renderPreview, resolveChannelEndpoint } from './template';
import { miniMaxMPlanProfile } from '../presets/miniMaxMPlan';

const entry: CatalogEntry = { id: 'embedding-model', modalities: ['embedding'], lifecycle: 'active',
  access: 'listed', support: 'unsupported', sources: [] };

describe('provider catalog selection and official base URL boundaries', () => {
  it('keeps unsupported listed models out of generation pickers without deleting their records', () => {
    const profile = { baseUrl: 'https://api.example.com', catalog: { entries: [entry], complete: true,
      scope: catalogScope('https://api.example.com'), readAt: '2026-11-29', sources: [], warnings: [] } };
    expect(selectableCatalogEntry(entry)).toBe(false);
    expect(isCatalogModelSelectable(profile, entry.id)).toBe(false);
    expect(profile.catalog.entries).toHaveLength(1);
    expect(selectableCatalogEntry({ ...entry, support: 'supported', lifecycle: 'deprecated' })).toBe(true);
    expect(selectableCatalogEntry({ ...entry, support: 'supported', lifecycle: 'retired' })).toBe(false);
  });

  it.each([
    ['https://ark.cn-beijing.volces.com/api/v3', '/api/v3/models', 'https://ark.cn-beijing.volces.com/api/v3/models'],
    ['https://ark.ap-southeast.bytepluses.com/api/v3/', '/api/v3/chat/completions', 'https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions'],
    ['https://api.ppinfra.com/openai/v1', '/openai/v1/models', 'https://api.ppinfra.com/openai/v1/models'],
    ['https://api.minimax.io/v1', '/v2/video_generation', 'https://api.minimax.io/v2/video_generation'],
    ['https://relay.example/tenant/v1', '/v1/models', 'https://relay.example/tenant/v1/models'],
    ['https://relay.example/tenant', '/v1/models', 'https://relay.example/tenant/v1/models'],
  ])('joins the published base %s with %s exactly once', (base, path, expected) => {
    expect(resolveChannelEndpoint(new URL(base), path, 'base').href).toBe(expected);
  });

  it('uses exclusive validated pixel sizes for international MiniMax image requests', () => {
    const profile = { ...miniMaxMPlanProfile, baseUrl: 'https://api.minimax.io/v1' };
    const job = { jobId: 'size-audit', count: 1, channelId: profile.id, modelId: 'MiniMax-H3-Image', operation: 'image.generate' as const,
      prompt: 'landscape', params: { size: '2500 × 1000' }, refs: [] };
    expect(renderPreview(profile, job).body).toEqual({ mode: 'json', json: {
      model: job.modelId, prompt: job.prompt, size: '2500x1000', n: 1, response_format: 'url',
    } });
    expect(() => renderPreview(profile, { ...job, params: { size: '1K' } })).toThrow();
  });
});
