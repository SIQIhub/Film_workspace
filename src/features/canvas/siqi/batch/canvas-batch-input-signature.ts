import { isBatchVideoOperation, isFormerBatchOperation } from './mediaKitBatch';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Kept stable between input comparison and resource-promotion rewriting. */
export function canvasBatchInputToken(nodeId: string, content: string) {
    let hash = 2166136261;
    for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619);
    return `${nodeId}:${content.length}:${hash >>> 0}`;
}

const signatureFields = new Set(["batchInputSignature", "batchResultInputSignature", "generatedInputSignature"]);

function record(value: unknown): Record<string, unknown> | undefined {
    return isPlainRecord(value) ? value : undefined;
}

/** Only rebase identities proven to be the same resource in this upload, never current row inputs. */
export function rebaseCanvasBatchInputSignatures<T>(before: T, prepared: T, uploaded: ReadonlyMap<string, string>): T {
    if (!uploaded.size) return prepared;
    const tokens = new Map<string, string>();
    const collect = (left: unknown, right: unknown) => {
        if (Array.isArray(left) && Array.isArray(right)) {
            left.forEach((child, index) => collect(child, right[index]));
            return;
        }
        const a = record(left),
            b = record(right);
        if (!a || !b) return;
        if (typeof a.id === "string" && a.id === b.id) {
            // Canvas image nodes and frozen ReferenceImage entries both carry the original node ID.
            const source = a.type === "image" && record(a.metadata) ? record(a.metadata) : typeof a.dataUrl === "string" ? a : undefined;
            const target = a.type === "image" && record(b.metadata) ? record(b.metadata) : typeof a.dataUrl === "string" ? b : undefined;
            const oldKey = source?.storageKey,
                newKey = target?.storageKey;
            if (typeof oldKey === "string" && typeof newKey === "string" && oldKey !== newKey && uploaded.get(oldKey) === newKey) {
                tokens.set(canvasBatchInputToken(a.id, oldKey), canvasBatchInputToken(a.id, newKey));
            }
        }
        Object.entries(a).forEach(([key, child]) => collect(child, b[key]));
    };
    collect(before, prepared);
    if (!tokens.size) return prepared;

    const rewriteSignature = (value: string) => {
        let signature: unknown;
        try {
            signature = JSON.parse(value);
        } catch {
            return value;
        }
        if (!Array.isArray(signature) || signature.length < 3 || !Array.isArray(signature[1]) || !Array.isArray(signature[2])) return value;
        let changed = false;
        const images = signature[1].map((token: unknown) => {
            const replacement = typeof token === "string" ? tokens.get(token) : undefined;
            if (replacement === undefined) return token;
            changed = true;
            return replacement;
        });
        return changed ? JSON.stringify([signature[0], images, ...signature.slice(2)]) : value;
    };
    return rewriteInputFields(prepared, (_owner, key, raw) => key === "signature" ? raw : rewriteSignature(raw));
}

function rewriteInputFields<T>(root: T, field: (owner: Record<string, unknown>, key: string, raw: string) => string): T {
    const rewrite = (value: unknown): unknown => {
        if (!value || typeof value !== "object") return value;
        if (Array.isArray(value)) {
            const next = value.map(rewrite);
            return next.some((child, index) => child !== value[index]) ? next : value;
        }
        const current = value as Record<string, unknown>;
        const entries = Object.entries(current).map(([key, child]) => [key, (key === "signature" || signatureFields.has(key)) && typeof child === "string" ? field(current, key, child) : rewrite(child)] as const);
        return entries.some(([key, child]) => child !== current[key]) ? Object.fromEntries(entries) : value;
    };
    return rewrite(root) as T;
}

function imageInputParts(parts: unknown): parts is [string, string[], string[], string, string[][]] {
  if (!Array.isArray(parts) || parts.length !== 5) return false;
  const [first, second, third, fourth, last] = parts;
  const tokens = (value: unknown) => Array.isArray(value) && value.every(token =>
    typeof token === 'string' && (token === '' || token === 'missing' || /^.+:\d+:\d+$/.test(token)));
  return (fourth === 'creative' || fourth === 'try_on') && typeof first === 'string' && tokens(second) && tokens(third)
    && Array.isArray(last) && last.every(cell => Array.isArray(cell) && cell.length === 2 && cell.every(text => typeof text === 'string'));
}

export function parseBatchInputSignature(raw: unknown, video?: unknown): unknown[] | undefined {
  if (typeof raw !== 'string') return;
  let parts: unknown;
  try { parts = JSON.parse(raw); } catch { return; }
  if (!video) return imageInputParts(parts) ? parts : undefined;
  if (!Array.isArray(parts) || parts.length !== 5 || !isPlainRecord(video) || !isPlainRecord(video.target)) return;
  const [tool, projectId, sourceId, extraId, params] = parts;
  if ((isBatchVideoOperation(tool) || isFormerBatchOperation(tool)) && tool === video.tool
    && typeof projectId === 'string' && projectId === video.target.projectId && typeof sourceId === 'string' && sourceId === video.target.sourceId
    && extraId === (isPlainRecord(video.extra) ? video.extra.sourceId : null) && isPlainRecord(params)) return parts;
}

const rowSignature = ['generatedInputSignature'];
const outputSignatures = ['batchInputSignature', 'batchResultInputSignature'];
export type BatchFields = Map<Record<string, unknown>, { keys: readonly string[]; video?: Record<string, unknown> }>;

