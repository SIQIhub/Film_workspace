import { z } from 'zod';
import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';
import { imageUrlToDataUrl } from '@/features/canvas/application/imageData';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { inspectCharacterGroup, resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { batchData } from '@/features/canvas/siqi/batch/hostGraph';
import { mapBatchStoryboardRows } from '@/features/canvas/siqi/batch/hostStoryboard';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

const categories = ['character', 'scene', 'prop'] as const;
type AssetKind = (typeof categories)[number];
export interface AssetVisualReviewImage {
  nodeId: string;
  name: string;
  kind: AssetKind;
  prompt: string;
  source: string;
  fingerprint: string;
  reviewKey: string;
}
export interface AssetVisualReviewPlan {
  projectId: string;
  groupId: string;
  signature: string;
  batches: AssetVisualReviewImage[][];
  skippedNodeIds: string[];
  completedBatchIndexes: number[];
}

const nonempty = z.string().trim().min(1);
const finding = z.object({ nodeId: nonempty, passed: z.boolean(),
  reason: nonempty.max(4000).refine(text => !/data:image\/[\w.+-]+;base64,/i.test(text), '回执应只包含质检说明'),
});
const storedFinding = finding.extend({
  batchId: nonempty, model: nonempty, turnId: nonempty, checkedAt: z.number().positive(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/), reviewKey: z.string().regex(/^[0-9a-f]{64}$/),
});
const receiptSchema = z.object({
  projectId: nonempty, groupId: nonempty, signature: nonempty,
  findings: z.record(z.string(), storedFinding),
});
type Receipt = z.infer<typeof receiptSchema>;
export type AssetVisualReviewResult = z.infer<typeof finding>;

let projectEpoch = 0;
let observingProject = false;
const savingBatches = new Set<string>();
const plans = new WeakMap<AssetVisualReviewPlan, { epoch: number; revisions: Map<string, string> }>();

function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return crypto.subtle.digest('SHA-256', bytes).then(digest =>
    Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''));
}

/** Hash the bytes actually delivered as an image to the selected model. */
export function assetVisualReviewFingerprint(dataUrl: string): Promise<string> {
  const match = /^data:image\/[\w.+-]+(?:;[^,;]+)*;base64,([\s\S]+)$/i.exec(dataUrl);
  if (!match) throw new Error('未取得可核验的原始图片');
  const bytes = Uint8Array.from(atob(match[1]), c => c.charCodeAt(0));
  if (!bytes.length) throw new Error('图片原件为空');
  return sha256(bytes);
}

function collectImages(groupId: string) {
  const { nodes, edges } = useCanvasStore.getState();
  const group = nodes.find(node => node.id === groupId);
  if (group?.type !== CANVAS_NODE_TYPES.group || resolveContainerKind(group) !== 'asset-organizer') throw new Error('请选择当前项目里的资产整理组');
  const scriptId = group.data.sourceScriptNodeId
    ?? edges.find(edge => edge.target === groupId && nodes.some(n => n.id === edge.source && n.type === CANVAS_NODE_TYPES.batchTable))?.source;
  const table = batchData(nodes.find(node => node.id === scriptId))?.batchTable;
  const shots = table?.contentKind === 'storyboard' ? mapBatchStoryboardRows(table).map(row =>
    [row.plotDescription, row.mustHave, row.shotSize, row.continuityOut].flat().filter(Boolean).join(' ')) : [];
  const images: Array<Omit<AssetVisualReviewImage, 'fingerprint' | 'reviewKey'> & { score: number; version: string; generating: boolean }> = [];
  const seen = new Set<string>();
  const roleDescriptions = new Map<string, string>();
  function visit(node: CanvasNode, owner?: CanvasNode) {
    if (seen.has(node.id) || node.data.enabled === false) return;
    seen.add(node.id);
    const container = resolveContainerKind(node);
    if (node.type === CANVAS_NODE_TYPES.group) {
      if (node.data.voiceOnly === true) return;
      const count = images.length;
      const role = container === 'character-group' ? inspectCharacterGroup(nodes, node.id) : undefined;
      if (role?.description?.text) roleDescriptions.set(node.id, role.description.text);
      nodes.filter(child => child.parentId === node.id).forEach(child =>
        visit(child, container === 'character-group' ? node : owner));
      if (role && count === images.length) {
        const slot = nodes.find(item => item.id === role.image?.nodeId);
        if (!slot) throw new Error('角色「' + resolveNodeDisplayName(node.type, node.data) + '」缺少原始图片槽位');
        visit(slot, node);
      }
      return;
    }
    if (node.type !== CANVAS_NODE_TYPES.imageEdit && node.type !== CANVAS_NODE_TYPES.upload && node.type !== CANVAS_NODE_TYPES.exportImage) return;
    const kind: AssetKind = owner || node.data.assetType === 'character' ? 'character' : node.data.assetType === 'prop' ? 'prop' : 'scene';
    const name = resolveNodeDisplayName(node.type, node.data);
    const label = owner ? resolveNodeDisplayName(owner.type, owner.data) : name;
    const source = typeof node.data.imageUrl === 'string' ? node.data.imageUrl.trim() : '';
    const related = shots.filter(shot => shot.includes(label));
    const prompt = [label !== name ? label : '', owner ? roleDescriptions.get(owner.id) ?? owner.data.characterDescriptionMarkdown : '', node.data.prompt ?? node.data.sourcePrompt,
      ...related.map(shot => '关联分镜：' + shot)]
      .filter(value => typeof value === 'string' && value.length).join('\n');
    const score = related.reduce((value, shot) => value + (/特写|关键|核心|证物|破损|主场景/.test(shot) ? 2 : 1), 0);
    images.push({ nodeId: node.id, name, kind, source, prompt, score, generating: Boolean(node.data.isGenerating || (node.data.generationJobId && !['succeeded', 'failed', 'canceled'].includes(String(node.data.generationJobState)))),
      version: JSON.stringify([node.parentId, node.data.generationLastJobId]) });
  }
  visit(group);
  return { group, images, shots };
}

