import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import type { ImageGenerationPlan } from '../../application/generation/types';
import type { BatchTableNodeData } from './types';
import type { GraphReferenceItem } from '../../application/graphReferenceResolver';
const h = vi.hoisted(() => {
  const value = { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[], revision: 0, selectedNodeId: null as string | null };
  return { value, project: 'batch-test', receipt: vi.fn(), prepareVideo: vi.fn(), submitVideo: vi.fn(), submit: vi.fn(), assemble: vi.fn(), resolve: vi.fn(), externalize: vi.fn(), prepareCharacters: vi.fn(), characterRefs: [] as GraphReferenceItem[], update(id: string, patch: Record<string, unknown>) {
    value.nodes = value.nodes.map(node => node.id === id ? { ...node, data: { ...node.data, ...patch } } as CanvasNode : node); value.revision++;
  } };
});
vi.mock('@/stores/canvasStore', () => ({ useCanvasStore: { getState: () => ({ ...h.value, updateNodeData: h.update, commitGraphTransaction: (next: typeof h.value & { expectedRevision: number }) => {
  if (next.expectedRevision !== h.value.revision) return null;
  h.value.nodes = next.nodes; h.value.edges = next.edges; h.value.revision++; return h.value.revision;
} }) } }));
vi.mock('@/stores/projectStore', () => ({ useProjectStore: { getState: () => ({ currentProjectId: h.project }) } }));
vi.mock('@/features/assets/application/assetMediaStorage', () => ({ externalizeAssetMedia: h.externalize }));
vi.mock('../../application/generation/imageRequest', () => ({ assembleImageInputRequest: h.assemble }));
vi.mock('../../application/resolveActiveModelForPanel', () => ({ resolveActiveModelForPanel: h.resolve }));
vi.mock('../../application/generation', () => ({ submitNodeGeneration: h.submit }));
vi.mock('@/features/characters/application/characterGraphReferences', () => ({
  prepareCharacterReferencesForGeneration: h.prepareCharacters,
  isCharacterCard: (node: CanvasNode) => node.type === 'textAnnotationNode' && node.data.variant === 'character',
  characterGraphReferences: () => h.characterRefs,
}));
vi.mock('../../application/imageNodeResult', () => ({ resolveImageNodeResult: (id: string, nodes: CanvasNode[], edges: CanvasEdge[]) => nodes.find(node => node.type === 'exportImageNode' && edges.some(edge => edge.source === id && edge.target === node.id && edge.data?.provenance === 'generationResult')) || nodes.find(node => node.id === id && node.data.imageUrl) }));
vi.mock('@/features/channels/runtime/channelExecution', () => ({getChannelJob: h.receipt}));
vi.mock('@/features/mediakit/execution', () => ({
  resolveMediaKitTarget: (id: string, media: string) => {
    if (!id) throw new Error('缺少素材');
    const sourceId = id === 'AI-card' ? 'original' : id;
    return { anchorId: id, sourceId, original: '/' + sourceId, projectId: h.project, media };
  },
  requireMediaKitTarget: vi.fn(), prepareMediaKitJob: h.prepareVideo, submitMediaKitCanvas: h.submitVideo,
}));
import { startBatchGeneration, refreshBatchResults, retryBatchItem, stopBatchGeneration, resumeBatchGeneration, BATCH_ACTIVE_TASK_LIMIT } from './hostGeneration';
import '../../plugins/definitions';
import { pluginInputs } from '../../plugins/shared/graph';
import { mediaConversionSourceFingerprint } from '../../plugins/media-conversion/contracts';
import { sourceBatchNode } from './hostGraph';
import { normalizeBatchTableData } from './persistence';
import { batchRowReady } from './canvas-batch-table';
import { batchRowInputSignature } from './canvas-batch-references';
import { sameBatchReferenceNode } from './canvas-batch-row-equality';
const resolved = { entryId: 'custom:provider:image', modelForGateway: 'custom:provider:image', providerId: 'provider', providerLabel: 'provider', ratio: '1:1', extraParams: {}, builtinModel: null, apiKey: 'secret-do-not-persist', requiresApiKey: true, usable: true, resolvedByFallback: false, supportedRatios: ['1:1'] };
const data = () => h.value.nodes.find(node => node.id === 'table')!.data as BatchTableNodeData;
const newest = () => data().generationBatches!.at(-1)!;
const flush = async () => { await vi.waitFor(() => expect(newest().items.every(item => item.status !== 'submitting')).toBe(true)); };
let sequence = 0;
beforeEach(() => {
  h.receipt.mockReset().mockReturnValue({status:'not_found'});
  h.characterRefs = []; h.prepareCharacters.mockReset().mockResolvedValue(undefined);
  h.project = `batch-test-${sequence++}`; h.value.revision = 0;
  h.value.nodes = [
    { id: 'source', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: 'asset:original', aspectRatio: '1:1' } },
    { id: 'table', type: 'batch-table', position: { x: 0, y: 0 }, data: { modelConfig: { entryId: resolved.entryId, ratio: '1:1' }, batchTable: { operation: 'creative', concurrency: 1, rows: [{ id: 'r1', enabled: true, inputNodeIds: ['source'], prompt: 'first' }, { id: 'r2', enabled: true, inputNodeIds: ['source'], prompt: 'second' }] } } },
  ]; h.value.edges = [];
  h.externalize.mockReset().mockImplementation(async value => structuredClone(value)); h.resolve.mockReset().mockReturnValue(resolved);
  h.assemble.mockReset().mockImplementation(async (nodeData, references) => ({ resolved, gatewayPayload: { model: resolved.modelForGateway, prompt: `compiled:${nodeData.prompt}`, size: '1K', aspectRatio: '1:1', referenceImages: references.filter((ref: { imageUrl?: string }) => ref.imageUrl).map((ref: { imageUrl: string }) => ref.imageUrl) } }));
  h.submit.mockReset().mockImplementation(async (_nodeId, options: { preparedBatchImage: ImageGenerationPlan }) => {
    const id = `result:${options.preparedBatchImage.resultPatch.batchItemId}:${options.preparedBatchImage.resultPatch.batchAttempt}`;
    h.value.nodes = [...h.value.nodes, { id, type: 'exportImageNode', position: { x: 0, y: 0 }, data: { imageUrl: null, aspectRatio: '1:1', ...options.preparedBatchImage.resultPatch, isGenerating: true, generationJobId: `job:${id}` } }]; h.value.revision++;
    return { ok: true, nodeId: 'table', resultNodeIds: [id], jobIds: [`job:${id}`] };
  });
});
describe('batch snapshots and scheduling', () => {
  it.each(['enhance-video-generative', 'martencode-video', 'segment-scenes'])('retains a saved %s without submitting an image batch', async operation => {
    const saved = normalizeBatchTableData({ batchTable: { ...data().batchTable, operation } }, 'table');
    data().batchTable = saved.batchTable;
    expect(saved.batchTable.operation).toBe(operation);
    const source = sourceBatchNode(h.value.nodes[0]);
    expect(batchRowReady(saved.batchTable.rows[0], saved.batchTable, new Map([[source.id, source]]))).toBe(false);
    await expect(startBatchGeneration('table')).rejects.toThrow('仅支持单次');
    expect(h.assemble).not.toHaveBeenCalled();
    expect(data().generationBatches).toBeUndefined();
  });
  it('starts storyboard rows that have prompts but zero reference images', async () => {
    const table = data().batchTable;
    table.contentKind = 'storyboard';
    table.storyboardRows = [{
      id: 'r1', shotNumber: 1, durationSeconds: 6, plotDescription: 'hero enters', dialogue: '', characters: [], narrativeIntent: '', viewerPOV: '',
      performanceBlocking: '', shotSize: '', emotion: '', lightingAndAtmosphere: '', audioEffects: '', camera: '', motion: '', timeBeats: '',
      imageGenerationPrompt: 'cinematic hero wide', videoMotionPrompt: '', mustHave: [], optionalDetails: [], continuityOut: '', negativePrompt: '',
      assetBindings: [], status: 'idle',
    }];
    table.rows = [{ id: 'r1', enabled: true, inputNodeIds: [], textNodeIds: [], prompt: 'hero enters', cells: {} }];
    await startBatchGeneration('table', ['r1']);
    await flush();
    expect(h.submit).toHaveBeenCalledOnce();
    expect(newest().items).toHaveLength(1);
    expect(newest().items[0].inputSnapshot?.data.prompt).toContain('cinematic hero wide');
  });

  it('resolves the selected role before freezing its complete media, version and voice identity', async () => {
    h.value.nodes.push({ id: 'role', type: 'textAnnotationNode', position: { x: 0, y: 0 }, data: { variant: 'character', characterId: 'person', content: 'old card text', selectedOutfitId: 'outfit' } });
    data().batchTable.rows.forEach(row => { row.textNodeIds = ['role']; });
    h.prepareCharacters.mockImplementationOnce(async (_nodeId, _nodes, edges: CanvasEdge[]) => {
      expect(edges.filter(edge => edge.target === 'table').map(edge => edge.source)).toEqual(['source', 'role']);
      const meta = { sourceNodeId: 'role', characterId: 'person', characterRevision: 3, characterOutfitId: 'outfit', label: '角色', token: '@角色', title: '角色' };
      h.characterRefs = [
        { ...meta, kind: 'text', content: 'current role text', characterProviderVoice: { providerId: 'voice-provider', voiceId: 'voice-3' } },
        { ...meta, kind: 'image', sourceItemId: 'outfit-image', imageUrl: 'asset:role-image-v3' },
        { ...meta, kind: 'audio', sourceItemId: 'sample', audioUrl: 'asset:role-audio-v3' },
      ];
    });
    await startBatchGeneration('table'); await flush();
    const frozen = newest().items[1].inputSnapshot!;
    expect(frozen.references.filter(ref => ref.characterId).map(ref => ref.kind)).toEqual(['text', 'image', 'audio']);
    expect(frozen.references.filter(ref => ref.characterId).every(ref => ref.characterRevision === 3 && ref.characterOutfitId === 'outfit')).toBe(true);
    expect(frozen.references.find(ref => ref.kind === 'text')?.characterProviderVoice).toEqual({ providerId: 'voice-provider', voiceId: 'voice-3' });
    expect(frozen.request?.referenceImages).toEqual(['asset:original', 'asset:role-image-v3']);
    const currentSignature = () => batchRowInputSignature(data().batchTable, data().batchTable.rows[1], new Map(h.value.nodes.map(node => [node.id, sourceBatchNode(node, h.value.nodes, h.value.edges)])));
    expect(currentSignature()).toBe(frozen.signature);
    const previousRole = sourceBatchNode(h.value.nodes.find(node => node.id === 'role')!);
    h.characterRefs = h.characterRefs.map(ref => ({ ...ref, characterRevision: 4, ...(ref.kind === 'image' ? { imageUrl: 'asset:role-image-v4' } : {}) }));
    expect(currentSignature()).not.toBe(frozen.signature);
    expect(sameBatchReferenceNode(previousRole, sourceBatchNode(h.value.nodes.find(node => node.id === 'role')!))).toBe(false);
    h.update(newest().items[0].nodeId, { imageUrl: 'asset:first-result', isGenerating: false, generationJobState: 'succeeded' }); refreshBatchResults('table');
    await vi.waitFor(() => expect(h.submit).toHaveBeenCalledTimes(2)); await flush();
    expect(h.submit.mock.calls[1][1].preparedBatchImage.gatewayPayload.referenceImages).toEqual(['asset:original', 'asset:role-image-v3']);
    expect(h.prepareCharacters).toHaveBeenCalledOnce();
  });
  it('aborts the whole batch before any placeholder if character revision resolution fails', async () => {
    h.prepareCharacters.mockRejectedValueOnce(new Error('固定版本与角色当前版本不一致'));
    await expect(startBatchGeneration('table')).rejects.toThrow('固定版本');
    expect(data().generationBatches).toBeUndefined(); expect(h.submit).not.toHaveBeenCalled(); expect(h.assemble).not.toHaveBeenCalled();
  });
  it('prepares all rows before committing and leaves no partial batch on invalid input', async () => {
    h.assemble.mockImplementation(async (nodeData) => { if (nodeData.prompt === 'second') throw new Error('invalid'); return { resolved, gatewayPayload: { model: resolved.modelForGateway, prompt: 'first', size: '1K', aspectRatio: '1:1' } }; });
    await expect(startBatchGeneration('table')).rejects.toThrow('invalid');
    expect(data().generationBatches).toBeUndefined(); expect(h.value.nodes).toHaveLength(2); expect(h.submit).not.toHaveBeenCalled();
  });
  it('freezes compiled input and excludes credentials while respecting concurrency', async () => {
    await startBatchGeneration('table'); await flush(); expect(h.submit).toHaveBeenCalledOnce();
    expect(JSON.stringify(newest())).not.toContain('secret-do-not-persist');
    expect(newest().items[1].inputSnapshot).toMatchObject({ operation: 'creative', modelEntryId: resolved.entryId, request: { prompt: 'compiled:second', referenceImages: ['asset:original'] } });
    const first = newest().items[0]; data().batchTable.rows.reverse(); data().batchTable.globalPrompt = 'changed';
    h.update('source', { imageUrl: 'asset:changed' }); h.update(first.nodeId, { imageUrl: 'asset:first-result', isGenerating: false, generationJobState: 'succeeded' }); refreshBatchResults('table');
    await vi.waitFor(() => expect(h.submit).toHaveBeenCalledTimes(2)); await flush();
    expect(h.submit.mock.calls[1][1].preparedBatchImage.gatewayPayload).toMatchObject({ prompt: 'compiled:second', referenceImages: ['asset:original'] });
    expect(newest().items.find(item => item.rowId === 'r2')?.nodeId).toBe(data().batchTable.rows.find(row => row.id === 'r2')?.outputNodeId);
  });
  it('stops only waiting items, leaving submitted jobs running', async () => {
    await startBatchGeneration('table'); await flush(); stopBatchGeneration('table'); refreshBatchResults('table');
    expect(newest().items.map(item => item.status)).toEqual(['running', 'cancelled']); expect(h.submit).toHaveBeenCalledOnce();
  });
  it('restores unknown submitting items as uncertain and refuses blind retry', () => {
    data().generationBatches = [{ id: 'interrupted', projectId: h.project, sourceNodeId: 'table', mode: 'batch_image', status: 'running', createdAt: '', updatedAt: '', items: [{ id: 'lost', rowId: 'r1', nodeId: '', status: 'submitting', retryCount: 0, inputSnapshot: { data: { imageUrl: null, aspectRatio: '1:1', prompt: 'frozen' }, references: [], signature: 'frozen' } }] }];
    refreshBatchResults('table'); expect(newest().items[0]).toMatchObject({ status: 'failed', costUncertain: true });
    expect(() => retryBatchItem('table', 'interrupted', 'lost')).toThrow('结果未知'); expect(h.submit).not.toHaveBeenCalled();
  });
  it('caps batch submissions against existing canvas tasks', async () => {
    for (let index = 0; index < BATCH_ACTIVE_TASK_LIMIT; index++) h.value.nodes.push({ id: `busy${index}`, type: 'exportImageNode', position: { x: 0, y: 0 }, data: { imageUrl: null, aspectRatio: '1:1', isGenerating: true } });
    await startBatchGeneration('table'); expect(h.submit).not.toHaveBeenCalled(); expect(newest().items[0].status).toBe('waiting');
    h.update('busy0', { isGenerating: false }); resumeBatchGeneration('table'); await vi.waitFor(() => expect(h.submit).toHaveBeenCalledOnce()); await flush();
  });
  it('drops result attribution when the source batch was deleted during submit', async () => {
    let finish!: (value: unknown) => void; h.submit.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await startBatchGeneration('table'); await vi.waitFor(() => expect(h.submit).toHaveBeenCalledOnce());
    h.value.nodes = h.value.nodes.filter(node => node.id !== 'table'); finish({ ok: true, nodeId: 'table', resultNodeIds: ['late'], jobIds: ['job'] });
    await new Promise(resolve => setTimeout(resolve, 0)); expect(h.value.nodes.some(node => node.id === 'table')).toBe(false);
  });
  it('keeps generator result edges when freezing image references', async () => {
    h.value.nodes = h.value.nodes.map(node => node.id === 'source' ? { ...node, type: 'imageNode', data: { imageUrl: null, aspectRatio: '1:1' } } as CanvasNode : node);
    h.value.nodes.push({ id: 'owned-result', type: 'exportImageNode', position: { x: 100, y: 0 }, data: { imageUrl: 'asset:generated-original', aspectRatio: '1:1' } });
    h.value.edges = [{ id: 'result-edge', source: 'source', target: 'owned-result', data: { provenance: 'generationResult' } }];
    await startBatchGeneration('table', ['r1']); await flush();
    expect(newest().items[0].inputSnapshot?.request?.referenceImages).toEqual(['asset:generated-original']);
  });
  it('keeps conversion ancestry, uses the current output and rejects stale conversions', async () => {
    const conversion: CanvasNode = { id: 'conversion', type: 'media-conversion', position: { x: 100, y: 0 }, data: { pluginId: 'media-conversion', pluginNodeId: 'media-conversion' } };
    h.value.nodes.push(conversion); h.value.edges = [{ id: 'conversion-input', source: 'source', target: 'conversion' }];
    conversion.data.mediaConversion = { schemaVersion: 1, operation: 'grayscale', status: 'completed', sourceFingerprint: mediaConversionSourceFingerprint(pluginInputs('conversion', h.value.nodes, h.value.edges)[0]), resultStorageKey: 'asset:converted' };
    data().batchTable.rows[0].inputNodeIds = ['conversion'];
    await startBatchGeneration('table', ['r1']); await flush();
    expect(newest().items[0].inputSnapshot?.request?.referenceImages).toEqual(['asset:converted']);
    h.update(newest().items[0].nodeId, { isGenerating: false, generationJobState: 'succeeded', imageUrl: 'asset:complete' }); refreshBatchResults('table');
    h.update('source', { imageUrl: 'asset:changed' });
    await expect(startBatchGeneration('table', ['r1'])).rejects.toThrow('参考图数量');
    expect(h.submit).toHaveBeenCalledOnce();
  });
  it('matches retry outputs by stable item identity and attempt, never an earlier result', async () => {
    h.submit.mockImplementationOnce(async (_nodeId, options: { preparedBatchImage: ImageGenerationPlan }) => {
      h.value.nodes.push({ id: 'old-failed-result', type: 'exportImageNode', position: { x: 0, y: 0 }, data: { ...options.preparedBatchImage.resultPatch, imageUrl: null, aspectRatio: '1:1', generationError: 'provider rejected', generationJobState: 'failed' } });
      return { ok: false, nodeId: 'table', reason: 'failed', message: 'provider rejected' };
    });
    await startBatchGeneration('table', ['r1']); await flush();
    const initial = newest().items[0]; expect(initial).toMatchObject({ nodeId: 'old-failed-result', status: 'failed', costUncertain: false });
    h.update('source', { imageUrl: 'asset:changed' }); data().batchTable.rows[0].prompt = 'edited after failure';
    retryBatchItem('table', newest().id, initial.id);
    await vi.waitFor(() => expect(h.submit).toHaveBeenCalledTimes(2)); await flush();
    expect(newest().items[0]).toMatchObject({ id: initial.id, retryCount: 1, status: 'running' });
    expect(newest().items[0].nodeId).not.toBe('old-failed-result');
    expect(h.submit.mock.calls[1][1].preparedBatchImage.gatewayPayload).toMatchObject({ prompt: 'compiled:first', referenceImages: ['asset:original'] });
    h.update('old-failed-result', { imageUrl: 'asset:late-old', generationError: undefined, generationJobState: 'succeeded' }); refreshBatchResults('table');
    expect(newest().items[0].status).toBe('running');
  });
  it('reconciles an uncertain receipt that later completes without submitting again', async () => {
    await startBatchGeneration('table', ['r1']); await flush(); const resultId = newest().items[0].nodeId;
    h.update(resultId, { isGenerating: false, generationJobState: 'unknown' }); refreshBatchResults('table');
    expect(newest().items[0]).toMatchObject({ status: 'failed', costUncertain: true });
    h.update(resultId, { imageUrl: 'asset:late-result', generationJobState: 'succeeded' }); refreshBatchResults('table');
    expect(newest().items[0]).toMatchObject({ status: 'succeeded', costUncertain: false }); expect(h.submit).toHaveBeenCalledOnce();
  });
  it('rejects a removed frozen model instead of silently using the new default', async () => {
    await startBatchGeneration('table'); await flush();
    h.resolve.mockReturnValue({ ...resolved, entryId: 'other-model', resolvedByFallback: true });
    h.update(newest().items[0].nodeId, { imageUrl: 'asset:complete', isGenerating: false, generationJobState: 'succeeded' }); refreshBatchResults('table');
    await vi.waitFor(() => expect(newest().items[1].status).toBe('failed'));
    expect(newest().items[1].errorDetails).toContain('不能改用其他模型'); expect(h.submit).toHaveBeenCalledOnce();
  });
  it('keeps transport ambiguity unsafe to retry even when the browser reports only Failed to fetch', async () => {
    h.submit.mockResolvedValueOnce({ ok: false, nodeId: 'table', reason: 'failed', message: 'Failed to fetch' });
    await startBatchGeneration('table', ['r1']); await flush();
    expect(newest().items[0]).toMatchObject({ status: 'failed', costUncertain: true });
    expect(() => retryBatchItem('table', newest().id, newest().items[0].id)).toThrow('结果未知');
  });
  it('uses structured moderation evidence before allowing a frozen-input retry', async () => {
    await startBatchGeneration('table', ['r1']); await flush();
    h.update(newest().items[0].nodeId, { isGenerating: false, generationJobState: 'failed', generationError: 'Provider rejected', generationFailure: { category: 'input_moderation', retryable: false, moderation: true } });
    refreshBatchResults('table');
    expect(() => retryBatchItem('table', newest().id, newest().items[0].id)).toThrow('内容审核');
    expect(h.submit).toHaveBeenCalledOnce();
  });
  it('does not resume or let another imported project batch block a new batch', async () => {
    data().generationBatches = [{ id: 'imported', projectId: 'old-project', sourceNodeId: 'table', mode: 'batch_image', status: 'running', createdAt: '', updatedAt: '',
      items: Array.from({ length: 10 }, (_, index) => ({ id: `old-${index}`, rowId: 'r1', nodeId: '', taskId: `old-job-${index}`, status: 'running' as const, retryCount: 0 })) }];
    await startBatchGeneration('table', ['r1']); await flush();
    expect(h.submit).toHaveBeenCalledOnce();
    expect(newest().projectId).toBe(h.project);
    expect(data().generationBatches![0].items.every(item => item.taskId?.startsWith('old-job'))).toBe(true);
  });
});

