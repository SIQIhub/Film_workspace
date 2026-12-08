import { beforeEach, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { publishGenerationJobResults } from '@/features/canvas/application/generation/publishJobResults';
import { addMediaKitScenes } from './scenes';
import type { GenerationJobStatus } from '@/commands/ai';
import { migrateCanvasNodeMedia } from '@/features/canvas/domain/projectMedia';
import { collectProjectMediaSources, replaceProjectMediaSources } from '@/features/portability/application/projectMedia';
import type { ProjectRecord } from '@/commands/projectState';

beforeEach(() => {
  useProjectStore.setState({ currentProjectId: 'scene-project' });
  vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
  useCanvasStore.getState().setCanvasData([{ id: 'report', type: 'jsonCardNode', position: { x: 0, y: 0 }, data: {
    rawContent: '', parsedJson: null, mediaKitTool: 'segment-scenes', generationJobId: 'scene-job', generationLastJobId: 'scene-job',
  } }], []);
});
it('retains downloaded scene clips in the report and adds only the selected clips', async () => {
  const job: GenerationJobStatus = { job_id: 'scene-job', status: 'succeeded', results: [
    { kind: 'text', source: '{"segments":[{"start_time":0,"end_time":4},{"start_time":4,"end_time":9}]}' },
    { kind: 'video', source: 'C:/app/videos/a.mp4', metadata: { startSeconds: 0, endSeconds: 4, label: '片段 1' } },
    { kind: 'video', source: 'C:/app/videos/b.mp4', metadata: { startSeconds: 4, endSeconds: 9, label: '片段 2' } },
  ] };
  await publishGenerationJobResults('report', job);
  expect(useCanvasStore.getState().nodes).toHaveLength(1);
  expect(useCanvasStore.getState().nodes[0].data.mediaKitScenes).toHaveLength(2);
  const nodes = await migrateCanvasNodeMedia(useCanvasStore.getState().nodes, async request => ({ source: request.source, assetId: `asset:${request.field}` }));
  expect(nodes[0].data.mediaReferences).toMatchObject({ 'mediaKitScenes[1].videoUrl': { status: 'ready', source: 'C:/app/videos/b.mp4' } });
  const record: ProjectRecord = { id: 'p', name: 'p', createdAt: 1, updatedAt: 1, nodeCount: 1, nodesJson: JSON.stringify(nodes), edgesJson: '[]', viewportJson: '{}', historyJson: '{}' };
  expect(collectProjectMediaSources(record).map(item => item.source)).toContain('C:/app/videos/b.mp4');
  expect(replaceProjectMediaSources(record, new Map([['C:/app/videos/b.mp4', 'bundle:b.mp4']])).nodesJson).toContain('bundle:b.mp4');
  addMediaKitScenes('report', [1]);
  expect(useCanvasStore.getState().nodes).toHaveLength(2);
  expect(useCanvasStore.getState().nodes[1].data).toMatchObject({ videoUrl: 'C:/app/videos/b.mp4', displayName: '片段 2' });
  addMediaKitScenes('report', [1]);
  expect(useCanvasStore.getState().nodes).toHaveLength(2);
});
