// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { useCanvasGenerationPolling } from '@/features/canvas/hooks/useCanvasGenerationPolling';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const native = vi.hoisted(() => ({ invoke: vi.fn(), create: vi.fn(), read: vi.fn(), update: vi.fn(), video: vi.fn(), image: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke: native.invoke }));
vi.mock('@/commands/ai', async original => ({ ...await original<typeof import('@/commands/ai')>(), createGenerationJob: native.create, getGenerationJobRecord: native.read, updateGenerationJob: native.update }));
vi.mock('@/commands/image', async original => ({ ...await original<typeof import('@/commands/image')>(), persistVideoSource: native.video, prepareNodeImageSourceWithHeaders: native.image }));
import { submitChannelJob, waitForChannelJob, recoverChannelJob, getChannelJobAsync, getChannelJob } from '@/features/channels/runtime/channelExecution';
import { mediaKitProfile } from './catalog';
import { MEDIAKIT_CREDENTIAL_TOKEN } from './credential';
import type { JobInput } from '@/features/channels/runtime/types';

beforeEach(() => {
  vi.clearAllMocks();
  native.create.mockResolvedValue({}); native.update.mockResolvedValue({});
  native.video.mockResolvedValue('C:/app/videos/result.mov'); native.image.mockResolvedValue({ imagePath: 'C:/app/images/result.png' });
});
const input = (modelId: string): JobInput => ({ jobId: '', channelId: 'volcengine-mediakit', modelId, operation: 'video.generate',
  prompt: '', params: { video_url: 'C:/app/videos/原片.mov', client_token: crypto.randomUUID(), format: 'MOV' }, refs: [], count: 1 });
describe('MediaKit desktop channel lifecycle', () => {
  it('binds a durable consumer before submit and materializes the accepted result', async () => {
    let bound = false;
    native.invoke.mockImplementation(async command => {
      expect(bound).toBe(true);
      expect(native.create).toHaveBeenCalledOnce();
      return command === 'mediakit_execute' ? { success: true, task_id: 'cloud-accepted' }
        : { status: 'completed', video_url: 'https://out.test/result.mov' };
    });
    const id = await submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), 'test-credential', undefined,
      { adapter: 'mediakit-cli', onCreated: () => { bound = true; } });
    const job = await waitForChannelJob(id);
    expect(job).toMatchObject({ status: 'succeeded', external_task_id: 'cloud-accepted', results: [{ kind: 'video', source: 'C:/app/videos/result.mov' }] });
    expect(native.create.mock.calls[0][0].pollDescriptor.adapter).toBe('mediakit-cli');
    expect(JSON.stringify(native.create.mock.calls)).not.toContain('test-credential');
    expect(native.invoke.mock.calls.filter(call => call[0] === 'mediakit_execute')).toHaveLength(1);
  });
  it('keeps an ambiguous submission unknown and never replays it', async () => {
    native.invoke.mockRejectedValue(new Error('connection closed before receipt'));
    const id = await submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), 'test-credential', undefined, { adapter: 'mediakit-cli' });
    expect(await waitForChannelJob(id)).toMatchObject({ status: 'unknown', resumable: false });
    expect(getChannelJob(id).external_task_id).toBeUndefined();
    expect(native.invoke).toHaveBeenCalledOnce();
  });
  it('does not invoke CLI after consumer binding fails', async () => {
    await expect(submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), 'test-credential', undefined,
      { adapter: 'mediakit-cli', onCreated: () => { throw new Error('project changed'); } })).rejects.toThrow('project changed');
    expect(native.invoke).not.toHaveBeenCalled();
  });
  it('uses the dedicated MediaKit vault reference by default', async () => {
    native.invoke.mockResolvedValue({ success: false, error: { message: 'test stop' } });
    const id = await submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), undefined, undefined, { adapter: 'mediakit-cli' });
    await waitForChannelJob(id);
    expect(native.invoke).toHaveBeenCalledWith('mediakit_execute', expect.objectContaining({ credentialToken: MEDIAKIT_CREDENTIAL_TOKEN }));
    expect(JSON.stringify(native.create.mock.calls)).not.toContain(MEDIAKIT_CREDENTIAL_TOKEN);
  });
});

