import { describe, expect, it } from 'vitest';
import { suppliers, supplierProfile } from './suppliers';
import { openAIStandardProfile } from './openai';
import { geminiNativeProfile } from './gemini';
import { grsaiProfile } from './grsai';
import { mediaKitDepthProfile, mediaKitEnhanceProfile } from './volcengineMediaKit';
import { renderPreview } from '../domain/template';
import { validateProfile } from '../domain/profile';
import type { ChannelProfileV2, OperationKind } from '../domain/profile';
import type { JobInput } from '../runtime/types';

const profile = (vendor: string, service?: string, plan?: string) => supplierProfile(suppliers.find(item => item.id === vendor)!, service, plan);
const input = (source: ChannelProfileV2, modelId: string, operation: OperationKind): JobInput => ({
  jobId: 'preset-audit', channelId: source.id, modelId, operation, prompt: 'test prompt', params: {}, refs: [], count: 1,
});

describe('audited supplier preset boundaries', () => {
  it.each(['volcengine', 'byteplus', 'ppio'])('%s does not advertise OpenAI models because its API is compatible', vendor => {
    expect(profile(vendor).models.some(model => /^gpt-|^dall-e/.test(model.id))).toBe(false);
    expect(profile(vendor).operations.chat?.path).toBe(vendor === 'ppio' ? '/openai/v1/chat/completions' : '/api/v3/chat/completions');
  });

  it.each([
    ['volcengine', 'doubao-seedream-5-5-261028', 'https://ark.cn-beijing.volces.com'],
    ['byteplus', 'dola-seedream-5-5-261028', 'https://ark.ap-southeast.bytepluses.com'],
  ])('%s sends Seedream edits as JSON to generations with reference images', (vendor, id, origin) => {
    const source = profile(vendor);
    const job = input(source, id, 'image.edit');
    job.refs = [{ kind: 'image', assetId: 'reference', path: '/reference.png', mime: 'image/png', width: 1024, height: 1024 }];
    const preview = renderPreview(source, job);
    expect(preview.url).toBe(`${origin}/api/v3/images/generations`);
    expect(preview.body).toEqual({ mode: 'json', json: {
      model: id, prompt: 'test prompt', image: ['<image 1: 1024×1024 png>'], size: '2K', response_format: 'url', watermark: false,
    } });
    const generate = input(source, id, 'image.generate');
    expect(renderPreview(source, generate).body).toMatchObject({ json: { watermark: false } });
    expect(renderPreview(source, { ...generate, params: { watermark: true } }).body).toMatchObject({ json: { watermark: true } });
    expect(source.models.find(model => model.id === id)?.refs?.image).toBe(10);
    expect(source.operations['models.list']?.path).toBe('/api/v3/models');
  });

  it.each(['minimax-china', 'minimax-international'])('%s isolates plan entitlements from pay-as-you-go models', vendor => {
    const payg = profile(vendor, 'api', 'payg');
    expect(payg.models.some(model => model.id === 'MiniMax-M3')).toBe(true);
    const go = profile(vendor, 'api', 'm-plan-go');
    expect(go.models.some(model => model.operations.includes('video.generate'))).toBe(false);
    expect(go.models.some(model => model.id === 'MiniMax-H3-Image-Highspeed')).toBe(false);
    expect(go.models.some(model => model.id === 'MiniMax-M3')).toBe(false);
    const explore = profile(vendor, 'api', 'm-plan-explore');
    expect(explore.models.filter(model => model.operations.includes('video.generate')).map(model => model.id)).toEqual(['MiniMax-H3']);
    expect(explore.models.some(model => model.id === 'MiniMax-H3-Image-Highspeed')).toBe(true);
    expect(explore.baseUrl).toBe(vendor.endsWith('china') ? 'https://api.minimax.cn' : 'https://api.minimax.io');
  });

  it('does not turn empty local discovery into a cloud model catalogue', () => {
    for (const service of suppliers.find(item => item.id === 'local')!.services) {
      const source = profile('local', service.id);
      expect(source.models).toEqual([]);
      expect(Object.keys(source.operations).sort()).toEqual(['chat', 'models.list']);
    }
  });

  it('keeps general Bailian chat separate from the existing Wan3 workspace service', () => {
    const general = profile('alibaba', 'openai');
    expect(general.baseUrl).toBe('https://dashscope.aliyuncs.com');
    expect(general.operations['models.list']).toBeUndefined();
    expect(renderPreview(general, input(general, 'qwen4-max', 'chat')).url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(general.models.every(model => model.operations.every(operation => operation === 'chat'))).toBe(true);
    const wan = profile('alibaba', 'api');
    expect(wan.baseUrl).toBe('https://your-workspace-id.cn-beijing.maas.aliyuncs.com');
    expect(wan.models.map(model => model.id)).toEqual(['wan3.0-video', 'wan3.0-video-prime']);
  });

  it('keeps current image IDs and model-specific resolution limits', () => {
    expect(openAIStandardProfile.models.some(model => model.id === 'gpt-image-1')).toBe(false);
    expect(openAIStandardProfile.models.some(model => model.id === 'gpt-image-2')).toBe(true);
    const lite = geminiNativeProfile.models.find(model => model.id === 'gemini-3.1-flash-lite-image');
    expect(lite?.params.find(param => param.key === 'imageSize')).toMatchObject({ default: '1K', options: [{ label: '1K', value: '1K' }] });
    expect(grsaiProfile.models.some(model => model.id === 'nano-banana-2.1')).toBe(true);
    expect(mediaKitEnhanceProfile.docsUrl).toBeTruthy();
    expect(mediaKitDepthProfile.docsUrl).toBeTruthy();
  });

  it('keeps every new supplier declaration valid', () => {
    for (const supplier of suppliers) for (const service of supplier.services) {
      expect(validateProfile(supplierProfile(supplier, service.id)), `${supplier.id}/${service.id}`).toEqual([]);
    }
  });
});
