import { describe, expect, it } from 'vitest';
import type { ProjectRecord } from '@/commands/projectState';
import { collectProjectMediaSources, replaceProjectMediaSources } from './projectMedia';

describe('project media inventory', () => {
  it('collects scoped Director Studio reference URLs and audio/video fields', () => {
    const record: ProjectRecord = {
      id: 'project',
      name: 'Media',
      createdAt: 1,
      updatedAt: 1,
      nodeCount: 1,
      nodesJson: JSON.stringify([{
        id: 'node',
        data: {
          referenceImages: [{ url: 'data:image/png;base64,AA==' }],
          documentation: { url: 'https://example.com/docs' },
          localVideoUrl: '/tmp/video.mp4',
          localAudioUrl: '/tmp/audio.wav',
          backgroundPanoramaUrl: '/tmp/panorama.jpg',
        },
      }]),
      edgesJson: '[]',
      viewportJson: '{}',
      historyJson: '{}',
      imagePoolJson: '[]',
    };
    const sources = collectProjectMediaSources(record).map((item) => item.source);
    expect(sources).toContain('data:image/png;base64,AA==');
    expect(sources).toContain('/tmp/video.mp4');
    expect(sources).toContain('/tmp/audio.wav');
    expect(sources).toContain('/tmp/panorama.jpg');
    expect(sources).not.toContain('https://example.com/docs');
  });
  it('packages conversion results and frozen batch references across current and undo graphs without rewriting prompt text', () => {
    const data = { mediaConversion: { resultStorageKey: 'asset-media:converted', sourceFingerprint: 'opaque' }, generationBatches: [{ items: [{ inputSnapshot: {
      request: { prompt: 'asset-media:prompt-is-text', referenceImages: ['asset-media:reference'], referenceSlots: { first_frame: ['asset-media:slot'] } },
      references: [{ kind: 'image', imageUrl: 'asset-media:original' }],
    } }] }] };
    const record: ProjectRecord = { id: 'project', name: 'Batch', createdAt: 1, updatedAt: 1, nodeCount: 1,
      nodesJson: JSON.stringify([{ id: 'node', type: 'batch-table', data }]), edgesJson: '[]', viewportJson: '{}',
      historyJson: JSON.stringify({ past: [{ nodes: [{ id: 'old', data }], edges: [] }], future: [] }), imagePoolJson: '[]' };
    const sources = collectProjectMediaSources(record);
    expect(sources.map(source => source.source).sort()).toEqual(['asset-media:converted', 'asset-media:original', 'asset-media:reference', 'asset-media:slot']);
    expect(sources.every(source => source.roles.some(role => role.startsWith('history.')))).toBe(true);
    const portable = replaceProjectMediaSources(record, new Map(sources.map(source => [source.source, source.source.replace('asset-media:', 'bundle:')])));
    expect(portable.nodesJson).toContain('bundle:converted'); expect(portable.historyJson).toContain('bundle:slot');
    expect(portable.nodesJson).toContain('asset-media:prompt-is-text'); expect(portable.nodesJson).not.toContain('asset-media:reference');
  });
});
