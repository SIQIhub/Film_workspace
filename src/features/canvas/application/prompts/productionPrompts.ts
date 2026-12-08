import { useEffect, useMemo } from 'react';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { matchesMaterialScope, type MaterialEntry } from '@/features/library/materials/materials';
import { isTextAnnotationNode, type CanvasNode } from '../../domain/canvasNodes';
import { resolveNodeDisplayName } from '../../domain/nodeDisplay';

export type TextNodePresetId = 'content-parse' | 'style-extract' | 'spoken-script' | 'drama-script';

const TEXT_NODE_MODES: Record<TextNodePresetId, { materialKey: string; placeholder: string; annotationKind?: 'script' | 'style' }> = {
  'content-parse': { materialKey: 'content-analysis', placeholder: '输入解析重点（如提炼核心剧情、人物关系、镜头卖点与可复用结构）' },
  'style-extract': { materialKey: 'style-extraction', placeholder: '输入参考内容或希望提取的画面/美术风格方向', annotationKind: 'style' },
  'spoken-script': { materialKey: 'spoken-script', placeholder: '输入主题、受众或产品要点，生成自然适合朗读的口播稿' },
  'drama-script': { materialKey: 'screenplay-generation', placeholder: '输入故事梗概、题材或人物设定，生成单集短剧/漫剧完整剧本框架', annotationKind: 'script' },
};

export function resolveTextNodePresets(entries: readonly MaterialEntry[]) {
  return (Object.keys(TEXT_NODE_MODES) as TextNodePresetId[]).flatMap(id => {
    const mode = TEXT_NODE_MODES[id];
    const material = entries.find(entry => entry.id === `builtin:preset:text-${mode.materialKey}` && entry.enabled && matchesMaterialScope(entry, 'text'));
    return material ? [{ ...mode, id, label: material.name, subtitle: material.description, prompt: material.prompt }] : [];
  });
}

export function useTextNodePresets() {
  const entries = useMaterialLibraryStore(state => state.entries);
  useEffect(() => { void useMaterialLibraryStore.getState().initialize().catch(console.error); }, []);
  return useMemo(() => resolveTextNodePresets(entries), [entries]);
}

export function isStyleAnnotationNode(node: CanvasNode | undefined): boolean {
  if (!node || !isTextAnnotationNode(node)) return false;
  const title = resolveNodeDisplayName(node.type, node.data);
  return (
    node.data.annotationKind === 'style'
    || node.data.textPresetKind === 'style'
    || node.data.textPresetKind === 'style-extract'
    || node.data.visualStyleNode === true
    || /^画风\s*[·:：-]/.test(title)
  );
}

export function extractStyleNodeInfo(node: CanvasNode): { styleLabel: string; stylePrompt: string } {
  const material = useMaterialLibraryStore.getState().entries.find(
    entry => entry.enabled && entry.id === node.data.visualStyleMaterialId,
  );
  const title = resolveNodeDisplayName(node.type, node.data);
  const content = typeof node.data.content === 'string' ? node.data.content.trim() : '';
  if (material) {
    const baseline = node.data.visualStyleBoundPrompt;
    const projectOverride = typeof baseline === 'string' ? content !== baseline : content && content !== material.prompt;
    return { styleLabel: material.name, stylePrompt: projectOverride ? content : material.prompt };
  }
  const explicitLabel = typeof node.data.visualStyleLabel === 'string' ? node.data.visualStyleLabel.trim() : '';
  const styleLabel = explicitLabel
    || title.replace(/^(?:画风|视觉风格)\s*[·:：-]\s*/, '').trim()
    || content.slice(0, 20);
  return {
    styleLabel,
    stylePrompt: content || (styleLabel ? `画面风格设定：${styleLabel}。保持全片统一色调、光影质感、构图语言与材质风格。` : ''),
  };
}

/** Clean legacy raw template tokens like `{{role:xxx}}` or `{{visual_style:...}}` from script table text cells. */
export function stripLegacyRoleMarkup(text: string): string {
  return text
    .replace(/\{\{?role:([^}]+)\}\}?/gi, '$1')
    .replace(/\{\{?visual_style:([^}]+)\}\}?/gi, '$1');
}

/** Adaptive grid column count for StoryboardGroup (宫格排序). */
export function resolveStoryboardGridColumns(shotCount: number): number {
  if (shotCount <= 1) return 1;
  if (shotCount <= 4) return 2;
  if (shotCount <= 9) return 3;
  if (shotCount <= 16) return 4;
  return 5;
}