function currentReceipt(groupId: string, projectId: string): Receipt | undefined {
  const group = useCanvasStore.getState().nodes.find(node => node.id === groupId);
  const receipt = receiptSchema.safeParse(group?.data.assetVisualReview).data;
  return receipt?.groupId === groupId && receipt.projectId === projectId ? receipt : undefined;
}

function findMatchingReceipt(image: AssetVisualReviewImage, receipt: Receipt | undefined) {
  const entry = receipt?.findings[image.nodeId];
  if (entry && savingBatches.has(entry.batchId)) throw new Error('原图质检结果正在保存，请稍候');
  return entry?.nodeId === image.nodeId && entry.fingerprint === image.fingerprint && entry.reviewKey === image.reviewKey
    ? entry : undefined;
}

export function getAssetVisualReviewPlan(groupId: string): Promise<AssetVisualReviewPlan> {
  return buildPlan(groupId, new Map());
}

async function buildPlan(groupId: string, fingerprints: Map<string, Promise<string>>): Promise<AssetVisualReviewPlan> {
  if (!observingProject) {
    useProjectStore.subscribe((next, prev) => { if (next.currentProjectId !== prev.currentProjectId) projectEpoch++; });
    observingProject = true;
  }
  const projectId = useProjectStore.getState().currentProjectId;
  if (!projectId) throw new Error('请先打开资产整理组所属项目');
  const epoch = projectEpoch;
  const { images, shots } = collectImages(groupId);

  const batches: AssetVisualReviewImage[][] = [];
  const skippedNodeIds: string[] = [];
  for (const kind of categories) {
    const ordered = images.filter(item => item.kind === kind).sort((a, b) => b.score - a.score);
    if (kind !== 'character') skippedNodeIds.push(...ordered.splice(6).map(item => item.nodeId));
    for (let i = 0; i < ordered.length; i += 6) {
      const batch = await Promise.all(ordered.slice(i, i + 6).map(async item => {
        const { nodeId, name, source, prompt } = item;
        if (item.generating) throw new Error('「' + name + '」正在更换原图，请等待原任务完成');
        if (!source) throw new Error('「' + name + '」缺少可核验的原图');
        if (!fingerprints.has(source)) fingerprints.set(source, getAssetPortableSource(source).then(imageUrlToDataUrl).then(assetVisualReviewFingerprint));
        try {
          const fingerprint = (await fingerprints.get(source))!;
          const reviewKey = await sha256(new TextEncoder().encode(JSON.stringify([
            1, projectId, groupId, nodeId, name, kind, item.version, prompt, fingerprint,
          ])));
          return { nodeId, kind, name, source, prompt, fingerprint, reviewKey };
        } catch {
          throw new Error('读取「' + name + '」的原图失败，请检查当前素材');
        }
      }));
      batches.push(batch);
    }
  }
  const byId = new Map(batches.flat().map(item => [item.nodeId, item.fingerprint]));
  const signature = await sha256(new TextEncoder().encode(JSON.stringify([1, projectId, groupId, shots,
    images.map(item => ({ ...item, source: byId.get(item.nodeId) ?? item.source })), batches.map(batch => batch.map(item => item.nodeId))])));
  const current = collectImages(groupId);
  if (epoch !== projectEpoch || useProjectStore.getState().currentProjectId !== projectId
    || shots.length !== current.shots.length || shots.some((shot, index) => current.shots[index] !== shot)
    || images.length !== current.images.length || images.some((item, index) => {
      const other = current.images[index];
      return other.nodeId !== item.nodeId || other.source !== item.source || other.prompt !== item.prompt
        || other.name !== item.name || other.kind !== item.kind || other.version !== item.version || other.generating !== item.generating;
    })) throw new Error('资产整理组内容已变化，请重新核对原图');
  const saved = currentReceipt(groupId, projectId);
  const plan: AssetVisualReviewPlan = { projectId, groupId, signature, batches: [], skippedNodeIds, completedBatchIndexes: [] };
  const revisions = new Map<string, string>();
  for (const batch of batches) {
    const verified: AssetVisualReviewImage[] = [];
    const pending: AssetVisualReviewImage[] = [];
    for (const image of batch) {
      const previousId = saved?.findings[image.nodeId]?.batchId;
      if (previousId) revisions.set(image.nodeId, previousId);
      (findMatchingReceipt(image, saved)?.passed ? verified : pending).push(image);
    }
    if (verified.length) {
      plan.completedBatchIndexes.push(plan.batches.length);
      plan.batches.push(verified);
    }
    if (pending.length) plan.batches.push(pending);
  }
  plans.set(plan, { epoch, revisions });
  return plan;
}

