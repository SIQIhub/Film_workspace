import { readWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createJSONStorage } from 'zustand/middleware';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useChannelStore, projectChannelProviders, type ChannelRecord } from '@/features/channels/store/channelStore';
import { mediaKitEnhanceProfile, mediaKitDepthProfile } from '@/features/channels/presets/volcengineMediaKit';
import { getChannelJobAsync, recoverChannelJob, waitForChannelJob } from '@/features/channels/runtime/channelExecution';
import { renderRequest } from '@/features/channels/domain/template';
import { channelProfileSchema } from '@/features/channels/domain/profile';
import { buildVideoProcessingCatalog } from './video-processing-adapter';
import { assembleVideoProcessingJob, executeVideoProcessing, type VideoProcessingRequest } from './video-processing-execution';
import { readVideoProcessingMetadata } from './video-processing-metadata';
import { recoverPersistedGenerationResult } from '../../application/generationRecovery';

const native = vi.hoisted(()=>({enabled:false,create:vi.fn(),update:vi.fn()}));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => native.enabled }));
vi.mock('@/commands/ai', async original => ({ ...await original<typeof import('@/commands/ai')>(), createGenerationJob:native.create, updateGenerationJob:native.update }));
vi.mock('./video-processing-metadata', () => ({ readVideoProcessingMetadata: vi.fn() }));
const values = new Map<string, string>();
const originalFetch = globalThis.fetch;
const storage: Storage = { getItem: key => values.get(key) ?? null, setItem: (key,value) => { values.set(key,value); },
  removeItem: key => { values.delete(key); }, clear: () => values.clear(), key: index => [...values.keys()][index] ?? null, get length() { return values.size; } };
