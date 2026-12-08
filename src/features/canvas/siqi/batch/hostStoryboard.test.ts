import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore, normalizeCanvasGraph } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../../domain/canvasNodes';
import { createBatchStoryboard, mapBatchStoryboardRows, mapBatchStoryboardFrame, batchStoryboardPages } from './hostStoryboard';
import { createStoryboardRow } from './storyboard-model';
import { storyboardKeyframeTime, bindStoryboardKeyframes } from './canvas-batch-storyboard';
import type { CanvasBatchTableData } from './types';
const table = ():CanvasBatchTableData=>({operation:'creative',concurrency:2,contentKind:'storyboard',textColumns:[{id:'plot',label:'画面描述'},{id:'seconds',label:'时长'}],rows:[
 {id:'r-b',enabled:true,inputNodeIds:['image'],prompt:'',cells:{plot:'第二场',seconds:'3.5 秒','storyboard-motion':'缓慢前推','storyboard-dialogue':'你好'}},
 {id:'r-a',enabled:true,inputNodeIds:[],prompt:'',cells:{plot:'第一场'}},
 {id:'off',enabled:false,inputNodeIds:[],prompt:'',cells:{plot:'不导出'}},
],storyboardRows:[{id:'r-b',sourceStartMs:1000,sourceEndMs:3000,keyframeTimeMs:2200,characters:[{characterId:'actor'}],mustHave:['帽子']} ]});
describe('source batch to existing storyboard mapping',()=>{
 it('uses current enabled row order and stable IDs; preserves full source fields and time',()=>{
  const rows=mapBatchStoryboardRows(table());expect(rows.map(x=>x.id)).toEqual(['r-b','r-a']);
  expect(rows[0]).toMatchObject({durationSeconds:3.5,plotDescription:'第二场',motion:'缓慢前推',dialogue:'你好',sourceStartMs:1000,sourceEndMs:3000,keyframeTimeMs:2200,mustHave:['帽子'],characters:[{characterId:'actor'}]});
  const frame=mapBatchStoryboardFrame(rows[0]);expect(frame.id).toBe('r-b');expect(frame.description).toContain('台词：你好');expect(frame.description).toContain('运镜：缓慢前推');expect(frame.storyboard).toEqual(rows[0]);
 });
 it('honors explicitly cleared cells over source snapshots and rejects duplicate IDs',()=>{
  const source=table();source.rows[0].cells!['storyboard-motion']='';source.storyboardRows=[{id:'r-b',motion:'不该恢复'}];
  expect(mapBatchStoryboardRows(source)[0].motion).toBe('');source.rows.push({...source.rows[0]});expect(()=>mapBatchStoryboardRows(source)).toThrow('重复');
 });
 it('binds extracted keyframes by original time instead of array position',()=>{
  const rows=mapBatchStoryboardRows(table());expect(storyboardKeyframeTime(rows[0])).toBe(2200);
  const frames:CanvasNode[]=[{id:'wrong',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:0},data:{imageUrl:'a',aspectRatio:'1:1',videoFrameSourceNodeId:'other',videoFrameTimeMs:2200}},
  {id:'correct',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:0},data:{imageUrl:'b',aspectRatio:'1:1',videoFrameSourceNodeId:'source',videoFrameTimeMs:2200}}];
  expect(bindStoryboardKeyframes(rows,frames,'source')[0].imageNodeId).toBe('correct');
 });
 it.each([1,7,11,73,82,180])('retains every one of %i shots without padding or exceeding host grid bounds', count=>{
  const rows=Array.from({length:count},(_,i)=>createStoryboardRow(i+1,{id:`r${i}`}));const pages=batchStoryboardPages(rows);
  expect(pages.flatMap(x=>x.rows.map(row=>row.id))).toEqual(rows.map(x=>x.id));
  for(const page of pages){expect(page.gridRows*page.gridCols).toBe(page.rows.length);expect(page.gridRows).toBeLessThanOrEqual(9);expect(page.gridCols).toBeLessThanOrEqual(9);}
 });
});
describe('host storyboard graph commit',()=>{
 beforeEach(()=>{useProjectStore.setState({currentProjectId:null,currentProject:null});vi.spyOn(useProjectStore.getState(),'saveCurrentProject').mockImplementation(()=>undefined);});
 it('creates only existing storyboard nodes, preserves original table and references through reload and undo',()=>{
  const source:CanvasNode={id:'table',type:CANVAS_NODE_TYPES.batchTable,position:{x:0,y:0},data:{batchTable:table()}};
  const image:CanvasNode={id:'image',type:CANVAS_NODE_TYPES.upload,position:{x:0,y:400},data:{imageUrl:'image.png',aspectRatio:'1:1'}};
  useCanvasStore.getState().setCanvasData([source,image],[{id:'in',source:'image',target:'table'}]);
  const before=structuredClone(useCanvasStore.getState().nodes.find(n=>n.id==='table')!.data);
  const ids=createBatchStoryboard('table');const state=useCanvasStore.getState();expect(ids).toHaveLength(1);
  expect(state.nodes.find(n=>n.id==='table')!.data).toEqual(before);
  const result=state.nodes.find(n=>n.id===ids[0])!;expect(result.type).toBe(CANVAS_NODE_TYPES.storyboardGen);expect(result.data.sourceBatchRowIds).toEqual(['r-b','r-a']);
  expect(state.edges.some(e=>e.source==='image'&&e.target===ids[0])).toBe(true);
  const saved=normalizeCanvasGraph(JSON.parse(JSON.stringify(state.nodes)),JSON.parse(JSON.stringify(state.edges)));
  expect(saved.nodes.find(n=>n.id===ids[0])!.data.frames).toEqual(result.data.frames);
  state.undo();expect(useCanvasStore.getState().nodes.map(n=>n.id)).toEqual(['table','image']);
  useCanvasStore.getState().redo();expect(useCanvasStore.getState().nodes.some(n=>n.id===ids[0])).toBe(true);
 });
 it('rejects non-storyboard input without modifying the graph',()=>{
  const t=table();t.contentKind='content';useCanvasStore.getState().setCanvasData([{id:'table',type:CANVAS_NODE_TYPES.batchTable,position:{x:0,y:0},data:{batchTable:t}}],[]);
  expect(()=>createBatchStoryboard('table')).toThrow('结构化分镜');expect(useCanvasStore.getState().nodes).toHaveLength(1);
 });
});
