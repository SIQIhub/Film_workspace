import type { ChannelProfileV2, ModelSpec } from '../domain/profile';
import { miniMaxH3ImageIds } from '../domain/miniMax';
import { openAIStandardProfile } from './openai';
import { miniMaxChinaVideoProfile } from './videoModels';

const imageBody = {
  model: '{{model}}', prompt: '{{prompt}}', area: '{{param.area}}', aspect_ratio: '{{param.aspect_ratio}}',
  size: '{{param.size}}', n: '{{param.n}}', response_format: 'url',
};

// MiniMax's published output sizes are rounded independently for each aspect ratio and area.
const pixelSizes = [
  ['1K', '1:1', '1024x1024'],
  ['2K', '1:1', '2048x2048'], ['2K', '4:3', '2368x1760'], ['2K', '3:4', '1760x2368'],
  ['2K', '16:9', '2720x1536'], ['2K', '9:16', '1536x2720'], ['2K', '3:1', '3552x1184'], ['2K', '1:3', '1184x3552'],
  ['4K', '1:1', '4096x4096'], ['4K', '4:3', '4736x3552'], ['4K', '3:4', '3552x4736'],
  ['4K', '16:9', '5472x3072'], ['4K', '9:16', '3072x5472'], ['4K', '3:1', '7104x2368'], ['4K', '1:3', '2368x7104'],
];
const imageModels: ModelSpec[] = miniMaxH3ImageIds.map((id) => ({
  id, operations: ['image.generate', 'image.edit'],
  modes: [
    { id: 'text-to-image', label: '文生图', operation: 'image.generate' },
    { id: 'image-edit', label: '图片编辑', operation: 'image.edit', slots: [{ key: 'image', label: '参考图', kind: 'image', min: 1, max: 16 }] },
  ],
  params: [
    { key: 'area', label: '分辨率', type: 'enum', default: '4K',
      options: ['1K', '2K', '4K'].map(value => ({ label: value, value })) },
    { key: 'aspect_ratio', label: '宽高比', type: 'enum', default: 'auto',
      options: ['auto', '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9', '9:21', '3:1', '1:3']
        .map(value => ({ label: value === 'auto' ? '自动' : value, value })) },
    { key: 'size', label: '指定尺寸', type: 'text', default: 'auto',
      options: [{ label: '自动', value: 'auto' }, ...pixelSizes.map(([resolution, ratio, value]) => ({
        label: `${value.replace('x', ' × ')} · ${resolution} · ${ratio}`, value,
      }))] },
    { key: 'n', label: '数量', type: 'number', min: 1, max: 10, step: 1, default: 1 },
  ],
}));

const speechModels: ModelSpec[] = [
  'speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo',
].map((id) => ({
  id, operations: ['audio.generate'],
  params: [
    { key: 'voice', label: '音色 ID', type: 'text', default: 'male-qn-qingse', required: true },
    { key: 'speed', label: '语速', type: 'number', min: 0.5, max: 2, step: 0.1, default: 1 },
  ],
}));

export const miniMaxMPlanProfile: ChannelProfileV2 = {
  version: 2, id: 'minimax-m-plan', name: 'MiniMax M Plan', baseUrl: 'https://api.minimax.cn',
  auth: { type: 'bearer' }, docsUrl: 'https://platform.minimax.cn/docs/m-plan/intro',
  operations: {
    'models.list': openAIStandardProfile.operations['models.list'],
    chat: {
      ...openAIStandardProfile.operations.chat!,
      template: { model: '{{model}}', messages: '{{messages}}', tools: '{{tools}}', tool_choice: '{{toolChoice}}', max_tokens: '{{param.max_tokens}}' },
    },
    'image.generate': { ...openAIStandardProfile.operations['image.generate']!, template: imageBody },
    'image.edit': { ...openAIStandardProfile.operations['image.edit']!, template: imageBody },
    'audio.generate': {
      method: 'POST', path: '/v1/t2a_v2', body: 'json',
      template: {
        model: '{{model}}', text: '{{prompt}}', stream: false, output_format: 'url',
        voice_setting: { voice_id: '{{param.voice}}', speed: '{{param.speed}}' }, audio_setting: { format: 'mp3' },
      },
      response: { mode: 'sync', outputs: [{ path: 'data.audio', as: 'url', kind: 'audio' }] },
      errorPath: 'base_resp.status_msg',
    },
    'video.generate': miniMaxChinaVideoProfile.operations['video.generate'],
  },
  models: [
    { id: 'MiniMax-M3.1-Flash', operations: ['chat'], params: [{ key: 'max_tokens', label: '最大输出 token', type: 'number', min: 1, step: 1 }] },
    ...imageModels, ...speechModels,
    ...miniMaxChinaVideoProfile.models.filter((model) => model.id === 'MiniMax-H3'),
  ],
};
