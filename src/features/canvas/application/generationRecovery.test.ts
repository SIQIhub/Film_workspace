import 'fake-indexeddb/auto';
import * as assetStorage from '@/features/assets/application/assetMediaStorage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CANVAS_NODE_TYPES, type CanvasNode } from '../domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { recoverPersistedGenerationResult } from './generationRecovery';

const { recoverCustomProviderJobMock, waitForChannelJobMock } = vi.hoisted(() => ({
  recoverCustomProviderJobMock: vi.fn(),
  waitForChannelJobMock: vi.fn(),
}));
vi.mock('@/features/channels/runtime/channelExecution', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/channels/runtime/channelExecution')>(), waitForChannelJob: waitForChannelJobMock,
}));

vi.mock('../infrastructure/providerGateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../infrastructure/providerGateway')>();
  return { ...actual, recoverCustomProviderJob: recoverCustomProviderJobMock };
});

function resultNode(id: string, jobId = 'job-1'): CanvasNode {
  return {
    id,
    type: CANVAS_NODE_TYPES.exportImage,
    position: { x: 0, y: 0 },
    data: {
      imageUrl: null,
      previewImageUrl: null,
      aspectRatio: '1:1',
      generationJobId: jobId,
      generationJobState: 'recoverable_wait',
      generationError: 'download failed',
      isGenerating: false,
    },
  } as CanvasNode;
}

