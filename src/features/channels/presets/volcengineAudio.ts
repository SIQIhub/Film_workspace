import type { ChannelProfileV2, ParamSpec } from '../domain/profile';

const choices = (key: string, label: string, values: (number | string)[], defaultValue: number | string): ParamSpec => ({
  key, label, type: 'enum', options: values.map(value => ({ label: String(value), value })), default: defaultValue,
});
export const doubaoAudioProfile: ChannelProfileV2 = {
  version: 2, id: 'volcengine-doubao-voice', name: '火山引擎 · 豆包语音',
  baseUrl: 'https://openspeech.bytedance.com', auth: { type: 'header', name: 'X-Api-Key' },
  docsUrl: 'https://docs.volcengine.com/docs/doubao-voice/audio-generation-http?lang=zh',
  operations: { 'audio.generate': {
    method: 'POST', path: '/api/v3/tts/create', body: 'json', imageEncoding: 'data-url',
    template: { model: '{{model}}', text_prompt: '{{prompt}}', references: '{{doubaoAudioReferences}}',
      audio_config: { format: '{{param.format}}', sample_rate: '{{param.sample_rate}}', speech_rate: '{{param.speech_rate}}',
        loudness_rate: '{{param.loudness_rate}}', pitch_rate: '{{param.pitch_rate}}', enable_subtitle: '{{param.enable_subtitle}}' },
      watermark: { aigc_watermark: '{{param.aigc_watermark}}', aigc_metadata: { enable: '{{param.metadata_enable}}',
        content_producer: '{{param.content_producer}}', produce_id: '{{param.produce_id}}',
        content_propagator: '{{param.content_propagator}}', propagate_id: '{{param.propagate_id}}' } } },
    response: { mode: 'sync', outputs: [{ path: 'audio', as: 'base64', kind: 'audio' }] }, errorPath: 'message',
  } },
  models: [{ id: 'seed-audio-1.0', label: 'Seed Audio 1.0', operations: ['audio.generate'], refs: { audio: 3, image: 1 }, mention: 'zh-at',
    params: [
      { key: 'speaker', label: '音色 ID', type: 'text' },
      { key: 'reference_pcm_sample_rate', label: 'PCM 参考音频采样率', type: 'number', min: 8000, max: 192000, step: 1, group: 'advanced' },
      { key: 'reference_pcm_channels', label: 'PCM 参考音频声道数', type: 'number', min: 1, max: 8, step: 1, group: 'advanced' },
      { key: 'reference_pcm_bits', label: 'PCM 参考音频位深', type: 'enum', options: [8, 16, 24, 32].map(value => ({ label: String(value), value })), group: 'advanced' },
      choices('format', '音频格式', ['wav', 'mp3', 'pcm', 'ogg_opus'], 'wav'),
      choices('sample_rate', '采样率', ['auto', 8000, 16000, 24000, 32000, 40000, 44100, 48000], 'auto'),
      { key: 'speech_rate', label: '语速', type: 'number', min: -50, max: 100, step: 1, default: 0 },
      { key: 'loudness_rate', label: '音量', type: 'number', min: -50, max: 100, step: 1, default: 0 },
      { key: 'pitch_rate', label: '音调', type: 'number', min: -12, max: 12, step: 1, default: 0 },
      { key: 'enable_subtitle', label: '字幕', type: 'boolean', default: false },
      { key: 'aigc_watermark', label: '音频水印', type: 'boolean', default: false },
      { key: 'metadata_enable', label: '元数据水印', type: 'boolean', default: false, group: 'advanced' },
      ...['content_producer', 'produce_id', 'content_propagator', 'propagate_id'].map((key, index): ParamSpec => ({
        key, label: ['内容生产者', '生产编号', '内容传播者', '传播编号'][index], type: 'text', group: 'advanced',
      })),
    ],
  }],
};
