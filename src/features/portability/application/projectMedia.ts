import type { ProjectRecord } from '@/commands/projectState';
import { isPlainRecord } from './validation';
import { ownedBatchFields, parseBatchInputSignature, rebaseBatchImageFrame, type BatchFields } from '@/features/canvas/siqi/batch/canvas-batch-input-signature';
import { parseBatchSnapshotSignature } from './credentialRedaction';

const MEDIA_VALUE_KEYS = new Set([
  'imageUrl',
  'previewImageUrl',
  'thumbnailUrl',
  'sourceImageUrl',
  'snapshotUrl',
  'backgroundImageUrl',
  'backgroundPanoramaUrl',
  'coverUrl',
  'refImageUrl',
  'videoUrl',
  'localVideoUrl',
  'audioUrl',
  'localAudioUrl',
  'resultStorageKey',
]);

const MEDIA_LIST_KEYS = new Set(['snapshotHistory', 'imagePool', 'referenceImages', 'referenceVideos', 'referenceAudios']);

function parseJson(value: string | null | undefined, fallback: unknown): unknown {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

const batchSnapshotPath = /(?:^nodes|^history\.(?:past|future)\[\d+\]\.nodes)\[\d+\]\.data\.generationBatches\[\d+\]\.items\[\d+\]\.inputSnapshot$/;
const frozenMediaRole = /\.generationBatches\[\d+\]\.items\[\d+\]\.inputSnapshot\.(?:video\.(?:target|extra)\.original|(?:video\.input\.params|signature\[4\])\.(?:(?:video|audio|image)(?:_url)?|face_mappings\[\d+\]\.target_face_url))$/;

const completedVideoParam = /\.(?:generatedInputSignature|batchInputSignature|batchResultInputSignature)\[4\]\.(?:(?:video|audio|image)(?:_url)?|face_mappings\[\d+\]\.target_face_url)$/;
const nodeFramePath = /^(?:nodes|history\.(?:past|future)\[\d+\]\.nodes)$/;
const snapshotParamsPath = /\.inputSnapshot\.(?:video\.input\.params|signature\[4\])(?:\.|\[|$)/;

function visitMediaValues(
  value: unknown,
  visitor: (source: string, role: string) => string,
  path: string,
  batchNode = false,
  fields?: BatchFields
): unknown {
  if (Array.isArray(value)) {
    const owned = nodeFramePath.test(path) ? ownedBatchFields(value) : fields;
    return value.map((item, index) => visitMediaValues(item, visitor, `${path}[${index}]`, batchNode, owned));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const next: Record<string, unknown> = {};
  const inBatchParams = batchNode && (snapshotParamsPath.test(path) || /\.(?:batchInputSignature|batchResultInputSignature|generatedInputSignature)\[4\](?:[.\[]|$)/.test(path));
  const owner = fields?.get(value as Record<string, unknown>);
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${key}` : key;
    const scopedUrl = key === 'url' && /(?:^|\.)(?:referenceImages|mediaVersions)\[\d+\]$/.test(path);
    if (owner?.video && owner.keys.includes(key)) {
      const parts = parseBatchInputSignature(child, owner.video);
      if (parts) {
        parts[4] = visitMediaValues(parts[4], visitor, `${childPath}[4]`, true);
        next[key] = JSON.stringify(parts);
      }
    } else if (((!inBatchParams && (MEDIA_VALUE_KEYS.has(key) || scopedUrl)) || (batchNode && (frozenMediaRole.test(childPath) || (inBatchParams && completedVideoParam.test(childPath))))) && typeof child === 'string' && child) {
      next[key] = visitor(child, childPath);
    } else if (!inBatchParams && key === 'referenceSlots' && child && typeof child === 'object' && !Array.isArray(child)) {
      next[key] = Object.fromEntries(Object.entries(child).map(([slot, sources]) => [slot, Array.isArray(sources)
        ? sources.map((source, index) => typeof source === 'string' && source ? visitor(source, `${childPath}.${slot}[${index}]`) : source) : sources]));
    } else if (!inBatchParams && MEDIA_LIST_KEYS.has(key) && Array.isArray(child)) {
      next[key] = child.map((item, index) => (
        typeof item === 'string' && item
          ? visitor(item, `${childPath}[${index}]`)
          : visitMediaValues(item, visitor, `${childPath}[${index}]`, batchNode, fields)
      ));
    } else {
      next[key] = visitMediaValues(child, visitor, childPath, batchNode || (key === 'data' && (value as Record<string, unknown>).type === 'batch-table'), fields);
    }
  }
  if (batchNode && batchSnapshotPath.test(path) && isPlainRecord(next.video)) {
    const parts = parseBatchSnapshotSignature(value as Record<string, unknown>);
    if (parts) {
      parts[4] = visitMediaValues(parts[4], visitor, `${path}.signature[4]`, true);
      next.signature = JSON.stringify(parts);
    }
  }
  return next;
}

export interface ProjectMediaSource {
  source: string;
  roles: string[];
}

export function isProjectHistoryMediaRole(role: string): boolean {
  return role.startsWith('history.') || frozenMediaRole.test(role) || completedVideoParam.test(role) || /\.(?:imageVersions|mediaVersions)\[/.test(role);
}

export function collectProjectMediaSources(record: ProjectRecord): ProjectMediaSource[] {
  const rolesBySource = new Map<string, Set<string>>();
  const collect = (source: string, role: string): string => {
    const roles = rolesBySource.get(source) ?? new Set<string>();
    roles.add(role);
    rolesBySource.set(source, roles);
    return source;
  };
  visitMediaValues(parseJson(record.nodesJson, []), collect, 'nodes');
  visitMediaValues(parseJson(record.historyJson, {}), collect, 'history');
  const pool = parseJson(record.imagePoolJson, record.imagePool ?? []);
  if (Array.isArray(pool)) {
    pool.forEach((source, index) => {
      if (typeof source === 'string' && source) collect(source, `imagePool[${index}]`);
    });
  }
  return Array.from(rolesBySource, ([source, roles]) => ({ source, roles: [...roles] }));
}

export function replaceProjectMediaSources(
  record: ProjectRecord,
  replacements: ReadonlyMap<string, string>
): ProjectRecord {
  const replace = (source: string): string => replacements.get(source) ?? source;
  const history = parseJson(record.historyJson, {});
  const rawPool = parseJson(record.imagePoolJson, record.imagePool ?? []);
  const pool = Array.isArray(rawPool) ? rawPool : [];
  const cachedTokens = new Map<string, string>();
  const nodes = rebaseBatchImageFrame(parseJson(record.nodesJson, []), pool, replacements, cachedTokens);
  if (isPlainRecord(history)) for (const frames of [history.past, history.future]) {
    if (Array.isArray(frames)) for (const frame of frames) if (isPlainRecord(frame)) frame.nodes = rebaseBatchImageFrame(frame.nodes, pool, replacements, cachedTokens);
  }
  const imagePool = pool.map(source => typeof source === 'string' ? replace(source) : source);
  return {
    ...record,
    nodesJson: JSON.stringify(visitMediaValues(nodes, replace, 'nodes')),
    historyJson: JSON.stringify(visitMediaValues(history, replace, 'history')),
    imagePoolJson: JSON.stringify(imagePool),
    imagePool: imagePool.filter((source): source is string => typeof source === 'string'),
  };
}

export function inferMediaType(source: string, mime = ''): 'image' | 'video' | 'audio' | 'binary' {
  const normalized = `${mime};${source}`.toLowerCase();
  if (normalized.includes('image/')) return 'image';
  if (normalized.includes('video/')) return 'video';
  if (normalized.includes('audio/')) return 'audio';
  if (/\.(png|jpe?g|webp|gif|bmp|avif)(?:[?#]|$)/.test(normalized)) return 'image';
  if (/\.(mp4|mov|webm|mkv|m4v)(?:[?#]|$)/.test(normalized)) return 'video';
  if (/\.(mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/.test(normalized)) return 'audio';
  return 'binary';
}