describe('MediaKit batch scheduling', () => {
  it('refuses all submissions if a later row has no required audio', async () => {
    const table = data().batchTable;
    table.operation = 'lip-sync';
    table.rows.forEach(row => { row.mediaKitVideoNodeId = 'video'; });
    table.rows[0].mediaKitExtras = { audio: 'audio' };
    h.prepareVideo.mockReset().mockResolvedValue({modelId:'lip-sync',params:{}});
    h.submitVideo.mockReset();
    await expect(startBatchGeneration('table')).rejects.toThrow('配音');
    expect(data().generationBatches).toBeUndefined();
    expect(h.submitVideo).not.toHaveBeenCalled();
  });
  it('keeps an edited or deleted row from claiming a delayed receipt, and rejects project switches', async () => {
    const table = data().batchTable;
    table.operation = 'face-swap-video'; table.mediaKitCommon = {image:'face-a'};
    table.rows.forEach(row => {row.mediaKitVideoNodeId = 'original';});
    h.prepareVideo.mockReset().mockImplementation(async (modelId, _options, inputs) => ({modelId,params:{...inputs,client_token:'token'}}));
    let release!: () => void;
    h.submitVideo.mockReset().mockImplementation(async (_target, _id, _values, _extra, options) => {
      await new Promise<void>(resolve => {release = resolve;});
      options.verifySource();
      expect(options.preparedInput.params.image).toBe('/face-a');
      h.value.nodes.push({id:'frozen-result',type:'videoNode',position:{x:0,y:0},data:{...options.resultData,isGenerating:true,generationJobId:'job-a'}});
      options.onCreated('job-a','frozen-result');
      return {jobId:'job-a',nodeId:'frozen-result'};
    });
    await startBatchGeneration('table',['r1']);
    const owner = h.project, options = h.submitVideo.mock.calls[0][4];
    h.project = 'other';
    expect(() => options.verifySource()).toThrow();
    h.project = owner;
    const current = data().batchTable, saved = current.rows[0];
    current.rows = current.rows.filter(r => r.id !== saved.id);
    expect(() => options.verifySource()).toThrow();
    current.rows.push(saved);
    current.mediaKitCommon = {image:'face-new'};
    release(); await flush();
    expect(data().batchTable.rows.find(row => row.id === saved.id)?.outputNodeId).toBeUndefined();
    expect(newest().items[0].nodeId).toBe('frozen-result');
    h.update('frozen-result',{generationJobState:'unknown',isGenerating:false});
    refreshBatchResults('table');
    expect(() => retryBatchItem('table',newest().id,newest().items[0].id)).toThrow('结果未知');
    current.mediaKitCommon = {image:'face-a'};
    await expect(startBatchGeneration('table',['r1'])).rejects.toThrow('尚未确认');
    expect(h.submitVideo).toHaveBeenCalledOnce();
  });
  it.each(['erase-video-subtitle', 'erase-video-subtitle-pro', 'matte-greenscreen-video', 'matte-portrait-video', 'face-swap-video', 'lip-sync'] as const)('submits %s with frozen originals and correlates video receipts', async operation => {
    const table = data().batchTable;
    table.operation = operation;
    table.mediaKitCommon = { image: 'face', audio: 'voice' };
    table.rows.forEach(row => { row.mediaKitVideoNodeId = 'same-video'; });
    h.prepareVideo.mockReset().mockImplementation(async (id, _options, inputs) => ({ modelId: id, params: { ...inputs, client_token: crypto.randomUUID() } }));
    h.submitVideo.mockReset().mockImplementation(async (_target, _id, _values, _extras, options) => {
      const id = String(options.resultData.batchItemId) + '-' + options.resultData.batchAttempt;
      options.verifySource();
      h.value.nodes.push({ id, type: 'videoNode', position: { x: 0, y: 0 }, data: { ...options.resultData, generationJobId: 'job-' + id, isGenerating: true } });
      await options.onCreated('job-' + id, id);
      return { nodeId: id, jobId: 'job-' + id };
    });
    await startBatchGeneration('table'); await flush();
    expect(h.prepareVideo).toHaveBeenCalledTimes(2);
    expect(h.submitVideo.mock.calls[0][1]).toBe(operation);
    const params = h.submitVideo.mock.calls[0][4].preparedInput.params;
    expect(params).toMatchObject({source: '/same-video', ...(operation === 'face-swap-video' ? {image:'/face'} : operation === 'lip-sync' ? {audio:'/voice'} : {})});
    data().batchTable.rows.reverse();
    const first = newest().items[0];
    h.receipt.mockReturnValue({status:'recoverable_wait',resumable:true,external_task_id:'upstream',error:'等待本地下载'});
    h.update(first.nodeId,{generationJobState:'recoverable_wait',generationError:'等待本地下载',isGenerating:false});
    refreshBatchResults('table');
    expect(newest().items[0].costUncertain).toBe(true);
    expect(() => retryBatchItem('table',newest().id,first.id)).toThrow();
    await expect(startBatchGeneration('table',[first.rowId])).rejects.toThrow();
    h.receipt.mockImplementation(id => id === first.taskId ? {status:'failed',resumable:false,error:'处理失败'} : {status:'not_found'});
    h.update(first.nodeId, {generationJobState: 'failed', generationError: '处理失败', isGenerating: false});
    stopBatchGeneration('table'); refreshBatchResults('table');
    expect(newest().items.map(item => item.status)).toEqual(['failed','cancelled']);
    retryBatchItem('table', newest().id, first.id); await flush();
    expect(h.submitVideo.mock.calls[1][4].preparedInput.params.client_token).not.toBe(params.client_token);
    h.receipt.mockReturnValue({status:'succeeded'});
    const retry = newest().items[0];
    h.update(retry.nodeId, {generationJobState:'succeeded', localVideoUrl:'/output.mov', isGenerating:false});
    refreshBatchResults('table'); expect(newest().items[0].status).toBe('succeeded');
  });
});

