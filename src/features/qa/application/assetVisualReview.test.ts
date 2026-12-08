// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import * as imageData from '@/features/canvas/application/imageData';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { getAssetVisualReviewPlan, recordAssetVisualReviewBatch, requireAssetVisualReview } from './assetVisualReview';

const group: CanvasNode = { id: 'group', type: CANVAS_NODE_TYPES.group, position: { x: 0, y: 0 },
  data: { label: '资产', containerKind: 'asset-organizer' } };
const image = (id: string, kind: string): CanvasNode => ({ id, type: CANVAS_NODE_TYPES.imageEdit,
  parentId: group.id, position: { x: 0, y: 0 }, data: {
    displayName: id, assetType: kind, imageUrl: 'data:image/png;base64,' + btoa(id), aspectRatio: '1:1',
  } });
const model = { model: 'client-vision', turnId: 'turn' };
const read = () => getAssetVisualReviewPlan(group.id);
const gate = () => requireAssetVisualReview(group.id, 'project');

describe('asset visual review receipts', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
    useProjectStore.setState({ currentProjectId: 'project' });
    useCanvasStore.setState({ nodes: [group, image('actor', 'character')], edges: [] });
    vi.spyOn(useProjectStore.getState(), 'waitForProjectPersistence').mockResolvedValue();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('reviews all character states, samples scene/prop batches separately and skips voice-only branches', async () => {
    const nodes = [group, ...['character', 'scene', 'prop'].flatMap(kind =>
      Array.from({ length: 7 }, (_, i) => image(kind + i, kind)))];
    const voice = { ...group, id: 'voice', parentId: group.id, data: { label: 'voice', containerKind: 'character-group', voiceOnly: true } } as CanvasNode;
    nodes.push(voice, { ...image('unused', 'character'), parentId: voice.id });
    useCanvasStore.setState({ nodes });
    const plan = await read();
    expect(plan.batches.map(rows => [rows[0].kind, rows.length])).toEqual([
      ['character',6], ['character',1], ['scene',6], ['prop',6],
    ]);
    expect(plan.skippedNodeIds).toEqual(['scene6', 'prop6']);
    await expect(gate()).rejects.toThrow('助手');
    for (const [index, batch] of plan.batches.entries()) {
      await recordAssetVisualReviewBatch(plan, index, batch.map(row => ({ nodeId: row.nodeId, passed: true, reason: '核对原图后符合设定' })), model);
    }
    const reopened = JSON.parse(JSON.stringify(useCanvasStore.getState().nodes)) as CanvasNode[];
    useCanvasStore.setState({ nodes: reopened });
    expect(await gate()).toBe(plan.signature);
    expect((await read()).completedBatchIndexes).toEqual([0,1,2,3]);
    expect(JSON.stringify(reopened[0].data.assetVisualReview)).not.toContain('base64');
    useCanvasStore.getState().updateNodeData('prop0', { imageUrl: 'data:image/png;base64,Qg==' });
    await expect(gate()).rejects.toThrow('重新质检');
    const updated = await read();
    const outstanding = updated.batches.flatMap((batch, index) => updated.completedBatchIndexes.includes(index) ? [] : batch);
    expect(outstanding.map(item => item.nodeId)).toEqual(['prop0']);
    const changedBatch = updated.batches.findIndex(batch => batch.includes(outstanding[0]));
    await recordAssetVisualReviewBatch(updated, changedBatch, [{ nodeId: 'prop0', passed: true, reason: '新道具图符合设定' }], model);
    expect(await gate()).toBe(updated.signature);
  });

  it('checks actual bytes even when an image URL stays the same and removes an unsaved receipt', async () => {
    const original = 'https://assets.example.invalid/scene.png';
    useCanvasStore.getState().updateNodeData('actor', { imageUrl: original, previewImageUrl: 'data:image/png;base64,UA==' });
    const load = vi.spyOn(imageData, 'imageUrlToDataUrl').mockResolvedValue('data:image/png;base64,QQ==');
    const plan = await read();
    const pass = [{ nodeId: 'actor', passed: true, reason: '外观和设定一致' }];
    vi.mocked(useProjectStore.getState().waitForProjectPersistence).mockRejectedValueOnce(new Error('磁盘已满'));
    await expect(recordAssetVisualReviewBatch(plan, 0, pass, model)).rejects.toThrow('磁盘已满');
    expect((await read()).completedBatchIndexes).toEqual([]);
    await recordAssetVisualReviewBatch(plan, 0, pass, model);
    expect(await gate()).toBe(plan.signature);
    load.mockResolvedValue('data:image/png;base64,Qg==');
    await expect(gate()).rejects.toThrow('重新质检');
    expect(load.mock.calls.every(([url]) => url === original)).toBe(true);
  });

  it('rejects incomplete, canceled, stale, cross-project or failed results', async () => {
    const plan = await read();
    const parallel = await read();
    const pass = [{ nodeId: 'actor', passed: true, reason: '四视图一致' }];
    await expect(recordAssetVisualReviewBatch(plan, 0, [], model)).rejects.toThrow('逐项');
    await expect(recordAssetVisualReviewBatch(plan, 0, pass, model, AbortSignal.abort())).rejects.toThrow();
    await recordAssetVisualReviewBatch(plan, 0, [{ ...pass[0], passed: false, reason: '四视图身份不一致' }], model);
    await expect(gate()).rejects.toThrow('四视图身份不一致');
    await expect(recordAssetVisualReviewBatch(parallel, 0, pass, model)).rejects.toThrow('较新');
    useProjectStore.setState({ currentProjectId: 'other' });
    await expect(gate()).rejects.toThrow('原项目');
    useProjectStore.setState({ currentProjectId: 'project' });
    await expect(recordAssetVisualReviewBatch(plan, 0, pass, model)).rejects.toThrow('回合已失效');
  });
});
