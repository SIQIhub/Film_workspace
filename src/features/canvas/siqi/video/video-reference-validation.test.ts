import { describe, expect, it } from 'vitest';
import { DEFAULT_VIDEO_INPUT_SCHEMA } from '../../application/videoInputSchema';
import type { VideoCatalogEntry } from '../../application/videoModelCatalog';
import { videoReferenceDurationError } from './video-reference-validation';
const model: VideoCatalogEntry = { id: 'm', providerId: 'test', providerLabel: 'test', modelId: 'doubao-seedance-2-0-260128', modelLabel: 'Seedance', usable: true, supportedDurations: ['5'], supportedAspectRatios: ['16:9'], supportedResolutions: ['720p'], inputSchema: { ...DEFAULT_VIDEO_INPUT_SCHEMA, video: { enabled: true, min: 0, max: 3, field: 'video' } } };
describe('source video reference limits', () => {
  it('enforces Seedance minimum and official total reference duration, not output duration', () => {
    expect(videoReferenceDurationError(model, [1900])).toContain('至少 2 秒');
    expect(videoReferenceDurationError(model, [8000, 8000])).toContain('15 秒');
    expect(videoReferenceDurationError(model, [7000, 8000])).toBe('');
    expect(videoReferenceDurationError(model, [3000, 3000, 3000, 3000])).toContain('3 段');
  });
  it('uses declared mode slots and rejects invalid measured durations', () => {
    const entry = { ...model, modes: [{ mode: { id: 'text', label: 'text', operation: 'video.generate' as const, slots: [] }, operation: 'video.generate' as const, params: [], slots: [] }] };
    expect(videoReferenceDurationError(entry, [3000], 'text')).toContain('不支持参考视频');
    expect(videoReferenceDurationError(model, [Number.NaN])).toContain('时长');
  });
});
