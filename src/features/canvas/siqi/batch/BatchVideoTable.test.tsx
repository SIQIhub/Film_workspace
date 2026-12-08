// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { BatchVideoTable } from './BatchVideoTable';
import { batchData } from './hostGraph';
import { patchBatchTable } from './hostActions';
import { recoverPersistedGenerationResult } from '../../application/generationRecovery';
vi.mock('../../application/generationRecovery', () => ({recoverPersistedGenerationResult: vi.fn()}));
vi.mock('@/features/library/ui/GenerationDetailsDialog', () => ({openGenerationDetails: vi.fn()}));
import { pickMediaKitFiles } from '@/features/mediakit/MediaKitTools';

vi.mock('@xyflow/react', async original => ({...await original<typeof import('@xyflow/react')>(),Handle: () => null}));
vi.mock('@/features/mediakit/MediaKitTools', async original => ({...await original<typeof import('@/features/mediakit/MediaKitTools')>(),pickMediaKitFiles:vi.fn()}));
afterEach(cleanup);
it('imports separate original nodes in file order and edits matting format through the table', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  useProjectStore.setState({currentProjectId:'video-import-test'});
  useCanvasStore.getState().setCanvasData([{id:'table',type:'batch-table',position:{x:0,y:0},data:{batchTable:{operation:'matte-portrait-video',concurrency:1,rows:[{id:'initial-row',enabled:true,inputNodeIds:[],prompt:''}]}}}],[]);
  vi.mocked(pickMediaKitFiles).mockResolvedValue(['C:/media/b.mov','C:/media/a.mov']);
  const run = vi.fn(), report = vi.fn();
  function Table() {
    const nodes = useCanvasStore(state => state.nodes), table = batchData(nodes.find(n => n.id === 'table'))!.batchTable;
    return <BatchVideoTable id="table" table={table} nodes={nodes} batches={[]} disabled={false} patch={value => patchBatchTable('table',value)} run={run} retry={vi.fn()} focus={vi.fn()} report={report}/>;
  }
  render(<Table/>);
  fireEvent.click(screen.getByRole('button',{name:'导入多个视频'}));
  await waitFor(() => expect(screen.getAllByLabelText('原视频')).toHaveLength(2));
  expect(pickMediaKitFiles).toHaveBeenCalledWith('video',true,'matte-portrait-video');
  const store = () => useCanvasStore.getState();
  const table = () => batchData(store().nodes.find(n => n.id === 'table'))!.batchTable;
  expect(table().rows.map(row => store().nodes.find(node => node.id === row.mediaKitVideoNodeId)?.data.localVideoUrl)).toEqual(['C:/media/b.mov','C:/media/a.mov']);
  fireEvent.click(screen.getByRole('button',{name:'WEBM'}));
  fireEvent.click(screen.getByRole('option',{name:'MOV'}));
  expect(table().mediaKitValues?.format).toBe('MOV');
  fireEvent.click(screen.getAllByRole('button',{name:'执行'})[1]);
  expect(run).toHaveBeenCalledWith([table().rows[1].id]);
  const first = table().rows[0];
  fireEvent.click(screen.getByRole('checkbox',{name:'启用第 1 行'}));
  expect(table().rows[0].enabled).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'批量任务'}));
  fireEvent.click(screen.getByRole('option',{name:'视频对口型'}));
  expect(table().operation).toBe('lip-sync');
  expect(screen.getByRole('button',{name:'共用配音'})).toBeTruthy();
  expect(first.mediaKitVideoNodeId).toBeTruthy();
  expect(report).not.toHaveBeenCalled();
});