export function ownedBatchFields(nodes: unknown[]): BatchFields {
  const fields: BatchFields = new Map();
  const outputs = new Map(nodes.filter(isPlainRecord).map(node => [node.id, node]));
  for (const node of nodes) {
    if (!isPlainRecord(node) || node.type !== 'batch-table' || typeof node.id !== 'string' || !node.id || !isPlainRecord(node.data)) continue;
    const { batchTable, generationBatches } = node.data;
    if (!isPlainRecord(batchTable) || !Array.isArray(batchTable.rows) || !Array.isArray(generationBatches)) continue;
    const rows = new Map(batchTable.rows.filter(isPlainRecord).map(row => [row.id, row]));
    for (const batch of generationBatches) {
      if (!isPlainRecord(batch) || (batch.mode !== 'batch_image' && batch.mode !== 'batch_video') || batch.sourceNodeId !== node.id || !batch.projectId
        || typeof batch.projectId !== 'string' || !batch.id || typeof batch.id !== 'string' || !Array.isArray(batch.items)) continue;
      for (const item of batch.items) {
        if (!isPlainRecord(item) || !item.id || typeof item.id !== 'string' || typeof item.nodeId !== 'string' || !item.nodeId
          || typeof item.rowId !== 'string' || !item.rowId) continue;
        const row = rows.get(item.rowId), result = outputs.get(item.nodeId), output = result?.data;
        const isVideo = batch.mode === 'batch_video';
        if (!row || !isPlainRecord(output) || result?.type !== (isVideo ? 'videoNode' : 'exportImageNode')
          || output.batchSourceNodeId !== node.id || output.batchRowId !== row.id || output.batchRunId !== batch.id
          || (output.batchItemId != null && output.batchItemId !== item.id)
          || ((output.batchItemId != null || output.batchAttempt != null) && (typeof item.retryCount !== 'number'
            || !Number.isSafeInteger(item.retryCount) || item.retryCount < 0 || output.batchAttempt !== item.retryCount))) continue;
        const video = isVideo && isPlainRecord(item.inputSnapshot) ? item.inputSnapshot.video : undefined;
        if (isVideo && (!isPlainRecord(video) || !isPlainRecord(video.target) || video.target.projectId !== batch.projectId)) continue;
        const owner = isPlainRecord(video) ? video : undefined;
        fields.set(output, { keys: outputSignatures, video: owner });
        if (row.outputNodeId === item.nodeId) fields.set(row, { keys: rowSignature, video: owner });
      }
    }
  }
  return fields;
}

export function rebaseBatchImageFrame<T>(nodes: T, pool: unknown[], replacements: ReadonlyMap<string, string>, cachedTokens: Map<string, string>, before: unknown = nodes): T {
  if (!replacements.size || !Array.isArray(nodes) || !Array.isArray(before) || !nodes.some(node => node?.type === 'batch-table')) return nodes;
  const fields = ownedBatchFields(nodes);
  const tokens = new Map<string, string>();
  const tokenFor = (id: string, source: string) => {
    let fingerprint = cachedTokens.get(source);
    if (!fingerprint) {
      fingerprint = canvasBatchInputToken('', source);
      cachedTokens.set(source, fingerprint);
    }
    return id + fingerprint;
  };
  const add = (id: unknown, source: unknown) => {
    if (typeof id !== 'string' || !id || typeof source !== 'string') return;
    const index = /^__img_ref__:(\d+)$/.exec(source);
    const original = index ? pool[Number(index[1])] : source;
    if (typeof original !== 'string') return;
    const next = replacements.get(original);
    if (next && next !== original && !next.startsWith('bundle-missing://')) tokens.set(tokenFor(id, original), tokenFor(id, next));
  };
  for (const node of before) {
    if (!isPlainRecord(node) || !isPlainRecord(node.data)) continue;
    add(node.id, node.data.imageUrl);
    if (node.type !== 'batch-table' || !Array.isArray(node.data.generationBatches)) continue;
    for (const batch of node.data.generationBatches) {
      if (batch?.mode !== 'batch_image' || batch.sourceNodeId !== node.id || !Array.isArray(batch.items)) continue;
      for (const item of batch.items) {
        const snapshot = item?.inputSnapshot;
        if (!isPlainRecord(snapshot) || !Array.isArray(snapshot.references) || !isPlainRecord(snapshot.data) || snapshot.video) continue;
        for (const ref of snapshot.references) if (ref?.kind === 'image') add(ref.sourceNodeId, ref.imageUrl);
      }
    }
  }
  if (!tokens.size) return nodes;
  for (const node of nodes) {
    if (node?.type !== 'batch-table' || !Array.isArray(node.data?.generationBatches)) continue;
    for (const batch of node.data.generationBatches) if (batch?.mode === 'batch_image' && batch.sourceNodeId === node.id && Array.isArray(batch.items)) {
      for (const item of batch.items) if (isPlainRecord(item?.inputSnapshot)) fields.set(item.inputSnapshot, { keys: ['signature'] });
    }
  }
  return rewriteInputFields(nodes, (owner, key, raw) => {
    const entry = fields.get(owner);
    if (!entry || entry.video || !entry.keys.includes(key)) return raw;
    const parts = parseBatchInputSignature(raw), images = parts?.[1];
    if (!parts || !Array.isArray(images) || !images.some(token => tokens.has(token))) return raw;
    parts[1] = images.map(token => tokens.get(token) ?? token);
    return JSON.stringify(parts);
  });
}
