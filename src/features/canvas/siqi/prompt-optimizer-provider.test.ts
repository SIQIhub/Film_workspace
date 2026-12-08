import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { skillsFsDelete, skillsFsSaveFiles } from '@/commands/skillsFs';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import type { ChatCatalogEntry } from '../application/chatModelCatalog';
import { createHostPromptOptimizer } from './prompt-optimizer-provider';
import type { PromptOptimizationInput } from './prompt-optimizer-types';

vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));
const submit = vi.mocked(submitCustomChatCompletion);
const model: ChatCatalogEntry = {
    id: 'channel-id/model', providerId: 'p', providerLabel: 'Provider', modelId: 'model', modelLabel: 'Model',
    supportsMultimodal: true, supportsTools: true, supportsStreaming: false, supportsReasoningSummary: false,
    supportsToolSearch: false, agentProtocol: 'openai-chat-completions', usable: true,
};
const input: PromptOptimizationInput = {
    prompt: '黑猫在窗边', mode: 'model-adapt', generationMode: 'image', targetModel: 'gpt-image-2',
    optimizerModel: model.id, context: { texts: [{ title: '参考一', text: '夜景' }] },
};
const suggestion = { optimizedPrompt: '夜景中的窗边黑猫', changes: ['补充光线'], assumptions: [], negativePrompt: '', variants: [] };
beforeEach(() => { submit.mockReset(); });

describe('SIQI optimizer using the host text channel', () => {
    it.each([
        ['openai-chat-completions', { choices: [{ message: { tool_calls: [{ function: { name: 'optimize_prompt', arguments: JSON.stringify(suggestion) } }] } }] }],
        ['openai-responses', { output: [{ type: 'function_call', name: 'optimize_prompt', arguments: JSON.stringify(suggestion) }] }],
        ['anthropic-messages', { content: [{ type: 'tool_use', name: 'optimize_prompt', input: suggestion }] }],
        ['google-gemini', { candidates: [{ content: { parts: [{ functionCall: { name: 'optimize_prompt', args: suggestion } }] } }] }],
    ] as const)('decodes %s tool results', async (protocol, raw) => {
        submit.mockResolvedValue({ text: '', raw });
        const result = await createHostPromptOptimizer({ ...model, agentProtocol: protocol }).optimize(input);
        expect(result).toMatchObject({ ...suggestion, modelProfile: { id: 'openai-image' } });
        const [modelId, payload] = submit.mock.calls[0];
        expect(modelId).toBe(model.id);
        expect(JSON.stringify(payload)).toContain('夜景');
        expect(JSON.stringify(payload)).toContain('位图生成与保真编辑');
        expect(JSON.stringify(payload)).toContain('optimize_prompt');
        if (protocol === 'google-gemini' || protocol === 'anthropic-messages') expect(JSON.stringify(payload)).not.toContain('"strict":true');
    });
    it('accepts a structured text suggestion on text-only channels and refuses invalid output', async () => {
        const provider = createHostPromptOptimizer({ ...model, supportsTools: false });
        submit.mockResolvedValueOnce({ raw: {}, text: JSON.stringify(suggestion) })
            .mockResolvedValueOnce({ raw: {}, text: '没有返回优化结果' });
        expect(await provider.optimize(input)).toMatchObject(suggestion);
        expect(submit.mock.calls[0][1]).not.toHaveProperty('tools');
        await expect(provider.optimize(input)).rejects.toThrow('有效的优化建议');
    });
    it('checks image capability and cancellation before dispatch', async () => {
        const provider = createHostPromptOptimizer({ ...model, supportsMultimodal: false });
        await expect(provider.optimize({ ...input, context: { images: [{ title: '参考', url: 'data:image/png;base64,AA==' }] } })).rejects.toThrow('图片输入');
        const controller = new AbortController(); controller.abort();
        await expect(provider.optimize(input, { signal: controller.signal })).rejects.toThrow();
        expect(submit).not.toHaveBeenCalled();
    });
    it('uses the video builtin or only the chosen installed skill, with a single text request per polish', async () => {
        const id = 'manual-polish-test';
        const provider = createHostPromptOptimizer(model);
        const video = { ...input, generationMode: 'video', prompt: '拉远 @[skill:obsolete] @视频1' } as const;
        await skillsFsSaveFiles(id, [{ op: 'write', path: 'SKILL.md', content: '保留演员的位置。' }]);
        try {
            submit.mockResolvedValue({ raw: {}, text: JSON.stringify(suggestion) });
            await provider.optimize(video);
            await provider.optimize({ ...video, skillIds: [id] });
            await expect(provider.optimize({ ...video, skillIds: ['missing-polish-test'] })).rejects.toThrow('missing-polish-test');
            expect(submit).toHaveBeenCalledTimes(2);
            const [defaultPayload, manualPayload] = submit.mock.calls.map(([, payload]) => JSON.stringify(payload));
            expect(defaultPayload).toContain('多模态视频生成与续接');
            expect(defaultPayload).not.toContain('位图生成与保真编辑');
            expect(manualPayload).toContain('保留演员的位置。');
            expect(manualPayload).not.toContain('多模态视频生成与续接');
            expect(manualPayload).not.toContain('@[skill:obsolete]');
            expect(manualPayload).toContain('@视频1');
        } finally {
            await skillsFsDelete(id);
        }
    });
});