import { resolveMediaKitTarget, submitMediaKitCanvas } from './execution';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';

it.each(['image', 'video'] as const)('submits the selected historical %s through its generator without changing version', async media => {
  const projectId = 'generator-selection';
  useProjectStore.setState({ currentProjectId: projectId, currentProject: { id: projectId } as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>,
    saveCurrentProject: vi.fn(), waitForProjectPersistence: vi.fn() });
  const canvas = useCanvasStore.getState();
  canvas.setCanvasData([], []);
  const image = media === 'image';
  const generator = canvas.addNode(image ? CANVAS_NODE_TYPES.imageEdit : CANVAS_NODE_TYPES.aiVideo, { x: 0, y: 0 });
  const results = ['old', 'latest'].map(version => {
    const node = canvas.addNode(image ? CANVAS_NODE_TYPES.exportImage : CANVAS_NODE_TYPES.video, { x: 100, y: 0 },
      image ? { imageUrl: version + '.png' } : { localVideoUrl: version + '.mp4' });
    canvas.addEdge(generator, node, { provenance: 'generationResult' });
    return node;
  });
  canvas.updateNodeData(generator, { [image ? 'imageVersionSelection' : 'videoVersionSelection']: { resultId: results[0], latestResultId: results[1] } });
  const target = resolveMediaKitTarget(generator, media);
  expect(target.sourceId).toBe(results[0]);
  const tool = image ? 'enhance-image' : 'matte-portrait-video';
  native.invoke.mockResolvedValue({ success: false, error: { message: 'test stop' } });
  const { jobId, nodeId } = await submitMediaKitCanvas(target, tool, {}, {}, { preparedInput: input(tool) });
  await waitForChannelJob(jobId);
  expect(native.invoke.mock.calls.map(([command]) => command)).toEqual(['mediakit_execute']);
  expect(resolveMediaKitTarget(generator, media)).toEqual(target);
  expect(useCanvasStore.getState().selectedNodeId).toBe(generator);
  expect(useCanvasStore.getState().edges).toContainEqual(expect.objectContaining({ source: results[0], target: nodeId }));
});

it('keeps an explicitly supplied batch table as result owner and the video as original', async () => {
  const projectId = 'batch-binding';
  useProjectStore.setState({ currentProjectId: projectId, currentProject: { id: projectId } as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>,
    saveCurrentProject: vi.fn(), waitForProjectPersistence: vi.fn() });
  const canvas = useCanvasStore.getState();
  canvas.setCanvasData([], []);
  const source = canvas.addNode(CANVAS_NODE_TYPES.video, { x: 0, y: 0 }, { localVideoUrl: 'source.mp4' });
  const table = canvas.addNode(CANVAS_NODE_TYPES.batchTable, { x: 400, y: 0 });
  const tool = 'matte-portrait-video';
  native.invoke.mockResolvedValue({ success: false, error: { message: 'fixture stop' } });
  const { jobId, nodeId } = await submitMediaKitCanvas(resolveMediaKitTarget(source, 'video'), tool, {}, {}, {
    resultAnchorId: table, resultData: { batchItemId: 'item' }, preparedInput: input(tool),
  });
  await waitForChannelJob(jobId);
  const state = useCanvasStore.getState();
  expect(state.edges).toContainEqual(expect.objectContaining({ source: table, target: nodeId }));
  expect(state.nodes.find(node => node.id === nodeId)?.data.mediaKitSourceNodeId).toBe(source);
  expect(state.selectedNodeId).toBe(table);
});

