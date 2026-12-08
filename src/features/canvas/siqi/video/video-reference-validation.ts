import { resolveVideoCatalogInputSchema, type VideoCatalogEntry } from '../../application/videoModelCatalog';
import presets from './video-model-presets.json';

/** SIQI referenceMediaLimitError + videoReferenceSegmentError, using host model identity. */
export function videoReferenceDurationError(entry: VideoCatalogEntry, durationsMs: readonly (number | undefined)[], modeId?: string): string {
  const schema = resolveVideoCatalogInputSchema(entry, modeId);
  if (!schema.video.enabled || schema.video.max < 1) return '当前所选模式不支持参考视频';
  if (durationsMs.length > schema.video.max) return `参考视频最多支持 ${schema.video.max} 段`;
  if (durationsMs.some(duration => duration !== undefined && (!Number.isFinite(duration) || duration <= 0))) return '参考视频时长无效，请重新读取视频';
  const preset = presets.find(item => item.models.includes(entry.modelId.trim()));
  const maxTotalSeconds = preset?.video.references.maxTotalVideoDurationSeconds || 0;
  const total = durationsMs.reduce<number>((sum, duration) => sum + (duration || 0), 0);
  if (maxTotalSeconds && total > maxTotalSeconds * 1000) return `参考视频总时长不能超过 ${maxTotalSeconds} 秒，请用「参考片段」选择较短的范围`;
  if (/seedance/i.test(entry.modelId) && durationsMs.some(duration => duration !== undefined && duration < 2000)) return 'Seedance 参考视频单段至少 2 秒，请扩大截取范围';
  return '';
}