it('recovers a local publication failure against the exact original receipt without creating an attempt', async () => {
  useProjectStore.setState({currentProjectId:'recover-project'});
  vi.mocked(recoverPersistedGenerationResult).mockResolvedValue({status:'succeeded',policy:'poll-download-persist-only',nodeIds:['out'],job:{job_id:'paid',status:'succeeded',result:'/v.mov'}});
  const retry = vi.fn(), run = vi.fn();
  render(<BatchVideoTable id="table" table={{operation:'erase-video-subtitle',rows:[{id:'one',enabled:true,inputNodeIds:[],prompt:''}],concurrency:1}}
    nodes={[{id:'out',type:'videoNode',position:{x:0,y:0},data:{videoUrl:null,aspectRatio:'auto',generationJobId:'paid'}}]}
    batches={[{id:'run',projectId:'recover-project',sourceNodeId:'table',mode:'batch_video',createdAt:'',updatedAt:'',status:'partial_failed',items:[{id:'i',rowId:'one',nodeId:'out',taskId:'paid',status:'failed',costUncertain:true,retryCount:0,errorDetails:'本地发布失败'}]}]}
    disabled={false} patch={vi.fn()} run={run} retry={retry} focus={vi.fn()} report={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'取回原任务'}));
  await waitFor(() => expect(recoverPersistedGenerationResult).toHaveBeenCalledWith({jobId:'paid',nodeIds:['out']}));
  expect(run).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled();
});

it('retrieves an interrupted download by original receipt after deleting the running result', async () => {
  const channel = await import('@/features/channels/runtime/channelExecution');
  const { refreshBatchResults } = await import('./hostGeneration');
  const receipt = vi.spyOn(channel,'getChannelJob').mockReturnValue({job_id:'paid',status:'running',result:null});
  const recover = vi.spyOn(channel,'recoverChannelJob').mockImplementation(async id => ({job_id:id,status:'running',result:null}));
  const wait = vi.spyOn(channel,'waitForChannelJob').mockImplementation(async id => {
    const done = {job_id:id,status:'succeeded' as const,result:'/restored.mov'};
    receipt.mockReturnValue(done);
    return done;
  });
  const submit = vi.spyOn(channel,'submitChannelJob');
  try {
    useProjectStore.setState({currentProjectId:'recover-project'});
    const row = {id:'one',enabled:true,inputNodeIds:[],prompt:''};
    const item = {id:'i',rowId:row.id,nodeId:'out',taskId:'paid',status:'running' as const,retryCount:0};
    useCanvasStore.getState().setCanvasData([
      {id:'table',type:'batch-table',position:{x:0,y:0},data:{batchTable:{operation:'erase-video-subtitle',rows:[row],concurrency:1},generationBatches:[{id:'run',projectId:'recover-project',sourceNodeId:'table',mode:'batch_video',createdAt:'',updatedAt:'',status:'running',items:[item]}]}},
      {id:'out',type:'videoNode',position:{x:0,y:0},data:{videoUrl:null,aspectRatio:'auto',isGenerating:true,generationJobId:'paid',batchRowId:'one',batchRunId:'run',batchSourceNodeId:'table',batchItemId:'i',batchAttempt:0}}
    ],[]);
    const state = useCanvasStore.getState();
    state.commitGraphTransaction({expectedRevision:state.revision,nodes:state.nodes.filter(n=>n.id!=='out'),edges:[],selectedNodeId:'table'});
    refreshBatchResults('table');
    receipt.mockReturnValue({job_id:'paid',status:'recoverable_wait',resumable:true,result:null,error:'下载中断'});
    refreshBatchResults('table');
    const get = () => batchData(useCanvasStore.getState().nodes.find(n=>n.id==='table'))!;
    expect(get().generationBatches![0].items[0]).toMatchObject({status:'failed',costUncertain:true,errorDetails:expect.stringContaining('待取回')});
    const run = vi.fn(), retry = vi.fn();
    render(<BatchVideoTable id="table" table={get().batchTable} nodes={useCanvasStore.getState().nodes} batches={get().generationBatches!}
      disabled={false} patch={vi.fn()} run={run} retry={retry} focus={vi.fn()} report={vi.fn()}/>);
    expect(screen.getByRole('button',{name:'执行启用行'}).hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('button',{name:'重试'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'取回原任务'}));
    await waitFor(()=>expect(get().generationBatches![0].items[0]).toMatchObject({status:'succeeded',taskId:'paid',retryCount:0}));
    expect(recover).toHaveBeenCalledWith('paid'); expect(wait).toHaveBeenCalledWith('paid');
    expect(useCanvasStore.getState().nodes.map(n=>n.id)).toEqual(['table']);
    expect(submit).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled(); expect(retry).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});
