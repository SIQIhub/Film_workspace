import type { ChannelProfileV2, ModelSpec, OperationSpec } from '../domain/profile';
import { sameParameterValue } from '../domain/parameterValue';

/** OpenAI's JSON generation and explicit repeated image[] multipart edit contract. */
export const openAIStandardProfile: ChannelProfileV2 = {
  version: 2,
  id: 'openai-standard',
  name: 'OpenAI 标准',
  baseUrl: 'https://api.openai.com',
  auth: { type: 'bearer' },
  docsUrl: 'https://platform.openai.com/docs/api-reference',
  operations: {
    chat: {
      method: 'POST',
      path: '/v1/chat/completions',
      body: 'json',
      template: {
        model: '{{model}}',
        messages: '{{messages}}',
        tools: '{{tools}}',
        tool_choice: '{{toolChoice}}',
        temperature: '{{param.temperature}}',
        max_tokens: '{{param.max_tokens}}',
        top_p: '{{param.top_p}}',
        max_completion_tokens: '{{param.max_completion_tokens}}',
        parallel_tool_calls: '{{param.parallel_tool_calls}}',
        stream: '{{param.stream}}',
        stream_options: '{{chatPayload.stream_options}}',
        response_format: '{{chatPayload.response_format}}',
        stop: '{{chatPayload.stop}}',
        reasoning_effort: '{{param.reasoning_effort}}',
      },
      response: { mode: 'sync', outputs: [] },
      errorPath: 'error.message',
    },
    'image.generate': {
      method: 'POST',
      path: '/v1/images/generations',
      body: 'json',
      template: {
        model: '{{model}}',
        prompt: '{{prompt}}',
        n: '{{param.n}}',
        size: '{{param.size}}',
        quality: '{{param.quality}}',
      },
      response: {
        mode: 'sync',
        outputs: [
          { path: 'data[*].b64_json', as: 'base64', kind: 'image' },
          { path: 'data[*].url', as: 'url', kind: 'image' },
        ],
      },
      errorPath: 'error.message',
    },
    'image.edit': {
      method: 'POST',
      path: '/v1/images/edits',
      body: 'multipart',
      files: { field: 'image[]', cardinality: 'repeat' },
      template: {
        model: '{{model}}',
        prompt: '{{prompt}}',
        n: '{{param.n}}',
        size: '{{param.size}}',
        quality: '{{param.quality}}',
      },
      response: {
        mode: 'sync',
        outputs: [
          { path: 'data[*].b64_json', as: 'base64', kind: 'image' },
          { path: 'data[*].url', as: 'url', kind: 'image' },
        ],
      },
      errorPath: 'error.message',
    },
    'models.list': {
      method: 'GET',
      path: '/v1/models',
      body: 'none',
      response: { mode: 'sync', outputs: [] },
      errorPath: 'error.message',
    },
  },
  models: [
    {
      id: 'gpt-4o-mini',
      label: 'GPT-4o mini',
      operations: ['chat'],
      params: [
        { key: 'temperature', label: 'Temperature', type: 'number', min: 0, max: 2, step: 0.1 },
        { key: 'max_tokens', label: '最大输出 token', type: 'number', min: 1, step: 1 },
        { key: 'top_p', label: 'Top P', type: 'number', min: 0, max: 1 },
        { key: 'max_completion_tokens', label: '最大完成 token', type: 'number', min: 1, step: 1 },
        { key: 'parallel_tool_calls', label: '并行工具', type: 'boolean' },
        { key: 'reasoning_effort', label: '推理强度', type: 'text' },
        { key: 'stream', label: '流式输出', type: 'boolean', default: false },
      ],
    },
    {
      id: 'gpt-image-2',
      label: 'GPT Image 2',
      operations: ['image.generate', 'image.edit'],
      params: [
        { key: 'n', label: '数量', type: 'number', min: 1, max: 10, step: 1, default: 1 },
        {
          key: 'size', label: '尺寸', type: 'enum', default: '1024x1024',
          options: ['1024x1024', '1536x1024', '1024x1536', 'auto'].map((value) => ({ label: value, value })),
        },
        {
          key: 'quality', label: '质量', type: 'enum',
          options: ['auto', 'low', 'medium', 'high'].map((value) => ({ label: value, value })),
        },
      ],
      refs: { image: 16 },
      mention: 'natural',
    },
  ],
};