describe('reviewed video receipt boundaries', () => {
  async function submitFirst() {
    const table = data().batchTable;
    table.operation = 'lip-sync'; table.mediaKitCommon = {audio:'voice'};
    table.rows.forEach(row => { row.mediaKitVideoNodeId = 'AI-card'; });
    h.prepareVideo.mockReset().mockImplementation(async (modelId, values, inputs) => ({modelId,params:{...values,...inputs,client_token:crypto.randomUUID()}}));
    h.submitVideo.mockReset().mockImplementation(async (_target,_tool,_values,_extras,options) => {
      const nodeId = options.resultData.batchItemId, jobId = 'job-'+nodeId;
      h.value.nodes.push({id:nodeId,type:'videoNode',position:{x:0,y:0},data:{...options.resultData,isGenerating:true,generationJobId:jobId}});
      await options.onCreated(jobId,nodeId);
      return {jobId,nodeId};
    });
    await startBatchGeneration('table',['r1']); await flush();
    return newest().items[0];
  }
  it('blocks equivalent effective settings and the result owner after changing entry points', async () => {
    const item = await submitFirst();
    h.update(item.nodeId,{isGenerating:false,generationJobState:'unknown'}); refreshBatchResults('table');
    data().batchTable.rows[0].mediaKitVideoNodeId='original';
    data().batchTable.mediaKitValues={enable_video_loop:false};
    await expect(startBatchGeneration('table',['r1'])).rejects.toThrow('尚未确认');
    expect(h.submitVideo).toHaveBeenCalledOnce();
  });
  it('retains unresolved receipts beyond the completed batch history limit',async () => {
    const item = await submitFirst(), old = newest();
    h.update(item.nodeId,{isGenerating:false,generationJobState:'unknown'}); refreshBatchResults('table');
    data().generationBatches!.push(...Array.from({length:20},(_,i)=>({...old,id:'done-'+i,status:'completed' as const,items:[]})));
    await startBatchGeneration('table',['r2']); await flush();
    expect(data().generationBatches!.some(b=>b.id===old.id)).toBe(true);
  });
  it('distinguishes publishing from local publication failure and safely releases the slot',async () => {
    const item = await submitFirst();
    h.receipt.mockReturnValue({status:'succeeded'});
    refreshBatchResults('table'); expect(newest().items[0].status).toBe('running');
    h.update(item.nodeId,{isGenerating:false,generationError:'本地写入失败'});
    refreshBatchResults('table');
    expect(newest().items[0]).toMatchObject({status:'failed',taskId:item.taskId,costUncertain:true,errorDetails:expect.stringContaining('本地写入失败')});
    expect(()=>retryBatchItem('table',newest().id,item.id)).toThrow();
  });
  it('tracks an active job by saved receipt after deleting the output, including its terminal result',async () => {
    const item = await submitFirst();
    h.value.nodes=h.value.nodes.filter(n=>n.id!==item.nodeId);
    h.receipt.mockReturnValue({status:'running'}); refreshBatchResults('table');
    expect(newest().items[0]).toMatchObject({status:'running',taskId:item.taskId,errorDetails:expect.stringContaining('结果节点')});
    h.receipt.mockReturnValue({status:'succeeded'}); refreshBatchResults('table');
    expect(newest().items[0]).toMatchObject({status:'succeeded',errorDetails:expect.stringContaining('结果节点')});
    expect(h.submitVideo).toHaveBeenCalledOnce();
  });
});