describe('recoverPersistedGenerationResult', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    recoverCustomProviderJobMock.mockReset();
    waitForChannelJobMock.mockReset();
    useProjectStore.setState({currentProjectId:'original-project'});
    useCanvasStore.setState({ nodes: [resultNode('result-1')], edges: [] });
  });

  it('publishes each recovered native output once with its own media kind and batch index', async () => {
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'video', result: '/local/movie.mp4', results: [
      { kind: 'video', source: '/local/movie.mp4' }, { kind: 'image', source: '/local/tail.png' }, { kind: 'audio', source: '/local/music.wav' },
    ] });
    const first = await recoverPersistedGenerationResult({ jobId: 'job-1' });
    expect(first.nodeIds).toHaveLength(3);
    const nodes = useCanvasStore.getState().nodes;
    expect(nodes.map((node) => node.type)).toEqual([CANVAS_NODE_TYPES.video, CANVAS_NODE_TYPES.exportImage, CANVAS_NODE_TYPES.audio]);
    expect(nodes.map((node) => node.data.batchIndex)).toEqual([0, 1, 2]);
    expect(nodes[0].data).toMatchObject({ videoUrl: '/local/movie.mp4' });
    expect(nodes[1].data).toMatchObject({ imageUrl: '/local/tail.png', generationLastJobId: 'job-1' });
    expect(nodes[2].data).toMatchObject({ audioUrl: '/local/music.wav', generationLastJobId: 'job-1' });
    await recoverPersistedGenerationResult({ jobId: 'job-1' });
    expect(useCanvasStore.getState().nodes).toHaveLength(3);
  });
  it('matches shared native-count placeholders to distinct outputs instead of copying the first', async () => {
    const nodes = [resultNode('one'), resultNode('two')];
    nodes.forEach((node, index) => { node.data.batchIndex = index; node.data.batchId = 'native'; });
    useCanvasStore.setState({ nodes, edges: [] });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: '/local/one.png', results: [
      { kind: 'image', source: '/local/one.png' }, { kind: 'image', source: '/local/two.png' },
    ] });
    await recoverPersistedGenerationResult({ jobId: 'job-1' });
    expect(useCanvasStore.getState().nodes.map((node) => node.data.imageUrl)).toEqual(['/local/one.png', '/local/two.png']);
  });
  it('maps out-of-order associated placeholders by batchIndex (A06)', async () => {
    const nodes = [resultNode('second'), resultNode('first')];
    nodes[0].data.batchIndex = 1;
    nodes[0].data.batchId = 'native';
    nodes[1].data.batchIndex = 0;
    nodes[1].data.batchId = 'native';
    useCanvasStore.setState({ nodes, edges: [] });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: '/local/first.png', results: [
      { kind: 'image', source: '/local/first.png' }, { kind: 'image', source: '/local/second.png' },
    ] });
    await recoverPersistedGenerationResult({ jobId: 'job-1' });
    const byId = Object.fromEntries(useCanvasStore.getState().nodes.map((node) => [node.id, node.data.imageUrl]));
    expect(byId).toEqual({ first: '/local/first.png', second: '/local/second.png' });
  });
  it('keeps a generation source editable when it retains the same legacy job handle as its result', async () => {
    const source = { id: 'source', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 0, y: 0 }, data: { prompt: 'Keep my prompt', generationJobId: 'job-1' } } as CanvasNode;
    useCanvasStore.setState({ nodes: [source, resultNode('result-1')], edges: [] });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: '/local/output.png' });
    expect((await recoverPersistedGenerationResult({ jobId: 'job-1' })).nodeIds).toEqual(['result-1']);
    expect(useCanvasStore.getState().nodes[0]).toEqual(source);
    expect(useCanvasStore.getState().nodes[1].data).toMatchObject({ imageUrl: '/local/output.png' });
  });
  it('does not perform recovery when the canvas node association is missing', async () => {
    await expect(recoverPersistedGenerationResult({ jobId: 'unrelated' }))
      .rejects.toThrow('当前画布没有');
    expect(recoverCustomProviderJobMock).not.toHaveBeenCalled();
  });

  it('projects a locally persisted image before reporting success', async () => {
    recoverCustomProviderJobMock.mockResolvedValue({
      job_id: 'job-1',
      status: 'succeeded',
      media_type: 'image',
      result: '/local/result.png',
      updated_at: 1234,
    });

    const result = await recoverPersistedGenerationResult({ jobId: 'job-1' });
    const node = useCanvasStore.getState().nodes[0];

    expect(result).toMatchObject({ status: 'succeeded', nodeIds: ['result-1'] });
    expect(node.data).toMatchObject({
      imageUrl: '/local/result.png',
      previewImageUrl: '/local/result.png',
      generationJobState: 'succeeded',
      generationLastJobId: 'job-1',
      generationJobId: null,
      generationError: null,
      isGenerating: false,
    });
  });

  it('does not report success when the durable result has no local media', async () => {
    recoverCustomProviderJobMock.mockResolvedValue({
      job_id: 'job-1',
      status: 'succeeded',
      media_type: 'image',
      result: null,
    });
    await expect(recoverPersistedGenerationResult({ jobId: 'job-1' }))
      .rejects.toThrow('结果尚未成功保存到本机');
  });
  it('waits for channel redownload before publishing, even if the attempt still returns the missing-file state', async () => {
    const id='custom-local-channel-job-recovery';
    useCanvasStore.setState({nodes:[resultNode('result-1',id)]});
    recoverCustomProviderJobMock.mockResolvedValue({job_id:id,status:'recoverable_wait',error:'本地结果素材不存在'});
    waitForChannelJobMock.mockResolvedValue({job_id:id,status:'succeeded',media_type:'video',result:'/local/recovered.mp4'});
    expect(await recoverPersistedGenerationResult({jobId:id})).toMatchObject({status:'succeeded'});
    expect(waitForChannelJobMock).toHaveBeenCalledOnce();
    expect(recoverCustomProviderJobMock).toHaveBeenCalledOnce();
  });
  it.each(['both', 'surviving', 'legacy'] as const)('writes the original second output to its chosen node (%s)', async scenario => {
    const first = resultNode('first'); const second = resultNode('second');
    first.data = { ...first.data, generationJobId: null, generationLastJobId: 'job-1', batchIndex: 0, imageUrl: '/original/first.png' };
    second.data = { ...second.data, generationJobId: null, generationLastJobId: 'job-1', batchIndex: scenario === 'legacy' ? undefined : 1, imageUrl: '/original/second.png' };
    useCanvasStore.setState({ nodes: scenario === 'both' ? [first, second] : [second], edges: [] });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', results: [
      { kind: 'image', source: '/restored/first.png' }, { kind: 'image', source: '/restored/second.png' },
    ] });
    expect((await recoverPersistedGenerationResult({ jobId: 'job-1', nodeIds: ['second'],
      ...(scenario === 'legacy' ? { legacyResultIndexes: new Map([['second', 1]]) } : {}) })).nodeIds).toEqual(['second']);
    expect(useCanvasStore.getState().nodes.map(node => [node.id, node.data.imageUrl])).toEqual(scenario === 'both'
      ? [['first', '/original/first.png'], ['second', '/restored/second.png']] : [['second', '/restored/second.png']]);
  });
  it.each(['project','away-and-back','job','deleted'] as const)('does not publish after %s ownership changes during recovery', async change => {
    recoverCustomProviderJobMock.mockImplementation(async()=>{
      if(change==='project' || change==='away-and-back') {
        useProjectStore.setState({currentProjectId:'other-project'});
        useCanvasStore.setState({nodes:[resultNode('result-1')]});
        if(change==='away-and-back') useProjectStore.setState({currentProjectId:'original-project'});
      } else if(change==='job') useCanvasStore.getState().updateNodeData('result-1',{generationJobId:'other-job'});
      else useCanvasStore.setState({nodes:[]});
      return {job_id:'job-1',status:'succeeded',media_type:'image',result:'/local/recovered.png'};
    });
    await expect(recoverPersistedGenerationResult({jobId:'job-1'})).rejects.toThrow('已改变');
    expect(useCanvasStore.getState().nodes.some(node=>node.data.imageUrl==='/local/recovered.png')).toBe(false);
  });
});