let providerCalls: { url: string; init?: RequestInit }[];
let responseMode: 'success' | 'reject' | 'failure' | 'wait' | 'unknown';
let downloadFails: boolean;
let pollCount: number;
let beforeSubmit: (() => void) | undefined;
function records(): ChannelRecord[] {
  return [mediaKitEnhanceProfile,mediaKitDepthProfile].map(source => {
    const profile = structuredClone(source); profile.auth = { type: 'none' };
    const op = profile.operations['video.generate']!;
    if (op.response.mode === 'async') op.response.poll.intervalSec = .001;
    return { profile, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 };
  });
}
function setup(operation: 'enhance' | 'depth' = 'enhance') {
  useChannelStore.setState({ channels: records() });
  useCanvasStore.getState().setCanvasData([{ id: 'source', type: 'videoNode', position: { x: 1, y: 1 }, data: {
    videoUrl: 'https://media.example/source.mp4', localVideoUrl: 'asset-media://original', durationSeconds: 3,
    naturalWidth: 1280, naturalHeight: 720, aspectRatio: '16:9', displayName: '原片',
  } }], []);
  const entry = buildVideoProcessingCatalog(useChannelStore.getState().channels).find(row => row.model.processing?.operation === operation)!;
  const request: VideoProcessingRequest = operation === 'enhance' ? { operation, params: { model: entry.id, resolution: '1080p', bitrateLevel: 'medium' } } : { operation, params: { model: entry.id } };
  return { entry, request, target: { anchorId: 'source', sourceId: 'source', original: 'asset-media://original', projectId: 'project' } };
}
beforeEach(() => {
  values.clear(); providerCalls = []; responseMode = 'success'; downloadFails = false; pollCount = 0; beforeSubmit = undefined;
  native.enabled=false; native.create.mockReset().mockResolvedValue(undefined); native.update.mockReset().mockResolvedValue(undefined);
  vi.mocked(readVideoProcessingMetadata).mockReset().mockResolvedValue({durationSeconds:3,width:1280,height:720});
  vi.stubGlobal('localStorage', storage); vi.stubGlobal('indexedDB', new IDBFactory());
  useChannelStore.persist.setOptions({ storage: createJSONStorage(() => storage) });
  useProjectStore.setState({ currentProjectId: 'project', currentProject: null });
  vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input); providerCalls.push({ url, init });
    if (url.startsWith('blob:')) return originalFetch(url);
    if (url.endsWith('/output.mp4')) {
      if (downloadFails) throw new TypeError('fixture offline');
      return new Response(new Blob(['fixture-video-bytes'], { type: 'video/mp4' }));
    }
    if (init?.method === 'POST') {
      beforeSubmit?.();
      if(responseMode==='unknown') throw new TypeError('response connection closed');
      return Response.json(responseMode === 'reject' ? { success: false, error: { code: 'bad_source', message: '无效原片' } } : { success: true, task_id: 'accepted-task' });
    }
    pollCount++;
    return Response.json(responseMode === 'failure' ? { status: 'failed', error: { code: 'processing_failed', message: '处理失败' } }
      : responseMode === 'wait' || pollCount === 1 ? { status: 'running' } : { status: 'completed', result: { video_url: 'https://media.example/output.mp4', duration: 3 } });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('migrated MediaKit processing execution', () => {
  it.each(['enhance','depth'] as const)('submits %s, polls, persists bytes and publishes one separate recoverable video node', async operation => {
    const { request, target } = setup(operation);
    const id = await executeVideoProcessing(target,request);
    const graph = useCanvasStore.getState(); const output = graph.nodes.find(node => node.id === id)!;
    expect(graph.nodes).toHaveLength(2); expect(graph.nodes[0].data.localVideoUrl).toBe('asset-media://original');
    expect(graph.edges).toMatchObject([{ source: 'source', target: id }]);
    expect(output.data).toMatchObject({ generationJobState: 'succeeded', isGenerating: false, videoUrl: expect.stringMatching(/^asset-media:/) });
    expect(await (await readWorkspaceRecord<Blob>('media', String(output.data.videoUrl)))!.text()).toBe('fixture-video-bytes');
    const post = providerCalls.find(call => call.init?.method === 'POST')!;
    expect(post.url).toContain(operation === 'depth' ? '/api/v1/tools/video-depth' : '/api/v1/tools/enhance-video-generative');
    const payload = JSON.parse(String(post.init!.body));
    expect(payload).toMatchObject(operation === 'depth' ? { video_url: 'https://media.example/source.mp4', model: 'standard' }
      : { video_url: 'https://media.example/source.mp4', resolution: '1080p', bitrate_level: 'medium' });
    expect(payload.client_token).toBeTruthy(); expect(payload).not.toHaveProperty('prompt'); expect(payload).not.toHaveProperty('fps');
    expect(providerCalls.filter(call => call.init?.method === 'POST')).toHaveLength(1);
    expect(await getChannelJobAsync(String(output.data.generationLastJobId))).toMatchObject({ status: 'succeeded' });
  });
  it('does not submit local-only video or invalid metadata and never creates a placeholder for validation failures', async () => {
    const { request,target }=setup();
    useCanvasStore.getState().updateNodeData('source',{ videoUrl: 'asset-media://original' });
    await expect(executeVideoProcessing(target,request)).rejects.toThrow('公网视频地址');
    expect(providerCalls).toEqual([]); expect(useCanvasStore.getState().nodes).toHaveLength(1);
    const {entry}=setup();
    for (const source of [{url:'https://media.example/v.mp4',durationSeconds:181,width:1280,height:720},
      {url:'https://media.example/v.mp4',durationSeconds:3,width:320,height:180}]) expect(() => assembleVideoProcessingJob(entry,request,source)).toThrow();
  });
  it('keeps processing models out of ordinary generation catalogs and rejects mismatched operations', () => {
    const {entry,request}=setup();
    expect(projectChannelProviders(useChannelStore.getState().channels)).toEqual([]);
    expect(channelProfileSchema.parse(entry.profile).models[0].processing?.operation).toBe('enhance');
    expect(() => assembleVideoProcessingJob(entry,{operation:'depth',params:request.params},{url:'https://media.example/a.mp4',durationSeconds:3})).toThrow('不支持');
  });
  it('enforces fps policy, exact bitrate precedence and depth fixed standard payload', async () => {
    const {entry,request}=setup();
    const source={url:'https://media.example/a.mp4',durationSeconds:3,width:1280,height:720};
    const input=assembleVideoProcessingJob(entry,{operation:'enhance',params:{...request.params,resolution:'2k',fps:60,bitrate:6000,bitrateLevel:'low'}},source);
    expect(input.params).toMatchObject({bitrate:6000}); expect(input.params).not.toHaveProperty('fps'); expect(input.params).not.toHaveProperty('bitrate_level');
    entry.model.processing={operation:'enhance',fpsPolicy:'user_select',fpsOptions:[30,60],maxSourceSeconds:180};
    expect(() => assembleVideoProcessingJob(entry,request,source)).toThrow('帧率');
    const depth=setup('depth');
    const rendered=await renderRequest(depth.entry.profile,assembleVideoProcessingJob(depth.entry,depth.request,source),'',async ref=>ref.path);
    expect(rendered.request.body).toMatchObject({mode:'json',json:{model:'standard'}});
  });
  it.each(['reject','failure'] as const)('reports %s without publishing media or retrying POST', async mode => {
    responseMode=mode; const {request,target}=setup();
    await expect(executeVideoProcessing(target,request)).rejects.toThrow();
    const result=useCanvasStore.getState().nodes[1];
    expect(result.data).toMatchObject({isGenerating:false,generationJobState:'failed',videoUrl:null});
    expect(providerCalls.filter(call=>call.init?.method==='POST')).toHaveLength(1);
  });
  it('stops waiting while preserving accepted job and recovers by polling/downloading without another submit', async () => {
    responseMode='wait'; const {request,target}=setup(); const abort=new AbortController();
    const work=executeVideoProcessing(target,request,{signal:abort.signal,onProgress:()=>{if(pollCount>0) abort.abort();}});
    await expect(work).rejects.toThrow();
    const result=useCanvasStore.getState().nodes[1]; const jobId=String(result.data.generationJobId);
    expect(result.data.generationSafeRecoveryAvailable).toBe(true);
    const count=providerCalls.length;
    await expect(executeVideoProcessing(target,request)).rejects.toThrow('未确认');
    expect(providerCalls).toHaveLength(count);
    responseMode='success';
    expect(await recoverPersistedGenerationResult({jobId})).toMatchObject({status:'succeeded',nodeIds:[result.id]});
    expect(providerCalls.filter(call=>call.init?.method==='POST')).toHaveLength(1);
  });
  it('keeps download failures recoverable and saves result on retry without a new provider task', async () => {
    downloadFails=true; const {request,target}=setup();
    await expect(executeVideoProcessing(target,request)).rejects.toThrow();
    const result=useCanvasStore.getState().nodes[1]; expect(result.data.generationJobState).toBe('recoverable_wait');
    downloadFails=false;
    const jobId = String(result.data.generationJobId);
    await recoverChannelJob(jobId);
    expect(await waitForChannelJob(jobId)).toMatchObject({status:'succeeded'});
    expect(providerCalls.filter(call=>call.init?.method==='POST')).toHaveLength(1);
  });
  it('blocks a new submit after an unknown response rather than issuing a new idempotency token', async () => {
    responseMode='unknown'; const {request,target}=setup();
    await expect(executeVideoProcessing(target,request)).rejects.toThrow();
    expect(useCanvasStore.getState().nodes[1].data.generationJobState).toBe('unknown');
    await expect(executeVideoProcessing(target,request)).rejects.toThrow('未确认');
    expect(providerCalls.filter(call=>call.init?.method==='POST')).toHaveLength(1);
  });
  it('rechecks unresolved tasks after concurrent metadata reads complete at different times', async () => {
    responseMode='unknown'; const {request,target}=setup();
    useCanvasStore.getState().updateNodeData('source',{naturalWidth:undefined});
    const first=Promise.withResolvers<{durationSeconds:number;width:number;height:number}>();
    const second=Promise.withResolvers<{durationSeconds:number;width:number;height:number}>();
    vi.mocked(readVideoProcessingMetadata).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const firstWork=executeVideoProcessing(target,request);
    const firstRejected=expect(firstWork).rejects.toThrow();
    const secondWork=executeVideoProcessing(target,request);
    const secondRejected=expect(secondWork).rejects.toThrow('未确认');
    first.resolve({durationSeconds:3,width:1280,height:720});
    await firstRejected;
    expect(useCanvasStore.getState().nodes[1].data.generationJobState).toBe('unknown');
    second.resolve({durationSeconds:3,width:1280,height:720});
    await secondRejected;
    expect(providerCalls.filter(call=>call.init?.method==='POST')).toHaveLength(1);
    expect(useCanvasStore.getState().nodes).toHaveLength(2);
  });
  it('reads missing original metadata before submission and rechecks the original after asynchronous reading', async () => {
    const {request,target}=setup();
    useCanvasStore.getState().updateNodeData('source',{naturalWidth:undefined,naturalHeight:undefined});
    await executeVideoProcessing(target,request);
    expect(readVideoProcessingMetadata).toHaveBeenCalledWith('asset-media://original',undefined);
    const next=setup();
    useCanvasStore.getState().updateNodeData('source',{naturalWidth:undefined});
    vi.mocked(readVideoProcessingMetadata).mockImplementation(async()=>{
      useCanvasStore.getState().updateNodeData('source',{localVideoUrl:'asset-media://replacement'});
      return {durationSeconds:3,width:1280,height:720};
    });
    const count=providerCalls.length;
    await expect(executeVideoProcessing(next.target,next.request)).rejects.toThrow('原件或画布已改变');
    expect(providerCalls).toHaveLength(count);
  });
  it('does not write an accepted source-project task into another project or resurrect a deleted result', async () => {
    const {request,target}=setup();
    beforeSubmit=()=>{useProjectStore.setState({currentProjectId:'other'});useCanvasStore.getState().setCanvasData([],[]);};
    await executeVideoProcessing(target,request);
    expect(useCanvasStore.getState().nodes).toEqual([]);
    useProjectStore.setState({currentProjectId:'project'});
    const next=setup();
    beforeSubmit=()=>{const state=useCanvasStore.getState();state.setCanvasData(state.nodes.filter(node=>node.id==='source'),[]);};
    await executeVideoProcessing(next.target,next.request);
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
  });
  it('does not submit or leave an unbound placeholder when project changes during native durable task creation', async () => {
    const {request,target}=setup(); native.enabled=true;
    const deferred=Promise.withResolvers<void>(); native.create.mockReturnValue(deferred.promise);
    const work=executeVideoProcessing(target,request); const rejected=expect(work).rejects.toThrow();
    await vi.waitFor(()=>expect(native.create).toHaveBeenCalledOnce());
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    useProjectStore.setState({currentProjectId:'other'}); useCanvasStore.getState().setCanvasData([],[]);
    deferred.resolve(); await rejected;
    expect(providerCalls).toHaveLength(0); expect(useCanvasStore.getState().nodes).toEqual([]);
  });
});