it.each(['disk', 'deleted', 'switched', 'rebound', 'consumer'])('withholds payment when binding fails during persistence: %s', async reason => {
  const projectId = 'binding-test';
  const pending = Promise.withResolvers<void>();
  const wait = vi.fn(() => pending.promise);
  useProjectStore.setState({ currentProjectId: projectId, currentProject: { id: projectId } as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>, saveCurrentProject: vi.fn(), waitForProjectPersistence: wait });
  useCanvasStore.getState().setCanvasData([], []);
  const source = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.video, { x: 0, y: 0 }, { videoUrl: 'C:/app/video.mp4' });
  let owned = true;
  const promise = submitMediaKitCanvas(resolveMediaKitTarget(source, 'video'), 'matte-portrait-video', {}, {}, {
    preparedInput: input('matte-portrait-video'), verifySource: () => { if (!owned) throw new Error('consumer changed'); },
  });
  await vi.waitFor(() => expect(wait).toHaveBeenCalledWith(projectId));
  expect(native.invoke).not.toHaveBeenCalled();
  const state = useCanvasStore.getState();
  const result = state.nodes.find(node => node.id !== source)!;
  if (reason === 'deleted') useCanvasStore.setState({ nodes: [state.nodes.find(node => node.id === source)!] });
  if (reason === 'switched') useProjectStore.setState({ currentProjectId: 'other' });
  if (reason === 'rebound') state.updateNodeData(result.id, { generationJobId: 'other' });
  if (reason === 'consumer') owned = false;
  if (reason === 'disk') pending.reject(new Error('save failed'));
  else pending.resolve();
  await expect(promise).rejects.toThrow();
  expect(native.invoke).not.toHaveBeenCalled();
});

it('refreshes an accepted task URL after a failed download without submitting again', async () => {
  native.invoke.mockResolvedValueOnce({ success: true, task_id: 'accepted' })
    .mockResolvedValueOnce({ status: 'completed', video_url: 'https://cdn.test/expired.mov' })
    .mockResolvedValueOnce({ status: 'completed', video_url: 'https://cdn.test/fresh.mov' });
  native.video.mockRejectedValueOnce(new Error('download interrupted'));
  const id = await submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), undefined, undefined, { adapter: 'mediakit-cli' });
  expect((await waitForChannelJob(id)).status).toBe('recoverable_wait');
  await recoverChannelJob(id);
  expect((await waitForChannelJob(id)).status).toBe('succeeded');
  expect(native.invoke.mock.calls.map(call => call[0])).toEqual(['mediakit_execute', 'mediakit_query', 'mediakit_query']);
  expect(native.video.mock.calls.at(-1)?.[0]).toBe('https://cdn.test/fresh.mov');
});

it('keeps the saved synchronous image URL on download recovery', async () => {
  native.invoke.mockResolvedValue({ success: true, image_url: 'https://cdn.test/image.png' });
  native.image.mockRejectedValueOnce(new Error('interrupted'));
  const id = await submitChannelJob(mediaKitProfile('enhance-image'), { ...input('enhance-image'), operation: 'image.edit' }, undefined, undefined, { adapter: 'mediakit-cli' });
  expect((await waitForChannelJob(id)).status).toBe('recoverable_wait');
  await recoverChannelJob(id);
  expect((await waitForChannelJob(id)).status).toBe('succeeded');
  expect(native.invoke.mock.calls.map(call => call[0])).toEqual(['mediakit_execute']);
  expect(native.image.mock.calls.map(call => call[0])).toEqual(['https://cdn.test/image.png', 'https://cdn.test/image.png']);
});

it('checks consumer ownership after the final asynchronous job write', async () => {
  let current = true;
  native.update.mockImplementation(async request => { if (request.status === 'submitting') current = false; });
  const id = await submitChannelJob(mediaKitProfile('matte-portrait-video'), input('matte-portrait-video'), undefined, undefined, {
    adapter: 'mediakit-cli', beforeSubmit() { if (!current) throw new Error('ownership lost'); },
  });
  expect(await waitForChannelJob(id)).toMatchObject({ status: 'failed', error: 'ownership lost' });
  expect(native.invoke).not.toHaveBeenCalled();
});

