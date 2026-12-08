import { graphReferenceKey, type GraphReferenceItem } from './graphReferenceResolver';
import type { AiVideoNodeData } from '../domain/canvasNodes';
import type { VideoInputSchema } from './videoInputSchema';
import { findVideoTool } from '../siqi/video/video-tools';

/** The same source reference modes used by the migrated shelf; no graph edges are removed. */
export function selectVideoComposerReferences(data: AiVideoNodeData, references: GraphReferenceItem[], schema: VideoInputSchema): GraphReferenceItem[] {
  const mode = data.videoReferenceMode;
  if (!mode || mode === 'all') return references;
  let media: GraphReferenceItem[] = [];
  if (mode === 'frames') {
    if (!schema.images.enabled) throw new Error('当前模型不支持首帧引用');
    const images = references.filter(ref => ref.kind === 'image' && ref.imageUrl);
    const resolve = (id: string | undefined) => id ? images.find(ref => graphReferenceKey(ref) === id || ref.sourceNodeId === id) : undefined;
    const first = resolve(data.videoStartFrameNodeId);
    const last = resolve(data.videoEndFrameNodeId);
    if (!first) throw new Error('请选择可用的首帧图片');
    if (data.videoEndFrameNodeId && !last) throw new Error('所选尾帧已不可用');
    if (last && (schema.images.max < 2 || !schema.images.roles.includes('lastFrame'))) throw new Error('当前模型仅支持首帧，请清除尾帧');
    if (last && graphReferenceKey(first) === graphReferenceKey(last)) throw new Error('首帧与尾帧不能使用同一引用');
    media = last ? [first, last] : [first];
  }
  const selected = new Set(media.map(graphReferenceKey));
  for (const ref of references) {
    if (ref.kind !== 'text' && !selected.has(graphReferenceKey(ref)) && data.prompt.includes(ref.token)) {
      throw new Error(`提示词引用了未被当前模式采用的素材：${ref.title || ref.label}`);
    }
  }
  return [...references.filter(ref => ref.kind === 'text'), ...media];
}

export function videoComposerToolPrompt(data: AiVideoNodeData): string {
  if (/@\[tool:/i.test(data.prompt)) throw new Error('提示词包含未解析的工具引用，请通过特效或运镜面板重新选择');
  const tools = [data.videoEffectId === undefined ? undefined : findVideoTool(data.videoEffectId, 'effect'),
    ...(data.videoMotionIds ?? []).map(id => findVideoTool(id, 'motion'))];
  if (data.videoEffectId !== undefined && !tools[0]) throw new Error('所选视频特效已不可用');
  if (tools.slice(1).some(tool => !tool)) throw new Error('所选运镜已不可用');
  return tools.filter(Boolean).map(tool => {
    if (!tool!.prompt.trim()) throw new Error(`工具 ${tool!.label} 缺少提示词正文`);
    if (/@\[tool:/i.test(tool!.prompt)) throw new Error(`工具 ${tool!.label} 包含嵌套工具引用`);
    return tool!.prompt;
  }).join('\n\n');
}
