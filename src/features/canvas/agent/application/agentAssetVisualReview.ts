import { z } from 'zod';
import type { getAssetVisualReviewPlan } from '@/features/qa/application/assetVisualReview';

export const visualReviewPlanArgs = z.object({ groupId: z.string().trim().min(1) }).strict();
export const visualReviewRecordArgs = visualReviewPlanArgs.extend({
  batchIndex: z.number().int().nonnegative(),
  results: z.array(z.object({
    nodeId: z.string().trim().min(1),
    readId: z.string().uuid(),
    passed: z.boolean(),
    reason: z.string().trim().min(1).max(1200),
  }).strict()).min(1).max(6),
});

export function requestsAssetVisualReview(text: string): boolean {
  return /(?:质检|核验|检查|审查|审核|验收|复核).{0,16}(?:资产|素材|原图)|(?:资产|素材|原图).{0,12}(?:质检|核验|检查|审查|审核|验收|复核)/i.test(text);
}

type Plan = Awaited<ReturnType<typeof getAssetVisualReviewPlan>>;

/** Held only by the active built-in canvas turn. Image bytes never enter a receipt. */
export class AgentAssetVisualReview {
  private plan?: Plan;
  private readonly delivered = new Map<string, string>();
  private readonly recorded = new Set<number>();
  private busy = false;
  private hasIssues = false;

  constructor(private readonly projectId: string, private readonly turnId: string, private readonly model: string) {}

  private nextBatch() {
    return this.plan?.batches.findIndex((_, index) =>
      !this.plan?.completedBatchIndexes.includes(index) && !this.recorded.has(index)) ?? -1;
  }

  async prepare(groupId: string) {
    if (this.busy || (this.plan && this.plan.groupId !== groupId)) throw new Error('请在当前资产组完成质检。');
    this.busy = true;
    try {
      const plan = this.plan ?? await (await import('@/features/qa/application/assetVisualReview')).getAssetVisualReviewPlan(groupId);
      if (plan.projectId !== this.projectId) throw new Error('质检所属项目已变化。');
      this.plan = plan;
      return this.summary();
    } finally {
      this.busy = false;
    }
  }

  private summary() {
    const plan = this.plan!;
    const batchIndex = this.nextBatch();
    return {
      groupId: plan.groupId, batchIndex, batchCount: plan.batches.length,
      skippedNodeIds: plan.skippedNodeIds,
      status: !plan.batches.length ? 'no-visual-assets' : batchIndex >= 0 ? 'needs-review' : this.hasIssues ? 'failed' : 'passed',
      images: (plan.batches[batchIndex] ?? []).map(({ nodeId, kind, name, prompt, fingerprint }) => ({
        nodeId, kind, name, prompt, assetId: nodeId + ':image', ...(this.delivered.has(fingerprint) && { readId: this.delivered.get(fingerprint) }),
      })),
    };
  }

  async prepareImageReceipt(assetId: string, nodeId: string, dataUrl: string) {
    const image = this.plan?.batches[this.nextBatch()]?.find(item => item.nodeId === nodeId);
    if (!image || assetId !== nodeId + ':image') return;
    const { assetVisualReviewFingerprint } = await import('@/features/qa/application/assetVisualReview');
    if (await assetVisualReviewFingerprint(dataUrl) !== image.fingerprint) {
      throw new Error('原图已变化，请在新回合重新质检。');
    }
    const readId = this.delivered.get(image.fingerprint) ?? crypto.randomUUID();
    return { readId, delivered: () => this.delivered.set(image.fingerprint, readId) };
  }

  async record(input: z.infer<typeof visualReviewRecordArgs>, signal?: AbortSignal) {
    const plan = this.plan;
    if (this.busy || !plan || plan.groupId !== input.groupId || input.batchIndex !== this.nextBatch()) {
      throw new Error('请先从本回合的资产质检清单读取当前批原图。');
    }
    const batch = plan.batches[input.batchIndex];
    if (input.results.length !== batch.length || !batch.every(image => input.results.some(
      item => item.nodeId === image.nodeId && item.readId === this.delivered.get(image.fingerprint)))) {
      throw new Error('逐图结果必须引用本回合已经交付给模型的原图读取回执。');
    }
    this.busy = true;
    try {
      const { recordAssetVisualReviewBatch } = await import('@/features/qa/application/assetVisualReview');
      await recordAssetVisualReviewBatch(plan, input.batchIndex, input.results.map(({ nodeId, passed, reason }) =>
        ({ nodeId, passed, reason })), { turnId: this.turnId, model: this.model }, signal);
      this.recorded.add(input.batchIndex);
      this.hasIssues ||= input.results.some(item => !item.passed);
      return this.summary();
    } finally {
      this.busy = false;
    }
  }
}