it('keeps an uncertain recap unknown across explicit recovery without reissuing either stage', async () => {
  const writes: Record<string, unknown>[] = [];
  native.update.mockImplementation(async request => { writes.push(structuredClone(request)); });
  native.invoke.mockResolvedValueOnce({ success: true, task_id: 'script-receipt' })
    .mockResolvedValueOnce({ status: 'completed', drama_script_task_id: 'business-script' })
    .mockRejectedValueOnce(new Error('receipt lost'));
  const id = await submitChannelJob(mediaKitProfile('drama-recap'), input('drama-recap'), undefined, undefined, { adapter: 'mediakit-cli' });
  const unknown = { status: 'unknown', resumable: false, external_task_id: 'script-receipt', error: expect.stringContaining('business-script') };
  expect(await waitForChannelJob(id)).toMatchObject(unknown);
  await recoverChannelJob(id);
  expect(await waitForChannelJob(id)).toMatchObject(unknown);
  expect(writes.at(-1)).toMatchObject({ pollDescriptor: { submit: { stage: 'recap-submitting', drama_script_task_id: 'business-script', script_task_id: 'script-receipt' } } });
  expect(native.invoke.mock.calls.map(([command, args]) => [command, args.tool])).toEqual([
    ['mediakit_execute', 'drama-script'], ['mediakit_query', undefined], ['mediakit_execute', 'drama-recap'],
  ]);
});

it('retires an interrupted queued disk job through restored canvas polling and allows a fresh submission', async () => {
  const projectId = 'restored-project', jobId = 'custom-local-channel-job-interrupted';
  const tool = 'matte-portrait-video';
  const durableInput = input(tool);
  native.read.mockResolvedValue({ job_id: jobId, status: 'queued', phase: 'prepare', resumable: false,
    poll_descriptor: { version: 2, adapter: 'mediakit-cli', profile: mediaKitProfile(tool), input: durableInput, submit: {} } });
  const pending = Promise.withResolvers<void>();
  useProjectStore.setState({ currentProjectId: projectId, currentProject: { id: projectId } as NonNullable<ReturnType<typeof useProjectStore.getState>['currentProject']>,
    saveCurrentProject: vi.fn(), waitForProjectPersistence: () => pending.promise });
  useCanvasStore.getState().setCanvasData([], []);
  const canvas = useCanvasStore.getState();
  const source = canvas.addNode(CANVAS_NODE_TYPES.video, { x: 0, y: 0 }, { videoUrl: 'C:/app/video.mp4' });
  const result = canvas.addNode(CANVAS_NODE_TYPES.video, { x: 400, y: 0 }, {
    generationJobId: jobId, generationProviderId: 'volcengine-mediakit', isGenerating: true, generationJobState: 'queued',
    mediaKitSourceNodeId: source, mediaKitTool: tool,
  });
  canvas.addEdge(source, result);
  const keys = {};
  const hook = renderHook(() => useCanvasGenerationPolling(useCanvasStore(state => state.nodes), keys));
  try {
    await waitFor(() => expect(useCanvasStore.getState().nodes.find(node => node.id === result)?.data).toMatchObject({
      isGenerating: false, generationJobState: 'failed', generationError: expect.stringContaining('提交前中断'),
    }));
    expect(native.read).toHaveBeenCalledWith(jobId);
    expect(native.update).toHaveBeenCalledWith(expect.objectContaining({ jobId, status: 'failed', resumable: false }));
    expect(native.invoke).not.toHaveBeenCalled();
  } finally { hook.unmount(); }

  const submission = submitMediaKitCanvas(resolveMediaKitTarget(source, 'video'), tool, {}, {}, { preparedInput: durableInput });
  await vi.waitFor(() => expect(useCanvasStore.getState().nodes).toHaveLength(3));
  const liveId = native.create.mock.calls[0][0].jobId;
  expect(await getChannelJobAsync(liveId)).toMatchObject({ status: 'queued' });
  expect(native.read).toHaveBeenCalledTimes(1);
  expect(native.invoke).not.toHaveBeenCalled();
  native.invoke.mockResolvedValue({ success: false, error: { message: 'mock completion' } });
  pending.resolve();
  await submission;
  await waitForChannelJob(liveId);
  expect(native.invoke.mock.calls.map(call => call[0])).toEqual(['mediakit_execute']);
});
