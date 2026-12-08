// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ image: vi.fn(), video: vi.fn(), prepare: vi.fn(), embed: vi.fn(), rename: vi.fn(), persistVideo: vi.fn(), isTauri: vi.fn(() => false) }));
vi.mock(import('@tauri-apps/api/core'), async (original) => ({
  ...await original(), isTauri: mocks.isTauri,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock(import('../application/canvasServices'), (original) => original().then((actual) => ({
  ...actual, canvasAiGateway: { ...actual.canvasAiGateway, getGenerateImageJob: mocks.image },
  canvasVideoGateway: { ...actual.canvasVideoGateway, getGenerateVideoJob: mocks.video },
  materializeProviderAwareImageResult: async (_provider: string, source: string) => source,
})));
vi.mock(import('../application/imageData'), async (original) => ({ ...await original(), prepareNodeImage: mocks.prepare }));
vi.mock(import('@/commands/image'), async (original) => ({ ...await original(),
  embedStoryboardImageMetadata: mocks.embed, renameLocalMediaFiles: mocks.rename, persistVideoSource: mocks.persistVideo }));
import { useCanvasGenerationPolling } from './useCanvasGenerationPolling';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasNodeData, type CanvasNodeType } from '../domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { withCanvasHistoryAgentTurn } from '@/stores/canvasHistory';
import { rollbackAgentTurn } from '@/features/canvas/agent/application/agentCanvasRollback';

beforeEach(() => {
  vi.resetAllMocks();
  useCanvasStore.setState({ nodes: [], edges: [], history: { past: [], future: [] } });
  mocks.prepare.mockImplementation(async (source: string) => ({ imageUrl: source, previewImageUrl: source, aspectRatio: '16:9' }));
  mocks.embed.mockResolvedValue('/local/embedded.png');
  mocks.rename.mockResolvedValue({ primaryPath: '/local/renamed.png', fileName: 'renamed.png' });
  mocks.persistVideo.mockImplementation(async (source: string) => source);
});
afterEach(cleanup);
function pollNodeUntil(id: string, expected: Partial<CanvasNodeData>, timeout?: number) {
  renderHook((apiKeys) => useCanvasGenerationPolling(useCanvasStore((state) => state.nodes), apiKeys), { initialProps: {} });
  return waitFor(() => expect(useCanvasStore.getState().nodes.find((node) => node.id === id)?.data).toMatchObject(expected), { timeout });
}
const activeJob = (generationJobId: string) => ({ isGenerating: true, generationJobId });
const addPendingNode = (type: CanvasNodeType, jobId: string, data?: Partial<CanvasNodeData>) =>
  useCanvasStore.getState().addNode(type, { x: 0, y: 0 }, { ...activeJob(jobId), ...data });
const seedPendingResult = (type: CanvasNodeType, data: Partial<CanvasNodeData>) =>
  useCanvasStore.setState({ nodes: [{ id: 'result', type, position: { x: 0, y: 0 }, data: { ...data, ...activeJob('job') } } as CanvasNode] });

describe('typed channel result polling', () => {
  beforeEach(() => { mocks.isTauri.mockReturnValue(true); });
  it.each([CANVAS_NODE_TYPES.exportImage, CANVAS_NODE_TYPES.imageEdit])('keeps %s publication in the originating Agent turn', async (resultType) => {
    const previousProjectId = useProjectStore.getState().currentProjectId;
    useProjectStore.setState({ currentProjectId: 'poll-owned-project' });
    try {
      const sourceId = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.imageEdit, { x: 0, y: 0 }, { prompt: 'Original prompt' });
      const graph = () => ({ nodes: useCanvasStore.getState().nodes.map(({ selected: _selected, ...node }) => node), edges: useCanvasStore.getState().edges });
      const before = graph();
      const depth = useCanvasStore.getState().history.past.length;
      const owner = JSON.stringify(['poll-owned-project', 'poll-owned-run']);
      let resultId = '';
      withCanvasHistoryAgentTurn(owner, () => {
        const state = useCanvasStore.getState();
        state.updateNodeData(sourceId, { prompt: 'Agent prompt' });
        resultId = state.addNode(resultType, { x: 500, y: 0 }, {
          imageUrl: null, aspectRatio: '1:1', ...activeJob('owned-job'),
          generationStartedAt: Date.now(), generationAgentTurnId: owner,
        });
        state.addEdge(sourceId, resultId);
      });
      mocks.image.mockResolvedValue({ job_id: 'owned-job', status: 'succeeded', phase: 'done', updated_at: 42,
        network_route: 'direct', results: [{ kind: 'image', source: '/local/provider.png' }] });
      await pollNodeUntil(resultId, { generatedFileName: 'renamed.png' });
      expect(rollbackAgentTurn({ projectId: 'poll-owned-project', runId: 'poll-owned-run' })).toMatchObject({ ok: true });
      expect(graph()).toEqual(before);
      expect(useCanvasStore.getState().history.past).toHaveLength(depth);
    } finally { useProjectStore.setState({ currentProjectId: previousProjectId }); }
  });
  it('publishes extra outputs without bypassing primary storyboard metadata and naming', async () => {
    seedPendingResult(CANVAS_NODE_TYPES.exportImage, {
      imageUrl: null, aspectRatio: '1:1',
      generationStoryboardMetadata: { gridRows: 1, gridCols: 2, frameNotes: ['one', 'two'] },
    });
    mocks.image.mockResolvedValue({ job_id: 'job', status: 'succeeded', result: '/local/primary.png', results: [
      { kind: 'image', source: '/local/primary.png' }, { kind: 'image', source: '/local/extra.png' },
    ] });
    await pollNodeUntil('result', { imageUrl: '/local/renamed.png' });
    expect(mocks.embed).toHaveBeenCalledWith('/local/primary.png', { gridRows: 1, gridCols: 2, frameNotes: ['one', 'two'] });
    expect(useCanvasStore.getState().nodes).toHaveLength(2);
    expect(useCanvasStore.getState().nodes[1].data).toMatchObject({ imageUrl: '/local/extra.png', batchIndex: 1, generationLastJobId: 'job' });
  });
  it.each([CANVAS_NODE_TYPES.video, CANVAS_NODE_TYPES.aiVideo])('preserves %s preparation and exposes its tail frame', async (type) => {
    seedPendingResult(type, { videoUrl: null, aspectRatio: '16:9' });
    mocks.video.mockResolvedValue({ job_id: 'job', status: 'succeeded', result: '/local/video.mp4', results: [
      { kind: 'video', source: '/local/video.mp4' }, { kind: 'image', source: '/local/tail.png' },
    ] });
    mocks.rename.mockResolvedValue({ primaryPath: '/local/renamed.mp4', fileName: 'renamed.mp4' });
    await pollNodeUntil('result', { localVideoUrl: '/local/renamed.mp4' });
    expect(useCanvasStore.getState().nodes[0].id).toBe('result');
    expect(useCanvasStore.getState().nodes[1]).toMatchObject({ type: CANVAS_NODE_TYPES.exportImage, data: { imageUrl: '/local/tail.png', generationLastJobId: 'job' } });
  });
});

it('publishes browser media without renaming a desktop file', async () => {
  const source = 'asset-media:image%2Fpng:browser-fixture';
  const id = addPendingNode(CANVAS_NODE_TYPES.imageEdit, 'browser-job');
  mocks.image.mockResolvedValue({ job_id: 'browser-job', status: 'succeeded', results: [{ kind: 'image', source }] });
  await pollNodeUntil(id, { imageUrl: source });
  expect(mocks.rename).not.toHaveBeenCalled();
});

it('downloads a URL-only video retry and keeps its remote and local names if native rename fails', async () => {
  const url = 'https://example.invalid/recover.mp4';
  mocks.isTauri.mockReturnValue(true);
  mocks.persistVideo.mockResolvedValue('/local/clip.mp4');
  mocks.rename.mockRejectedValue(new Error('rename denied'));
  const id = addPendingNode(CANVAS_NODE_TYPES.aiVideo, '', { generationRetryResultUrl: url });
  await pollNodeUntil(id, { videoUrl: url, localVideoUrl: '/local/clip.mp4', generatedFileName: 'clip.mp4', generationRetryResultUrl: null });
  expect(mocks.video).not.toHaveBeenCalled();
});

it('reads a restored audio URL as audio without creating a new job', async () => {
  const url = 'https://example.invalid/audio.wav';
  const blob = new Blob(['fixture'], { type: 'audio/wav' });
  const read = vi.spyOn(await import('../application/media/resources'), 'readMediaBlob').mockResolvedValue(blob);
  const save = vi.spyOn(await import('@/features/assets/application/assetMediaStorage'), 'persistAssetBlob').mockResolvedValue('asset-media:audio:fixture');
  try {
    const id = addPendingNode(CANVAS_NODE_TYPES.aiAudio, '', { generationRetryResultUrl: url });
    await pollNodeUntil(id, { audioUrl: 'asset-media:audio:fixture', generationRetryResultUrl: null, generationJobState: 'succeeded' });
    expect(read).toHaveBeenCalledWith(url, undefined, true);
    expect(save).toHaveBeenCalledWith(blob);
    expect(mocks.image).not.toHaveBeenCalled();
  } finally { read.mockRestore(); save.mockRestore(); }
});

it('retains the failed task identity for its original clip slot when clearing the active handle', async () => {
  const id = addPendingNode(CANVAS_NODE_TYPES.aiVideo, 'failed-slot-job');
  mocks.video.mockResolvedValue({ job_id: 'failed-slot-job', status: 'failed', error: 'upstream rejected the clip' });
  await pollNodeUntil(id, {
    isGenerating: false, generationJobId: null, generationJobState: 'failed', generationLastJobId: 'failed-slot-job',
  });
});

it.each([['audio', 'separate-voice', 'audio', 'audioUrl'], ['jsonCard', 'analyze-video-storyline', 'text', 'rawContent']] as const)(
  'publishes restored MediaKit %s results after 20 minutes', async (type, tool, kind, field) => {
    const source = kind === 'audio' ? '/audio.wav' : '{"storyline_clips":[]}';
    const id = addPendingNode(CANVAS_NODE_TYPES[type], 'restored', {
      mediaKitTool: tool, generationProviderId: 'volcengine-mediakit', generationStartedAt: Date.now() - 20 * 60000,
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    mocks.image.mockImplementationOnce(async () => {
      clock.mockReturnValue(Date.now() + 20 * 60000);
      return { status: 'running', job_id: 'restored' };
    }).mockResolvedValue({ status: 'succeeded', job_id: 'restored', results: [{ kind, source }] });
    await pollNodeUntil(id, {
      [field]: source, generationLastJobId: 'restored', isGenerating: false,
    }, 2500).finally(() => clock.mockRestore());
  });
