import { describe, expect, it } from 'vitest';
import { parseModelPage } from './modelListing';

const now = new Date('2026-11-29T04:00:00Z');

describe('official model listing schemas', () => {
  it('uses Ark output modalities and published status without treating vision input as image output', () => {
    const result = parseModelPage({ data: [
      { id: 'doubao-seed-2-1-pro-260915', status: 'Published', domain: 'VLM', modalities: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
      { id: 'doubao-seedream-5-5-261028', status: 'Retiring', domain: 'ImageGeneration' },
    ] }, 'https://ark.cn-beijing.volces.com/api/v3/models', now);
    expect(result.entries).toMatchObject([
      { modalities: ['chat'], lifecycle: 'active' },
      { modalities: ['image'], lifecycle: 'deprecated' },
    ]);
  });

  it('keeps Anthropic explicit lifecycle authoritative after an estimated retirement date', () => {
    const result = parseModelPage({ data: [{ id: 'claude-sonnet-4-5-20250929', display_name: 'Claude Sonnet 4.5', lifecycle: 'deprecated', retires_at: '2026-11-01T00:00:00Z' }] }, 'https://api.anthropic.com/v1/models', now);
    expect(result.entries[0]).toMatchObject({ label: 'Claude Sonnet 4.5', lifecycle: 'deprecated', retirementDate: '2026-11-01T00:00:00Z' });
  });

  it('retains PPIO namespaces and excludes upcoming models from usable access', () => {
    const result = parseModelPage({ data: [
      { id: 'minimax/minimax-m3.1-flash', display_name: 'MiniMax', model_type: 'chat', status: 1 },
      { id: 'zai-org/future', model_type: 'chat', status: 3 },
      { id: 'zai-org/old', model_type: 'chat', status: 4 },
    ] }, 'https://api.ppio.com/openai/v1/models', now);
    expect(result.entries).toMatchObject([
      { id: 'minimax/minimax-m3.1-flash', label: 'MiniMax', lifecycle: 'active' },
      { id: 'zai-org/future', access: 'denied' },
      { id: 'zai-org/old', lifecycle: 'retired' },
    ]);
  });

  it('uses Alibaba server page size and response modality, without inventing whole-model retirement', () => {
    const result = parseModelPage({ success: true, output: { total: 3, page_no: 1, page_size: 1, models: [
      { model: 'qwen-plus', name: 'Qwen Plus', capabilities: ['TG', 'VU'], inference_metadata: { request_modality: ['Image', 'Text'], response_modality: ['Text'] }, inference_offline_info: { deploymentA: { offline_time: '2026-01-01T00:00:00Z' } } },
    ] } }, 'https://dashscope.aliyuncs.com/api/v1/models?page_no=1&page_size=100', now);
    expect(result.entries[0]).toMatchObject({ label: 'Qwen Plus', modalities: ['chat'], lifecycle: 'unknown' });
    expect(result.next).toBe('https://dashscope.aliyuncs.com/api/v1/models?page_no=2&page_size=1');
  });

  it('rejects Alibaba application errors even when HTTP succeeded', () => {
    expect(() => parseModelPage({ success: false, code: 'AccessDenied', message: 'not allowed', output: { models: [] } }, 'https://dashscope.aliyuncs.com/api/v1/models')).toThrow('not allowed');
  });

  it('reads fal metadata and exact endpoint IDs while preserving all pagination filters', () => {
    const result = parseModelPage({ models: [{ endpoint_id: 'fal-ai/nano-banana-pro/edit', metadata: { display_name: 'Nano Banana Pro', category: 'image-to-image', status: 'deprecated' }, retires_at: '2026-11-01T00:00:00Z' }], has_more: true, next_cursor: 'page/2' }, 'https://api.fal.ai/v1/models?limit=2&category=image-to-image', now);
    expect(result.entries[0]).toMatchObject({ id: 'fal-ai/nano-banana-pro/edit', label: 'Nano Banana Pro', modalities: ['image'], lifecycle: 'retired' });
    expect(result.next).toBe('https://api.fal.ai/v1/models?limit=2&category=image-to-image&cursor=page%2F2');
  });

  it('uses OpenAI shutdown dates but ignores malformed dates', () => {
    const result = parseModelPage({ data: [{ id: 'gpt-image-1', shutdown_date: '2026-10-23' }, { id: 'gpt-current', shutdown_date: 'not-a-date' }, { id: 'gpt-scheduled', status: 'active', shutdown_date: '2027-01-01' }] }, 'https://api.openai.com/v1/models', now);
    expect(result.entries).toMatchObject([{ lifecycle: 'retired' }, { lifecycle: 'unknown', retirementDate: undefined }, { lifecycle: 'deprecated' }]);
  });

  it('does not invent a local timezone or an exact shutdown time from date-only evidence', () => {
    const result = parseModelPage({ data: [{ id: 'day-only', shutdown_date: '2026-11-29' }, { id: 'no-offset', retired_at: '2026-11-28T18:00:00' }] }, 'https://api.openai.com/v1/models', now);
    expect(result.entries.map(entry => entry.lifecycle)).toEqual(['deprecated', 'deprecated']);
  });
});