export const openAiSolId = 'gpt-6.2-sol';
const defaultChat = openAIStandardProfile.operations.chat!;
const solResponsesEndpoint: OperationSpec = { ...defaultChat, path: '/v1/responses', template: {
  model: '{{model}}', input: '{{chatPayload.input}}', instructions: '{{chatPayload.instructions}}',
  tools: '{{chatPayload.tools}}', tool_choice: '{{chatPayload.tool_choice}}', reasoning: '{{chatPayload.reasoning}}',
  max_output_tokens: '{{chatPayload.max_output_tokens}}', parallel_tool_calls: '{{param.parallel_tool_calls}}',
  temperature: '{{param.temperature}}', top_p: '{{param.top_p}}', stream: '{{param.stream}}',
} };

export function usesOfficialOpenAiChatTemplate(profile: ChannelProfileV2): boolean {
  return profile.connection?.vendor === 'openai' && profile.connection.service === 'api'
    && profile.baseUrl.replace(/\/+$/, '') === openAIStandardProfile.baseUrl && profile.auth.type === 'bearer'
    && !Object.keys(profile.headers ?? {}).length && sameParameterValue(profile.operations.chat, defaultChat);
}

export function openAiSolResponsesModel(label: string): ModelSpec {
  return {
    id: openAiSolId, label: openAiSolId, operations: ['chat'], params: structuredClone(openAIStandardProfile.models[0].params),
    modes: [{ id: 'chat-1', label, operation: 'chat', slots: [], endpoint: structuredClone(solResponsesEndpoint) }],
  };
}

export function usesOfficialSolResponses(profile: ChannelProfileV2, modelId?: string): boolean {
  return modelId === openAiSolId && usesOfficialOpenAiChatTemplate(profile)
    && sameParameterValue(profile.models.find(model => model.id === modelId)?.modes?.[0]?.endpoint, solResponsesEndpoint);
}

export function upgradeOfficialOpenAiSol(profile: ChannelProfileV2): ChannelProfileV2 {
  const model = profile.models.find(candidate => candidate.id === openAiSolId);
  const label = model?.modes?.[0]?.label;
  if (!model || !label || !['文本对话', 'Chat', 'chat'].includes(label) || !usesOfficialOpenAiChatTemplate(profile)) return profile;
  const replacement = openAiSolResponsesModel(label);
  const original = { ...replacement, modes: [{ ...replacement.modes![0], endpoint: defaultChat }] };
  if (!sameParameterValue(model, original)) return profile;
  return { ...profile, models: profile.models.map(candidate => candidate === model ? replacement : candidate) };
}

/** Relay video dialect: explicit JSON /v1/videos, not a guessed universal video API. */
export const openAICompatibleProfile: ChannelProfileV2 = {
  ...openAIStandardProfile,
  id: 'openai-compatible',
  name: 'OpenAI 兼容中转',
  baseUrl: 'https://relay.example.invalid',
  notes: [
    '请替换 baseUrl 并核对模型名；兼容接口的实际字段以所用服务商文档为准。',
    '视频模板采用 model/prompt/seconds/size JSON 格式，完成后鉴权下载 /v1/videos/{taskId}/content；若服务商使用其他格式，可在高级 JSON 中按其文档调整。',
  ],
  operations: {
    ...openAIStandardProfile.operations,
    'video.generate': {
      method: 'POST',
      path: '/v1/videos',
      body: 'json',
      template: {
        model: '{{model}}', prompt: '{{prompt}}',
        seconds: '{{param.seconds}}', size: '{{param.size}}',
      },
      response: {
        mode: 'async', taskIdPath: 'id',
        poll: {
          method: 'GET', path: '/v1/videos/{{taskId}}', intervalSec: 5, timeoutMin: 20,
          statusPath: 'status', success: ['completed'], failure: ['failed', 'cancelled'],
          progressPath: 'progress', outputs: [{ url: '/v1/videos/{{taskId}}/content', kind: 'video', auth: true }],
        },
      },
      errorPath: 'error.message',
    },
  },
  models: [
    ...openAIStandardProfile.models,
    {
      id: 'sora-2', label: 'Sora 2（核对中转站模型名）', operations: ['video.generate'],
      params: [
        {
          key: 'seconds', label: '时长（秒）', type: 'enum', default: '4',
          options: ['4', '8', '12'].map((value) => ({ label: value, value })),
        },
        {
          key: 'size', label: '尺寸', type: 'enum', default: '1280x720',
          options: ['1280x720', '720x1280'].map((value) => ({ label: value, value })),
        },
      ],
    },
  ],
};
