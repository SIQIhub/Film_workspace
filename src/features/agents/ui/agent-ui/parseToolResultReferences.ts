import type { CanvasAgentToolEvent } from '@/features/canvas/agent/domain/agentModel';

export interface AgentReferenceChipData {
  nodeId?: string;
  assetId?: string;
  title?: string;
  thumbUrl?: string;
}

const MAX_TURN_REFERENCES = 12;

function referenceKey(ref: AgentReferenceChipData): string {
  return `${ref.nodeId ?? ''}:${ref.assetId ?? ''}`;
}

function cleanMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('[redacted')) return undefined;
  return trimmed;
}

function cleanLabel(record: Record<string, unknown>, fallback: string): string {
  for (const key of ['title', 'displayName', 'name'] as const) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim() && !candidate.trim().startsWith('[redacted')) {
      return candidate.trim();
    }
  }
  return fallback.slice(0, 12);
}

function pushReference(refs: AgentReferenceChipData[], seen: Set<string>, next: AgentReferenceChipData) {
  if (refs.length >= MAX_TURN_REFERENCES) return;
  const key = referenceKey(next);
  if (!next.nodeId && !next.assetId) return;
  const existingIndex = seen.has(key) ? refs.findIndex((item) => referenceKey(item) === key) : -1;
  if (existingIndex >= 0) {
    const current = refs[existingIndex];
    refs[existingIndex] = {
      ...current,
      title: (!current.title || current.title === current.nodeId?.slice(0, 12) || current.title === current.assetId?.slice(0, 12))
        && next.title
        ? next.title
        : current.title,
      thumbUrl: current.thumbUrl ?? next.thumbUrl,
    };
    return;
  }
  seen.add(key);
  refs.push(next);
}

export function extractReferencesFromToolPayload(value: unknown): AgentReferenceChipData[] {
  const refs: AgentReferenceChipData[] = [];
  const seen = new Set<string>();

  const walk = (current: unknown, depth: number) => {
    if (depth > 10 || current == null || refs.length >= MAX_TURN_REFERENCES) return;
    if (Array.isArray(current)) {
      for (const item of current) walk(item, depth + 1);
      return;
    }
    if (typeof current !== 'object') return;
    const record = current as Record<string, unknown>;
    const thumbUrl = cleanMediaUrl(record.thumbUrl) ?? cleanMediaUrl(record.previewImageUrl) ?? cleanMediaUrl(record.imageUrl);

    for (const nodeField of ['nodeId', 'resultNodeId'] as const) {
      const nodeId = record[nodeField];
      if (typeof nodeId === 'string' && nodeId.trim()) {
        pushReference(refs, seen, {
          nodeId: nodeId.trim(),
          title: cleanLabel(record, nodeId.trim()),
          thumbUrl,
        });
      }
    }
    if (typeof record.assetId === 'string' && record.assetId.trim()) {
      pushReference(refs, seen, {
        assetId: record.assetId.trim(),
        title: cleanLabel(record, record.assetId.trim()),
        thumbUrl,
      });
    }
    for (const listField of ['nodeIds', 'resultNodeIds', 'inputNodeIds'] as const) {
      const list = record[listField];
      if (Array.isArray(list)) {
        for (const nodeId of list) {
          if (typeof nodeId === 'string' && nodeId.trim()) {
            pushReference(refs, seen, { nodeId: nodeId.trim(), title: nodeId.trim().slice(0, 12) });
          }
        }
      }
    }
    if (Array.isArray(record.assetIds)) {
      for (const assetId of record.assetIds) {
        if (typeof assetId === 'string' && assetId.trim()) {
          pushReference(refs, seen, { assetId: assetId.trim(), title: assetId.trim().slice(0, 12) });
        }
      }
    }
    for (const child of Object.values(record)) walk(child, depth + 1);
  };

  walk(value, 0);
  return refs;
}

export function collectReferencesFromToolEvents(events: readonly CanvasAgentToolEvent[]): AgentReferenceChipData[] {
  const refs: AgentReferenceChipData[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    for (const ref of [...extractReferencesFromToolPayload(event.output), ...extractReferencesFromToolPayload(event.input)]) {
      pushReference(refs, seen, ref);
    }
  }
  return refs;
}