export async function recordAssetVisualReviewBatch(
  plan: AssetVisualReviewPlan, batchIndex: number, results: AssetVisualReviewResult[],
  provenance: { model: string; turnId: string }, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const origin = plans.get(plan);
  if (!origin || origin.epoch !== projectEpoch) throw new Error('原质检回合已失效，请在当前项目重新质检');
  const expected = plan.batches[batchIndex];
  if (!expected) throw new Error('质检批次不存在');
  // Re-read this batch before writing. The node gate independently re-reads every required original.
  const sourcesToCheck = new Set(expected.map(image => image.source));
  const fingerprints = new Map(plan.batches.flat().filter(image => !sourcesToCheck.has(image.source))
    .map(image => [image.source, Promise.resolve(image.fingerprint)] as const));
  const current = await buildPlan(plan.groupId, fingerprints);
  if (current.signature !== plan.signature || origin.epoch !== projectEpoch) throw new Error('素材已变化，原质检结果已失效');
  const parsed = z.array(finding).parse(results);
  const byId = new Map(parsed.map(row => [row.nodeId, row]));
  if (parsed.length !== expected.length || !expected.every(image => byId.has(image.nodeId))) throw new Error('质检结果没有逐项覆盖本批原图');
  const saved = currentReceipt(plan.groupId, plan.projectId);
  if (expected.some(image => saved?.findings[image.nodeId]?.batchId !== origin.revisions.get(image.nodeId))) throw new Error('同批资产已有较新的质检结果');
  const batchId = crypto.randomUUID();
  const findings = { ...saved?.findings };
  for (const image of expected) {
    findings[image.nodeId] = storedFinding.parse({
      ...provenance, batchId, checkedAt: Date.now(), ...byId.get(image.nodeId), fingerprint: image.fingerprint, reviewKey: image.reviewKey,
    });
  }
  const receipt: Receipt = { projectId: plan.projectId, groupId: plan.groupId, signature: plan.signature, findings };
  signal?.throwIfAborted();
  savingBatches.add(batchId);
  try {
    useCanvasStore.getState().updateNodeData(plan.groupId, { assetVisualReview: receipt });
    await useProjectStore.getState().waitForProjectPersistence(plan.projectId, true);
  } catch (error) {
    const latest = currentReceipt(plan.groupId, plan.projectId);
    if (origin.epoch === projectEpoch && latest) {
      const restored = { ...latest.findings };
      for (const { nodeId } of expected) {
        if (restored[nodeId]?.batchId !== batchId) continue;
        const previous = saved?.findings[nodeId];
        if (previous) restored[nodeId] = previous;
        else delete restored[nodeId];
      }
      useCanvasStore.getState().updateNodeData(plan.groupId, { assetVisualReview: { ...latest, findings: restored } });
    }
    throw error;
  } finally {
    savingBatches.delete(batchId);
  }
  expected.forEach(image => origin.revisions.set(image.nodeId, batchId));
}

export async function requireAssetVisualReview(groupId: string, expectedProjectId?: string | null): Promise<string> {
  if (expectedProjectId !== undefined && expectedProjectId !== useProjectStore.getState().currentProjectId) throw new Error('原项目已关闭，请重新打开资产整理组');
  const { group, images } = collectImages(groupId);
  if (images.length && !group.data.assetVisualReview) throw new Error('请先在画布助手中对当前资产整理组发起原图质检');
  const plan = await getAssetVisualReviewPlan(groupId);
  const saved = currentReceipt(plan.groupId, plan.projectId);
  for (const image of plan.batches.flat()) {
    const entry = findMatchingReceipt(image, saved);
    if (!entry) throw new Error('「' + image.name + '」缺少当前原图的有效质检，请在画布助手中重新质检');
    if (!entry.passed) throw new Error('「' + image.name + '」原图质检未通过：' + entry.reason + '。调整后请在画布助手中重新质检');
  }
  return plan.signature;
}
