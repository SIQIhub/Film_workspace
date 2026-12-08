import catalog from './video-tools.json';
import type { MaterialEntry } from '@/features/library/materials/materials';
import { SUB_TAB_TAGS } from '../canvas-tool-presentation';
import { activeMaterialTools, listMaterialTools, type MaterialToolQuery, type ToolSummary as MaterialTool } from '../siqi-tools';

export type { ToolScope } from '../siqi-tools';
export type ToolSummary = MaterialTool & { type: string; desc: string; mediaUrl: string };
export const videoTools: ToolSummary[] = catalog;

function resolveVideoTag(item: MaterialEntry): string {
  if (item.kind === 'cameraMotion') {
    const matched = SUB_TAB_TAGS.motion.find(tag => item.tags.includes(tag.id) || item.tags.includes(tag.label))?.id;
    return matched ?? item.subCategory ?? '';
  }
  return item.subCategory ?? item.tags[0] ?? '';
}

function toVideoToolSummary(item: MaterialEntry): ToolSummary {
  return {
    id: item.numericId ?? item.id,
    type: item.kind === 'effect' ? 'effect' : 'motion',
    label: item.name,
    labelEn: item.legacyKey ?? item.id,
    tag: resolveVideoTag(item),
    cover: item.previewAsset ?? '',
    mediaUrl: item.previewVideoAsset ?? '',
    desc: item.description ?? '',
    prompt: item.prompt,
  };
}

export function findVideoTool(id: number | string | undefined, type?: 'effect' | 'motion'): ToolSummary | undefined {
  if (id === undefined || id === '') return undefined;
  const match = activeMaterialTools('video').find(item => {
    const itemType = item.kind === 'effect' ? 'effect' : 'motion';
    if (type && itemType !== type) return false;
    return (
      item.numericId === id ||
      (item.numericId !== undefined && String(item.numericId) === String(id)) ||
      item.id === id ||
      item.legacyKey === String(id)
    );
  });
  return match ? toVideoToolSummary(match) : undefined;
}

export function listTools(input: MaterialToolQuery & { type: 'effect' | 'motion' }, { signal }: { signal: AbortSignal }) {
  return listMaterialTools(input, signal, toVideoToolSummary);
}
