import type { ChannelProfileV2, ModelSpec, OperationSpec } from '../domain/profile';

// Migrated from SIQI plugin-packages/volcengine-mediakit{,-depth}/manifest.json.
// These templates are offered for explicit configuration, never installed or enabled automatically.
const processingParams: ModelSpec['params'] = [{ key: 'client_token', label: '任务幂等标识', type: 'text', display: 'hidden' }];
const poll: Extract<OperationSpec['response'], { mode: 'async' }> = {
  mode: 'async', taskIdPath: 'task_id', poll: {
    method: 'GET', path: '/api/v1/tasks/{{taskId}}', intervalSec: 5, timeoutMin: 60,
    statusPath: 'status', success: ['completed'], failure: ['failed', 'cancelled', 'canceled'],
    outputs: [{ path: 'result.video_url', as: 'url', kind: 'video' }],
  },
};
export const mediaKitEnhanceProfile: ChannelProfileV2 = {
  version: 2, id: 'volcengine-mediakit', name: '火山 MediaKit 视频画质增强',
  baseUrl: 'https://mediakit.cn-beijing.volces.com', auth: { type: 'bearer' },
  docsUrl: 'https://docs.volcengine.com/docs/intelligent-processing/enhance-video-generative?lang=en',
  operations: { 'video.generate': { method: 'POST', path: '/api/v1/tools/enhance-video-generative', body: 'json', imageEncoding: 'url',
    template: { video_url: '{{video}}', resolution: '{{param.resolution}}', fps: '{{param.fps}}',
      bitrate_level: '{{param.bitrate_level}}', bitrate: '{{param.bitrate}}', client_token: '{{param.client_token}}' },
    response: poll, errorPath: 'error.message' } },
  models: [{ id: 'volcengine-mediakit-enhance-video', label: 'MediaKit 视频画质增强', operations: ['video.generate'], refs: { video: 1 },
    processing: { operation: 'enhance', maxSourceSeconds: 180, fpsPolicy: 'keep_source' },
    params: [...processingParams,
      { key: 'resolution', label: '分辨率', type: 'enum', default: '1080p', options: ['720p','1080p','2k','4k'].map(value => ({ label: value.toUpperCase(), value })) },
      { key: 'fps', label: '帧率', type: 'number', min: 15, max: 120, step: 1 },
      { key: 'bitrate_level', label: '码率档位', type: 'enum', options: ['low','medium','high'].map(value => ({ label: value, value })) },
      { key: 'bitrate', label: '码率 (kbps)', type: 'number', min: 10, max: 150000, step: 1 },
    ] }],
};
export const mediaKitDepthProfile: ChannelProfileV2 = {
  version: 2, id: 'volcengine-mediakit-depth', name: '火山 MediaKit 视频相对深度',
  baseUrl: 'https://mediakit.cn-beijing.volces.com', auth: { type: 'bearer' },
  docsUrl: 'https://docs.volcengine.com/docs/intelligent-processing/submit-deep-motion-capture-task-api?lang=zh',
  operations: { 'video.generate': { method: 'POST', path: '/api/v1/tools/video-depth', body: 'json', imageEncoding: 'url',
    template: { video_url: '{{video}}', model: 'standard', client_token: '{{param.client_token}}' }, response: poll, errorPath: 'error.message' } },
  models: [{ id: 'volcengine-mediakit-video-depth', label: 'MediaKit 视频相对深度', operations: ['video.generate'], refs: { video: 1 },
    processing: { operation: 'depth', maxSourceSeconds: 600, fpsPolicy: 'keep_source' }, params: processingParams }],
};
