import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../domain/canvasNodes';
import { DEFAULT_VIDEO_INPUT_SCHEMA } from './videoInputSchema';
import type { VideoCatalogEntry } from './videoModelCatalog';
import { processMediaEdit } from './media';
import { extractVideoFrames, extractVideoAudioRange, createVideoRemakeDraft, createVideoReferenceDraft, openVideoGenerationSettings, requireVideoTarget, type VideoActionTarget } from './videoToolbarOperations';
vi.mock('./media', async original => ({...await original<typeof import('./media')>(), processMediaEdit: vi.fn()}));
vi.mock('@/features/assets/application/assetMediaStorage', async original => ({...await original<typeof import('@/features/assets/application/assetMediaStorage')>(), persistAssetBlob:vi.fn(async()=>`asset-media:${'a'.repeat(64)}`)}));
const video={id:'v',type:CANVAS_NODE_TYPES.video,position:{x:0,y:0},data:{videoUrl:'original.mp4',aspectRatio:'16:9',durationSeconds:3}} satisfies CanvasNode;
const target:VideoActionTarget={anchorId:'v',sourceId:'v',original:'original.mp4',projectId:null};
const model:VideoCatalogEntry={id:'video-model',providerId:'test',providerLabel:'Test',modelId:'m',modelLabel:'M',usable:true,supportedDurations:['3'],supportedResolutions:['720p'],supportedAspectRatios:['16:9'],inputSchema:{...DEFAULT_VIDEO_INPUT_SCHEMA,video:{enabled:true,min:0,max:1,field:'videos'}}};
beforeEach(()=>{useCanvasStore.getState().setCanvasData([video],[]);useProjectStore.setState({currentProjectId:null,currentProject:null});vi.spyOn(useProjectStore.getState(),'saveCurrentProject').mockImplementation(()=>undefined);vi.mocked(processMediaEdit).mockReset();});
afterEach(()=>vi.restoreAllMocks());
describe('migrated video local tools',()=>{
 it('extracts sorted unique times as one durable undo transaction and keeps original',async()=>{
  vi.mocked(processMediaEdit).mockResolvedValue({processing:'image-transform',outputs:[{kind:'image',blob:new Blob(['png'],{type:'image/png'}),width:320,height:180}]});
  const before=useCanvasStore.getState().history.past.length;
  const output=await extractVideoFrames(target,[2000,1000,1000]);
  expect(output.nodeIds).toHaveLength(2);
  expect(vi.mocked(processMediaEdit).mock.calls.map(x=>x[1])).toEqual([{kind:'video.captureFrame',timeSeconds:1},{kind:'video.captureFrame',timeSeconds:2}]);
  expect(useCanvasStore.getState().nodes[0].data.videoUrl).toBe('original.mp4');
  expect(useCanvasStore.getState().history.past).toHaveLength(before+1);
  useCanvasStore.getState().undo();expect(useCanvasStore.getState().nodes.map(x=>x.id)).toEqual(['v']);
 });
 it('extracts only an audio result and records its selected source range',async()=>{
  vi.mocked(processMediaEdit).mockResolvedValueOnce({processing:'stream-copy',outputs:[{kind:'video',blob:new Blob(['clip'],{type:'video/webm'}),width:320,height:180,durationSeconds:1}]})
   .mockResolvedValueOnce({processing:'stream-copy',outputs:[{kind:'video',blob:new Blob(['silent']),width:320,height:180},{kind:'audio',blob:new Blob(['sound'],{type:'audio/webm'}),durationSeconds:1}]});
  const result=await extractVideoAudioRange(target,1,2);
  expect(result.nodeIds).toHaveLength(1);const audio=useCanvasStore.getState().nodes.find(x=>x.id===result.nodeIds[0])!;
  expect(audio.type).toBe(CANVAS_NODE_TYPES.audio);expect(audio.data.sourceMediaRange).toEqual({startSeconds:1,endSeconds:2});
 });
 it('does not write frames after the selected original changes mid-process',async()=>{
  vi.mocked(processMediaEdit).mockImplementation(async()=>{useCanvasStore.getState().updateNodeData('v',{videoUrl:'changed.mp4'});return {processing:'image-transform',outputs:[{kind:'image',blob:new Blob(['x']),width:1,height:1}]};});
  await expect(extractVideoFrames(target,[0])).rejects.toThrow('改变');expect(useCanvasStore.getState().nodes).toHaveLength(1);
  expect(()=>requireVideoTarget(target)).toThrow('改变');
 });
 it('creates a remake image slot and video draft without submitting generation',()=>{
  const id=createVideoRemakeDraft(target,[model]);const state=useCanvasStore.getState();const draft=state.nodes.find(x=>x.id===id)!;
  expect(draft.data.videoReferenceMode).toBe('all');expect(draft.data.videoRemake).toBe(true);expect(draft.data.prompt).toContain('【素材分工】');
  expect(state.edges.filter(x=>x.target===id)).toHaveLength(2);expect(state.nodes.some(x=>x.type===CANVAS_NODE_TYPES.imageEdit)).toBe(true);
  expect(draft.data.isGenerating).not.toBe(true);state.undo();expect(useCanvasStore.getState().nodes).toHaveLength(1);
 });
 it('rejects unsupported remake models without partial nodes and accepts completed uploads',()=>{
  expect(()=>createVideoRemakeDraft(target,[])).toThrow('同时引用');expect(useCanvasStore.getState().nodes).toHaveLength(1);
  useCanvasStore.getState().updateNodeData('v',{sourceType:'upload'});expect(()=>createVideoRemakeDraft(target,[model])).not.toThrow();
 });
 it('carries image roles and only the source video linked storyboard notes into a remake',()=>{
  const image:CanvasNode={id:'actor',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:0},data:{imageUrl:'actor.png',aspectRatio:'1:1',assetCategory:'character'}};
  const table:CanvasNode={id:'table',type:CANVAS_NODE_TYPES.batchTable,position:{x:0,y:0},data:{batchTable:{operation:'creative',concurrency:1,contentKind:'storyboard',storyboardSourceNodeIds:['v'],rows:[{id:'r',enabled:true,inputNodeIds:[],prompt:''}],storyboardRows:[{id:'r',sourceStartMs:0,sourceEndMs:2000,shotSize:'近景',camera:'低机位',motion:'向前推进',performanceBlocking:'抬手',continuityOut:'手停在半空'}]}}};
  useCanvasStore.getState().setCanvasData([video,image,table],[{id:'image',source:'actor',target:'v'},{id:'notes',source:'v',target:'table'}]);
  const id=createVideoRemakeDraft(target,[model]);const draft=useCanvasStore.getState().nodes.find(node=>node.id===id)!;
  expect(draft.data.prompt).toContain('替换承担主要动作的角色');
  expect(draft.data.prompt).toContain('0–2 秒｜近景，低机位，向前推进，抬手，手停在半空');
 });
 it('preserves supported generation duration and dimensions for a reference draft',()=>{
  const entry={...model,supportedDurations:['3','8'],supportedResolutions:['720p','1080p'],supportedAspectRatios:['16:9','9:16']};
  const id=createVideoReferenceDraft('v',entry,'片段','reference_to_video',{entryId:entry.id,duration:'8',resolution:'1080p',aspectRatio:'9:16'});
  expect(useCanvasStore.getState().nodes.find(node=>node.id===id)?.data.modelConfig).toMatchObject({duration:'8',resolution:'1080p',aspectRatio:'9:16'});
 });
 it('finds the owning generator images when the toolbar belongs to a result node',()=>{
  const generator:CanvasNode={id:'g',type:CANVAS_NODE_TYPES.aiVideo,position:{x:0,y:0},data:{prompt:'source',modelConfig:{entryId:model.id,duration:'3',resolution:'720p',aspectRatio:'16:9'}}};
  const image:CanvasNode={id:'scene',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:0},data:{imageUrl:'scene.png',aspectRatio:'1:1',assetCategory:'environment'}};
  useCanvasStore.getState().setCanvasData([video,generator,image],[{id:'input',source:'scene',target:'g'},{id:'result',source:'g',target:'v',data:{provenance:'generationResult'}}]);
  const id=createVideoRemakeDraft(target,[model]);const state=useCanvasStore.getState();
  expect(state.nodes.find(node=>node.id===id)?.data.prompt).toContain('只替换布景和空间材质');
  expect(state.nodes.some(node=>node.data.displayName==='复刻参考图')).toBe(false);
 });
 it('does not mistake the union of incompatible modes for a remake mode',()=>{
  const mode=(id:string,kind:'image'|'video')=>({mode:{id,label:id,operation:'video.generate' as const},operation:'video.generate' as const,params:[],slots:[{key:kind,label:kind,kind,max:1}]});
  const unsuitable={...model,id:'split',modes:[mode('image','image'),mode('video','video')]};
  const id=createVideoRemakeDraft(target,[unsuitable,model]);
  expect((useCanvasStore.getState().nodes.find(node=>node.id===id)?.data.modelConfig as {entryId:string}).entryId).toBe(model.id);
 });
});
describe('video generation settings', () => {
 it('opens the unique owning generator without changing its inputs or draft', () => {
  const generator:CanvasNode={id:'g',type:CANVAS_NODE_TYPES.aiVideo,position:{x:0,y:0},data:{prompt:'当前草稿',modelConfig:{entryId:model.id,duration:'3',resolution:'720p'}}};
  useCanvasStore.getState().setCanvasData([video,generator],[{id:'result',source:'g',target:'v',data:{provenance:'generationResult'}}]);
  const originalData=structuredClone(useCanvasStore.getState().nodes.find(node=>node.id==='g')!.data);
  const before=useCanvasStore.getState().history.past.length;
  expect(openVideoGenerationSettings(target)).toBe('g');
  const state=useCanvasStore.getState();
  expect(state.selectedNodeId).toBe('g');
  expect(state.nodes.find(node=>node.id==='g')?.selected).toBe(true);
  expect(state.nodes.find(node=>node.id==='g')?.data).toEqual(originalData);
  expect(state.nodes).toHaveLength(2);expect(state.edges).toHaveLength(1);
  expect(state.history.past).toHaveLength(before);
 });
 it('creates one reusable editable upload draft with existing references, not a self-reference or remake', () => {
  const config={entryId:model.id,duration:'3',resolution:'720p',aspectRatio:'16:9',extraParams:{generate_audio:true}};
  const original={...video,data:{...video.data,sourceType:'upload',sourcePrompt:'继续向前走',modelConfig:config,videoReferenceMode:'frames',videoStartFrameNodeId:'image'}};
  const image:CanvasNode={id:'image',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:0},data:{imageUrl:'reference.png',aspectRatio:'16:9'}};
  useCanvasStore.getState().setCanvasData([original,image],[{id:'ref',source:'image',target:'v',data:{referenceRole:'first_frame'}}]);
  const originalData=structuredClone(useCanvasStore.getState().nodes.find(node=>node.id==='v')!.data);
  const before=useCanvasStore.getState().history.past.length;
  const id=openVideoGenerationSettings(target);
  const state=useCanvasStore.getState();const draft=state.nodes.find(node=>node.id===id)!;
  expect(draft.type).toBe(CANVAS_NODE_TYPES.aiVideo);
  expect(draft.data).toMatchObject({prompt:'继续向前走',modelConfig:config,videoReferenceMode:'frames',videoStartFrameNodeId:'image'});
  expect(draft.data.isGenerating).not.toBe(true);expect(draft.data.videoRemake).toBeUndefined();
  expect(state.edges.filter(edge=>edge.target===id).map(edge=>edge.source)).toEqual(['image']);
  expect(state.nodes.find(node=>node.id==='v')?.data).toEqual(originalData);
  expect(state.history.past).toHaveLength(before+1);
  expect(useProjectStore.getState().saveCurrentProject).toHaveBeenCalledTimes(1);
  useCanvasStore.getState().updateNodeData(id,{prompt:'继续编辑'});
  expect(openVideoGenerationSettings(target)).toBe(id);
  expect(useCanvasStore.getState().nodes).toHaveLength(3);
  expect(useCanvasStore.getState().nodes.find(node=>node.id===id)?.data.prompt).toBe('继续编辑');
 });
 it('allows a plain upload with no model configured and undo restores the original graph', () => {
  const id=openVideoGenerationSettings(target);
  const state=useCanvasStore.getState();
  expect(state.nodes.find(node=>node.id===id)?.data.prompt).toBe('');
  expect(state.nodes.find(node=>node.id===id)?.data.modelConfig).toBeUndefined();
  expect(state.edges).toHaveLength(0);
  state.undo();expect(useCanvasStore.getState().nodes.map(node=>node.id)).toEqual(['v']);
 });
 it('guards locked, uploading, generating and stale source nodes before changing the graph', () => {
  for(const patch of [{imagePositionLocked:true},{fileUpload:'uploading'},{isGenerating:true}]) {
   useCanvasStore.getState().setCanvasData([video],[]);
   useCanvasStore.getState().updateNodeData('v',patch);
   expect(()=>openVideoGenerationSettings(target)).toThrow();expect(useCanvasStore.getState().nodes).toHaveLength(1);
  }
  useCanvasStore.getState().setCanvasData([video],[]);
  expect(()=>openVideoGenerationSettings({...target,original:'changed.mp4'})).toThrow('改变');
 });
});
