import type { RefSlot } from '../domain/profile';
import type { ResolvedMode } from './modelModes';

export type VideoReferenceCounts = Record<'image' | 'video' | 'audio', number>;
export type VideoReferenceMode = 'text' | 'all' | 'frames';
const kinds = ['image', 'video', 'audio'] as const;

/** Frame roles come from declared slot keys, never from a generic image slot's capacity. */
export function videoSlotRole(slot: RefSlot): 'reference' | 'firstFrame' | 'lastFrame' {
  const key = slot.key.replace(/[_-]/g, '').toLowerCase();
  return slot.kind !== 'image' ? 'reference'
    : ['firstframe', 'startframe', 'firstframeimage'].includes(key) ? 'firstFrame'
      : ['lastframe', 'endframe', 'lastframeimage'].includes(key) ? 'lastFrame' : 'reference';
}

export function videoReferenceCounts(modes: readonly ResolvedMode[], refs: Record<'image' | 'video' | 'audio', readonly string[]>, slots?: Record<string, string[]>): VideoReferenceCounts {
  return Object.fromEntries(kinds.map(kind => {
    const keys = new Set(modes.flatMap(mode => mode.slots.filter(slot => slot.kind === kind).map(slot => slot.key)));
    return [kind, slots === undefined ? refs[kind].length
      : Object.entries(slots).reduce((total, [key, sources]) => total + (keys.has(key) ? sources.length : 0), 0)];
  })) as VideoReferenceCounts;
}

export function resolveVideoMode(modes: readonly ResolvedMode[], counts: VideoReferenceCounts, requestedModeId?: string, referenceMode?: VideoReferenceMode): ResolvedMode {
  if (requestedModeId !== undefined) {
    const mode = modes.find(item => item.mode.id === requestedModeId);
    if (!mode) throw new Error(`未声明模式：${requestedModeId}`);
    if (mode.operation !== 'video.generate') throw new Error('所选模式不生成视频，请选择视频模式');
    return mode;
  }
  if (kinds.some(kind => !Number.isSafeInteger(counts[kind]) || counts[kind] < 0)) throw new Error('视频参考素材数量无效');
  let candidates = modes.filter(mode => mode.operation === 'video.generate' && kinds.every(kind => {
    const slots = mode.slots.filter(slot => slot.kind === kind);
    return counts[kind] >= slots.reduce((sum, slot) => sum + (slot.min ?? 0), 0)
      && counts[kind] <= slots.reduce((sum, slot) => sum + slot.max, 0);
  }));
  if (referenceMode === 'frames') {
    candidates = candidates.filter(mode => mode.slots.some(slot => videoSlotRole(slot) === 'firstFrame')
      && (counts.image < 2 || mode.slots.some(slot => videoSlotRole(slot) === 'lastFrame')));
    const firstOnly = counts.image === 1 ? candidates.filter(mode => !mode.slots.some(slot => videoSlotRole(slot) === 'lastFrame')) : [];
    if (firstOnly.length) candidates = firstOnly;
  }
  else {
    const preferred = counts.image + counts.video + counts.audio === 0
      ? candidates.filter(mode => mode.slots.every(slot => slot.max === 0))
      : candidates.filter(mode => mode.slots.every(slot => videoSlotRole(slot) === 'reference'));
    if (preferred.length) candidates = preferred;
  }
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) throw new Error('多个模式支持当前视频参考，请手动选择生成模式');
  throw new Error('当前模型没有支持这些参考素材的模式，请选择模式并检查引用');
}

export function assignVideoReferenceSlots(mode: ResolvedMode, refs: Record<'image' | 'video' | 'audio', readonly string[]>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const kind of kinds) {
    const sources = refs[kind];
    if (!sources.length) continue;
    const slots = mode.slots.filter(slot => slot.kind === kind && slot.max > 0);
    if (!slots.length) throw new Error(`当前模式不接受 ${kind} 参考素材`);
    if (slots.length === 1) { result[slots[0].key] = [...sources]; continue; }
    const first = slots.find(slot => videoSlotRole(slot) === 'firstFrame');
    const last = slots.find(slot => videoSlotRole(slot) === 'lastFrame');
    if (kind === 'image' && slots.length === 2 && first?.max === 1 && last?.max === 1 && sources.length <= 2) {
      result[first.key] = [sources[0]];
      if (sources[1]) result[last.key] = [sources[1]];
      continue;
    }
    throw new Error('当前模式有多个同类素材槽位，请手动分配参考素材');
  }
  return result;
}
