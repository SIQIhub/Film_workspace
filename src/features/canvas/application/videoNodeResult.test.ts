import { describe, expect, it } from 'vitest';
import { generatedVideoVersions, resolveVideoNodeResult } from './videoNodeResult';
import { CANVAS_NODE_TYPES, type CanvasNode, type CanvasEdge } from '../domain/canvasNodes';
import type { GenerationHistoryRecord } from '@/features/library/history/history';
const video = (id: string, patch: Record<string, unknown> = {}): CanvasNode => ({id,type:CANVAS_NODE_TYPES.video,position:{x:0,y:0},data:{videoUrl:`${id}.mp4`,aspectRatio:'16:9',...patch}});
const generator = (patch: Record<string,unknown> = {}): CanvasNode => ({id:'g',type:CANVAS_NODE_TYPES.aiVideo,position:{x:0,y:0},data:{prompt:'',...patch}});
const edge = (target: string, owned = true): CanvasEdge => ({id:target,source:'g',target,...(owned ? {data:{provenance:'generationResult'}} : {})});
describe('video displayed result identity',()=>{
 it('ignores input videos and unrelated output edges',()=>{
  const nodes=[generator(),video('input'),video('other'),video('output')];
  const edges=[{id:'in',source:'input',target:'g'},edge('other',false),edge('output')];
  expect(resolveVideoNodeResult('g',nodes,edges)?.id).toBe('output');
  expect(generatedVideoVersions('g',nodes,edges).ready.map(x=>x.id)).toEqual(['output']);
 });
 it('keeps previous ready result while a newer result is pending or failed',()=>{
  expect(resolveVideoNodeResult('g',[generator(),video('a'),video('b',{isGenerating:true})],[edge('a'),edge('b')])?.id).toBe('a');
  expect(resolveVideoNodeResult('g',[generator(),video('a'),video('b',{generationJobState:'failed'})],[edge('a'),edge('b')])?.id).toBe('a');
 });
 it('persists historical selection, invalidates it on new submission or disconnect',()=>{
  const nodes=[generator({videoVersionSelection:{latestResultId:'b',resultId:'a'}}),video('a'),video('b')];
  expect(resolveVideoNodeResult('g',JSON.parse(JSON.stringify(nodes)),[edge('a'),edge('b')])?.id).toBe('a');
  expect(resolveVideoNodeResult('g',nodes,[edge('b')])?.id).toBe('b');
  expect(resolveVideoNodeResult('g',[...nodes,video('c')],[edge('a'),edge('b'),edge('c')])?.id).toBe('c');
 });
 it('accepts legacy attribution only in the same project with a live edge',()=>{
  const records: GenerationHistoryRecord[]=[{id:'r',surface:'canvas',nodeId:'g',projectId:'p',createdAt:1,modelRef:'m',prompt:'p',params:{},references:[],outputs:[],status:'succeeded',jobIds:['job']}];
  const nodes=[generator(),video('a',{generationLastJobId:'job'})];
  expect(resolveVideoNodeResult('g',nodes,[edge('a',false)],records,'p')?.id).toBe('a');
  expect(resolveVideoNodeResult('g',nodes,[edge('a',false)],records,'q')).toBeNull();
  expect(resolveVideoNodeResult('g',nodes,[],records,'p')).toBeNull();
 });
});