describe('durable browser recovery results', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    recoverCustomProviderJobMock.mockReset();
    useProjectStore.setState({ currentProjectId: 'durable-project' });
    useCanvasStore.setState({ nodes: [resultNode('result-1')], edges: [] });
  });

  it.each(['image', 'video', 'audio'] as const)('commits recovered %s bytes before clearing the pending job', async kind => {
    const blob = new Blob([new Uint8Array([71, 69, 78, 0, 255])], { type: `${kind}/${kind === 'image' ? 'png' : kind === 'video' ? 'mp4' : 'mpeg'}` });
    const temporary = URL.createObjectURL(blob);
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: kind, results: [{ kind, source: temporary }] });
    try {
      await recoverPersistedGenerationResult({ jobId: 'job-1' });
      const node = useCanvasStore.getState().nodes[0];
      const source = String(node.data[kind === 'image' ? 'imageUrl' : kind === 'video' ? 'videoUrl' : 'audioUrl']);
      expect(source).toMatch(/^asset-media:/);
      expect(node.data).toMatchObject({ generationJobId: null, generationLastJobId: 'job-1' });
      URL.revokeObjectURL(temporary);
      const stored = await assetStorage.readWorkspaceRecord<Blob>('media', source);
      expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(new Uint8Array(await blob.arrayBuffer()));
    } finally { URL.revokeObjectURL(temporary); }
  });

  it('reapplies an already completed result using the retained last job id without adding a node', async () => {
    useCanvasStore.getState().updateNodeData('result-1', {
      generationJobId: null, generationLastJobId: 'job-1', generationJobState: 'succeeded', imageUrl: 'blob:expired', previewImageUrl: 'blob:expired',
    });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: 'data:image/png;base64,R0VO' });
    await recoverPersistedGenerationResult({ jobId: 'job-1' });
    expect(recoverCustomProviderJobMock).toHaveBeenCalledOnce();
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    expect(useCanvasStore.getState().nodes[0].data.imageUrl).toMatch(/^asset-media:/);
  });

  it('keeps the existing node and job when durable media commit fails', async () => {
    vi.spyOn(assetStorage, 'persistAssetMedia').mockRejectedValueOnce(new Error('media write failed'));
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: 'blob:temporary' });
    const before = useCanvasStore.getState().nodes;
    await expect(recoverPersistedGenerationResult({ jobId: 'job-1' })).rejects.toThrow('media write failed');
    expect(useCanvasStore.getState().nodes).toEqual(before);
  });

  it('does not publish after switching projects while media is being persisted', async () => {
    vi.spyOn(assetStorage, 'persistAssetMedia').mockImplementationOnce(async () => {
      useProjectStore.setState({ currentProjectId: 'other-project' });
      useCanvasStore.setState({ nodes: [resultNode('result-1')] });
      return 'asset-media:late';
    });
    recoverCustomProviderJobMock.mockResolvedValue({ job_id: 'job-1', status: 'succeeded', media_type: 'image', result: 'blob:temporary' });
    await expect(recoverPersistedGenerationResult({ jobId: 'job-1' })).rejects.toThrow('已改变');
    expect(useCanvasStore.getState().nodes[0].data.imageUrl).toBeNull();
  });
});
