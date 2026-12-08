import { lazy, Suspense } from 'react';
import { create } from 'zustand';
import { Brush, Box, Focus, Layers, ScanText, Smile, SlidersHorizontal } from 'lucide-react';
import type { ImageEditNodeData } from '../domain/canvasNodes';
import type { NodeAction } from './nodeActions';
import { createImageToolDraft } from '../application/imageCreativePresets';
import { resolveImageNodeResult } from '../application/imageNodeResult';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

const Editor = lazy(() => import('./ImageCreativeEditor'));
const tools = [
  ['region', '区域标注', Focus], ['text', '文字编辑', ScanText], ['annotation', '标注编辑', Brush],
  ['emotion', '表情调整', Smile], ['texture', '人物质感', SlidersHorizontal],
  ['layers', 'AI 图层拆分', Layers], ['previs', '生成预演台', Box],
] as const;
const extraTitles = { crop: '裁剪图片', annotate: '图片标注', split: '宫格切分', resize: '调整图片尺寸', edit: '图片编辑', removeBackground: '去除背景' } as const;
type CreativeTool = typeof tools[number][0] | keyof typeof extraTitles;
export type CreativeEditTarget = { modelConfig?: ImageEditNodeData['modelConfig']; tool: CreativeTool; title: string; original: string; sourceId: string; anchorId: string; projectId: string | null };
const useDialog = create<{ target: CreativeEditTarget | null }>(() => ({ target: null }));

export function assertCreativeTarget(target: CreativeEditTarget) {
  const graph = useCanvasStore.getState();
  const source = resolveImageNodeResult(target.anchorId, graph.nodes, graph.edges);
  if (useProjectStore.getState().currentProjectId !== target.projectId || source?.id !== target.sourceId || source?.data.imageUrl !== target.original) {
    throw new Error('原图或画布已改变，请关闭后重新选择。');
  }
}

export function openSiqiImageTool(tool: CreativeTool, anchorId: string, sourceId: string, original: string, modelConfig?: ImageEditNodeData['modelConfig']) {
  const title = tools.find(item => item[0] === tool)?.[1] ?? extraTitles[tool as keyof typeof extraTitles];
  const target = { tool, title, original, sourceId, anchorId, modelConfig, projectId: useProjectStore.getState().currentProjectId };
  assertCreativeTarget(target);
  if (tool === 'texture') createImageToolDraft(sourceId, { displayName: title, prompt: '', portraitTexture: {} });
  else useDialog.setState({ target });
}

export function imageCreativeActions(anchorId: string, sourceId: string, original: string): NodeAction[] {
  return tools.map(([tool, label, Icon]) => ({
    id: `image-creative-${tool}`, label, icon: <Icon />, disclosure: true,
    effect: { kind: 'run', run: () => openSiqiImageTool(tool, anchorId, sourceId, original) },
  }));
}

export function ImageCreativeToolsHost() {
  const target = useDialog(s => s.target);
  return target && <Suspense fallback={null}><Editor key={`${target.projectId}::${target.sourceId}::${target.tool}`} target={target}
    onClose={() => useDialog.setState({ target: null })} /></Suspense>;
}
