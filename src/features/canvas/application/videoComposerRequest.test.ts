import { describe, expect, it } from 'vitest';
import { selectVideoComposerReferences, videoComposerToolPrompt } from './videoComposerRequest';
import { DEFAULT_VIDEO_INPUT_SCHEMA, type VideoInputSchema } from './videoInputSchema';
import type { AiVideoNodeData } from '../domain/canvasNodes';
import type { GraphReferenceItem } from './graphReferenceResolver';
import { videoTools } from '../siqi/video/video-tools';
const data = (patch: Partial<AiVideoNodeData> = {}): AiVideoNodeData => ({ prompt: '', ...patch });
const schema: VideoInputSchema = { ...DEFAULT_VIDEO_INPUT_SCHEMA, images: { ...DEFAULT_VIDEO_INPUT_SCHEMA.images, max: 2, roles: ['firstFrame', 'lastFrame'] } };
const refs: GraphReferenceItem[] = [
 { kind: 'image', sourceNodeId: 'a', imageUrl: 'a.png', token: '@图片1', label: '图片1', title: 'A' },
 { kind: 'image', sourceNodeId: 'b', imageUrl: 'b.png', token: '@图片2', label: '图片2', title: 'B' },
 { kind: 'video', sourceNodeId: 'v', videoUrl: 'v.mp4', token: '@视频1', label: '视频1', title: 'V' },
 { kind: 'text', sourceNodeId: 't', content: 'script', token: '@文本1', label: '文本1', title: 'T' },
];
describe('migrated video composer submission', () => {
 it('preserves all references and order in all mode, text only in text mode', () => {
  expect(selectVideoComposerReferences(data({videoReferenceMode:'all'}), refs, schema)).toEqual(refs);
  expect(selectVideoComposerReferences(data({videoReferenceMode:'text'}), refs, schema).map(x=>x.sourceNodeId)).toEqual(['t']);
 });
 it('uses the selected first and last frame order, and preserves text context', () => {
  expect(selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'b',videoEndFrameNodeId:'a'}),refs,schema).map(x=>x.sourceNodeId)).toEqual(['t','b','a']);
 });
 it('requires an explicitly displayed first frame instead of silently using the first image', () => {
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames'}),refs,schema)).toThrow('首帧');
 });
 it('rejects lost frame identity instead of silently choosing another image', () => {
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'missing'}),refs,schema)).toThrow('首帧');
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'a',videoEndFrameNodeId:'missing'}),refs,schema)).toThrow('尾帧');
 });
 it('rejects repeated first/end frames and unsupported last-frame input', () => {
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'a',videoEndFrameNodeId:'a'}),refs,schema)).toThrow('同一');
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'a',videoEndFrameNodeId:'b'}),refs,DEFAULT_VIDEO_INPUT_SCHEMA)).toThrow('仅支持首帧');
 });
 it('does not silently remove an explicitly mentioned media reference', () => {
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'text',prompt:'use @图片1'}),refs,schema)).toThrow('未被当前模式');
  expect(()=>selectVideoComposerReferences(data({videoReferenceMode:'frames',videoStartFrameNodeId:'a',prompt:'use @视频1'}),refs,schema)).toThrow('未被当前模式');
 });
 it('compiles original motion prompts and rejects unavailable catalogs', () => {
  const motion = videoTools.find(x=>x.type==='motion')!;
  expect(videoComposerToolPrompt(data({videoMotionIds:[motion.id]}))).toBe(motion.prompt);
  expect(()=>videoComposerToolPrompt(data({videoMotionIds:[-1]}))).toThrow('运镜');
  expect(()=>videoComposerToolPrompt(data({videoEffectId:-1}))).toThrow('特效');
 });
 it('rejects unresolved pasted tool mentions before they reach the model', () => {
  expect(() => videoComposerToolPrompt(data({ prompt: 'use @[tool:missing]' }))).toThrow('未解析');
 });
});
