import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useProjectStore } from '@/stores/projectStore';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import type { GenerateImagePayload, GenerateVideoPayload } from '../ports';
import { submitNodeGeneration, previewNodeGenerationRequest, cancelNodeGeneration, retryGenerationWithHostedReference } from './index';
import { showErrorDialog } from '../errorDialog';
import { ReferenceNeedsPublicUrlError } from '@/features/channels/domain/referenceErrors';
import legacyAssemblers from './__fixtures__/legacyNodeAssemblers.json';
import { stripTypeScriptTypes } from 'node:module';
import { t } from 'i18next';
import { isImageEditNode, isAiVideoNode } from '../../domain/canvasNodes';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { collectInputReferences, buildReferenceContextPrompt, normalizeReferenceTokensForSubmission } from '../graphReferenceResolver';
import { getImageModel, resolveImageModelResolution } from '../../models';
import { getLocalDateStamp, resolveNextGeneratedMediaSequence } from '../generatedMediaNaming';
import { normalizeImageRequestGeometry } from '../imageRequestGeometry';
import { appendGenerationParameterConstraints } from '../generationPromptConstraints';
import { DEFAULT_VIDEO_INPUT_SCHEMA, normalizeVideoInputSchema, getVideoReferenceOverflow } from '../videoInputSchema';
import type * as CanvasServices from '../canvasServices';
import type * as ImageVariantUtilities from './imageVariants';
import type * as GenerationDiagnostics from '../generationErrorReport';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { listModelModes } from '@/features/channels/application/modelModes';
import { openAIStandardProfile } from '@/features/channels/presets/openai';
import type * as ChannelExecution from '@/features/channels/runtime/channelExecution';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import * as assetMedia from '@/features/assets/application/assetMediaStorage';
import { prepareLocalPanoramaSource } from '../panoramaNormalize';
import { useNodeSkillSelections } from '../nodeSkillRunner';
import * as skillsFs from '@/commands/skillsFs';
import { assembleTextRequest } from './textGeneration';

/** Original callbacks captured before the component cutover; execute behavior, not source wiring assertions. */
function captureNodeAssembler(file: keyof typeof legacyAssemblers, environment: Record<string, unknown>) {
  const compiled = stripTypeScriptTypes(`const assemble = ${legacyAssemblers[file].callback};`);
  const run = new Function(...Object.keys(environment), `${compiled}\nreturn assemble();`);
  return run(...Object.values(environment));
}

class ProviderFailure extends Error {
  constructor(message: string, readonly cause: unknown) {
    super(message);
  }
}

const mocks = vi.hoisted(() => ({
  prepareCharacters: vi.fn(),
  image: vi.fn(), video: vi.fn(), stream: vi.fn(), text: vi.fn(), imageModel: vi.fn(), videoCatalog: vi.fn(), chatCatalog: vi.fn(), channelSubmit: vi.fn(), channelPoll: vi.fn(), hostUpload: vi.fn(), diagnostics: vi.fn(),
}));
vi.mock('@/features/characters/application/characterGraphReferences', async original => ({
  ...await original<typeof import('@/features/characters/application/characterGraphReferences')>(),
  prepareCharacterReferencesForGeneration: mocks.prepareCharacters,
}));
vi.mock('../canvasServices', async importOriginal => {
  const original = await importOriginal<typeof CanvasServices>();
  return { ...original,
    canvasAiGateway: { ...original.canvasAiGateway, submitGenerateImageJob: mocks.image },
    canvasVideoGateway: { ...original.canvasVideoGateway, submitGenerateVideoJob: mocks.video },
    buildImageGenerationDebugPreview: async (payload: GenerateImagePayload) => ({ gatewayRequest: payload, route: 'test', providerRequest: payload }),
    buildVideoGenerationDebugPreview: async (payload: GenerateVideoPayload) => ({ gatewayRequest: payload, route: 'test', providerRequest: payload }),
  };
});
vi.mock('../resolveActiveModelForPanel', () => ({ resolveActiveModelForPanel: mocks.imageModel }));
vi.mock('../generationErrorReport', async original => ({ ...await original<typeof GenerationDiagnostics>(), getRuntimeDiagnostics: mocks.diagnostics }));
vi.mock('../videoModelCatalog', async (importOriginal) => ({ ...await importOriginal<typeof import('../videoModelCatalog')>(), buildVideoModelCatalog: mocks.videoCatalog, resolveVideoModelConfig: (_catalog: unknown, config: unknown) => config }));
vi.mock('../chatModelCatalog', () => ({ buildChatModelCatalog: mocks.chatCatalog }));
vi.mock('../errorDialog', () => ({ resolveErrorContent: (error: unknown) => ({message: error instanceof Error ? error.message : String(error)}), showErrorDialog: vi.fn() }));
vi.mock('@/features/channels/runtime/channelChat', () => ({
  buildCustomChatCompletionRequestDebugPreview: (_id: string, payload: unknown) => payload,
  streamCustomChatCompletion: mocks.stream,
  submitCustomChatCompletion: mocks.text,
}));
vi.mock('./imageVariants', async original => ({ ...await original<typeof ImageVariantUtilities>(), generateGridImageDataUrl: () => 'data:image/png;base64,GRID' }));
vi.mock('../panoramaNormalize', () => ({ createWhite2x1DataUrl: () => 'data:image/png;base64,WHITE', selectPanoramaRequestRatio: () => '2:1', prepareLocalPanoramaSource: vi.fn(async () => ({imageUrl: '/panorama.png', aspectRatio: '2:1'})) }));
vi.mock('@/features/channels/runtime/channelExecution', async (importOriginal) => ({
  ...await importOriginal<typeof ChannelExecution>(), submitChannelJob: mocks.channelSubmit, getChannelJobAsync: mocks.channelPoll,
}));
vi.mock('../imageHosting', () => ({ uploadImageToConfiguredHost: mocks.hostUpload }));

function source(type: typeof CANVAS_NODE_TYPES[keyof typeof CANVAS_NODE_TYPES], data = {}) {
  return useCanvasStore.getState().addNode(type, { x: -10000, y: -10000 }, data);
}

const videoModelConfig = { entryId: 'custom:test:video', resolution: '1280x720', duration: '5', aspectRatio: '16:9' };
const imageModelConfig = { entryId: 'custom:test:image', ratio: '16:9' };

function useNativeProfile(profile: ChannelProfileV2) {
  useChannelStore.setState({ channels: [{ origin: 'native', profile, migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
}

function configureNativeImageCount(count?: number) {
  const id = 'custom:openai-standard:gpt-image-2';
  mocks.imageModel.mockReturnValue({ ...mocks.imageModel(), entryId: id, modelForGateway: id,
    providerId: 'openai-standard', extraParams: count === undefined ? {} : { n: count } });
}

async function submitSuccessfully(...args: Parameters<typeof submitNodeGeneration>) {
  const result = await submitNodeGeneration(...args);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result;
}

async function checkNativeImageBatch(id: string, expected: number, requested?: number) {
  const options = requested === undefined ? undefined : { count: requested };
  const preview = await previewNodeGenerationRequest(id, options);
  const result = await submitSuccessfully(id, options);
  const params = { extraParams: { n: expected } };
  expect(result.resultNodeIds).toHaveLength(expected);
  expect(mocks.image).toHaveBeenCalledOnce();
  expect(mocks.image.mock.calls[0][0]).toMatchObject(params);
  expect(preview).toMatchObject({ gatewayRequest: params });
  return result;
}

function liveNode(id: string) {
  return useCanvasStore.getState().nodes.find(node => node.id === id);
}

function createCharacterImageSlot(prompt: string, previous: { imageUrl?: string; sourcePrompt?: string } = {}) {
  const groupId = source(CANVAS_NODE_TYPES.group, { label: '角色组', containerKind: 'character-group' });
  const slotId = source(CANVAS_NODE_TYPES.imageEdit, {
    displayName: '林雾 · 形象', prompt, assetType: 'character', containerSlot: 'image', ...previous,
  });
  useCanvasStore.setState(state => ({
    nodes: state.nodes.map(node => node.id === slotId ? { ...node, parentId: groupId, extent: 'parent' as const } : node),
  }));
  return { groupId, slotId };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prepareCharacters.mockReset().mockResolvedValue(undefined);
  useProjectStore.setState({ currentProjectId: null });
  mocks.diagnostics.mockReset().mockResolvedValue({});
  useCanvasStore.setState({ nodes: [], edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] }, dragHistorySnapshot: null });
  useSettingsStore.setState({ appendParameterConstraintsToPrompt: false, enableAiTextStreaming: true });
  useChannelStore.setState({ channels: [] });
  mocks.image.mockResolvedValue('image-job');
  mocks.video.mockResolvedValue('video-job');
  mocks.channelSubmit.mockResolvedValue('custom-local-channel-job-audio');
  mocks.channelPoll.mockResolvedValue({ job_id: 'custom-local-channel-job-audio', media_type: 'audio', status: 'succeeded',
    results: [{ kind: 'audio', source: '/first.wav' }, { kind: 'audio', source: '/second.wav' }, { kind: 'text', source: 'Transcript' }] });
  mocks.imageModel.mockReturnValue({ entryId: 'custom:test:image', modelForGateway: 'custom:test:image', providerId: 'test', providerLabel: 'Test', ratio: '16:9', builtinModel: null, apiKey: 'key', requiresApiKey: true, usable: true, resolvedByFallback: false, extraParams: { resolutionType: '2K' }, supportedRatios: ['16:9', '1:1'] });
  mocks.videoCatalog.mockReturnValue([{ id: 'custom:test:video', modelId: 'video', providerId: 'test', usable: true, inputSchema: { images: { enabled: true, min: 0, max: 9 }, video: { enabled: true, min: 0, max: 3 }, audio: { enabled: true, min: 0, max: 3 } } }]);
  mocks.chatCatalog.mockReturnValue([{ id: 'custom:test:text', providerId: 'test', providerLabel: 'Test', modelId: 'text', modelLabel: 'Text', supportsMultimodal: true, usable: true }]);
});

describe('render-independent canvas generation', () => {
  it('submits the frozen batch request without replacing its character revision with the live library', async () => {
    const id = source(CANVAS_NODE_TYPES.batchTable);
    mocks.prepareCharacters.mockRejectedValueOnce(new Error('Live role revision changed'));
    const gatewayPayload = { model: 'custom:test:image', prompt: 'Frozen character revision 3', size: '1K', aspectRatio: '1:1', referenceImages: ['asset:outfit-v3'] };
    const result = await submitNodeGeneration(id, { preparedBatchImage: {
      resolved: mocks.imageModel(), sourceType: 'imageEdit', resultType: CANVAS_NODE_TYPES.exportImage,
      resultPatch: { batchSourceNodeId: id, batchRowId: 'stable-row' }, gatewayPayload,
    } });
    expect(result.ok).toBe(true);
    expect(mocks.prepareCharacters).not.toHaveBeenCalled();
    expect(mocks.image).toHaveBeenCalledWith(expect.objectContaining(gatewayPayload));
  });
  it('refuses disabled generation and tool sources before allocating results or contacting providers', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, { enabled: false, prompt: 'Do not submit' });
    const before = useCanvasStore.getState();
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, nodeId: id, reason: 'disabled' });
    expect(await submitNodeGeneration(id, { tool: { id: 'crop' } })).toMatchObject({ ok: false, reason: 'disabled' });
    expect(useCanvasStore.getState().nodes).toBe(before.nodes);
    expect(useCanvasStore.getState().edges).toBe(before.edges);
    expect(mocks.image).not.toHaveBeenCalled();
    expect(mocks.video).not.toHaveBeenCalled();
    expect(mocks.channelSubmit).not.toHaveBeenCalled();
  });
  it('submits an off-screen image batch without mounting a component and connects three results', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'A crane @[skill:obsolete] at sunset', modelConfig: { ...imageModelConfig } });
    const result = await submitSuccessfully(id, {count: 3});
    expect(result.resultNodeIds).toHaveLength(3);
    expect(mocks.image).toHaveBeenCalledTimes(3);
    expect(mocks.text).not.toHaveBeenCalled();
    const state = useCanvasStore.getState();
    expect(state.edges.filter(edge => edge.source === id).map(edge => edge.target)).toEqual(result.resultNodeIds);
    const results = state.nodes.filter(node => result.resultNodeIds.includes(node.id));
    expect(results.map(node => node.data.batchIndex)).toEqual([0, 1, 2]);
    expect(new Set(results.map(node => node.data.batchId)).size).toBe(1);
    expect(results.every(node => node.data.batchTotal === 3 && node.data.generationJobId === 'image-job')).toBe(true);
    expect(mocks.image.mock.calls[0][0]).toEqual({ prompt: 'A crane at sunset', model: 'custom:test:image', size: '2K', aspectRatio: '16:9', referenceImages: [], extraParams: {resolutionType: '2K'} });
  });
  it('submits one native-count job and connects an indexed placeholder for every requested output', async () => {
    useNativeProfile(openAIStandardProfile);
    configureNativeImageCount(2);
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'A crane', modelConfig: { entryId: 'custom:openai-standard:gpt-image-2', ratio: '1:1' } });
    const result = await checkNativeImageBatch(id, 3, 3);
    expect(result.jobIds).toEqual(['image-job']);
    const nodes = useCanvasStore.getState().nodes.filter((node) => result.resultNodeIds.includes(node.id));
    expect(nodes.map((node) => node.data.batchIndex)).toEqual([0, 1, 2]);
    expect(nodes.every((node) => node.data.generationJobId === 'image-job')).toBe(true);
  });
  it.each([{ configured: 2, expected: 2 }, { configured: undefined, expected: 3 }])('uses native configured/default count $expected when no outer count is supplied', async ({ configured, expected }) => {
    const profile = { ...openAIStandardProfile, models: openAIStandardProfile.models.map((model) => ({ ...model,
      params: model.params.map((param) => param.key === 'n' ? { ...param, default: 3 } : param) })) };
    useNativeProfile(profile);
    configureNativeImageCount(configured);
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'A crane' });
    await checkNativeImageBatch(id, expected);
  });
  it('uses the actual legacy route for native batching when edit and generate map count differently', async () => {
    const profile = structuredClone(openAIStandardProfile);
    profile.operations['image.edit']!.template = { model: '{{model}}', prompt: '{{prompt}}', image: '{{image}}' };
    useNativeProfile(profile);
    configureNativeImageCount(2);
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'A crane' });
    await checkNativeImageBatch(id, 3, 3);
    // Adding an image selects the edit route, which needs three independent submissions.
    mocks.image.mockClear();
    const upload = source(CANVAS_NODE_TYPES.upload, { imageUrl: 'data:image/png;base64,AA==' });
    useCanvasStore.getState().addEdge(upload, id);
    const edit = await submitNodeGeneration(id, { count: 3 });
    expect(edit.ok).toBe(true);
    expect(mocks.image).toHaveBeenCalledTimes(3);
  });

  it('returns busy for both stored generation state and overlapping submit calls', async () => {
    const busy = source(CANVAS_NODE_TYPES.aiVideo, {isGenerating: true});
    expect(await submitNodeGeneration(busy)).toMatchObject({ok: false, reason: 'busy'});
    let finish!: (id: string) => void;
    mocks.image.mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: 'Crane'});
    const first = submitNodeGeneration(id);
    expect(await submitNodeGeneration(id)).toMatchObject({ok: false, reason: 'busy'});
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    finish('job');
    expect((await first).ok).toBe(true);
  });

  it('blocks missing models, selected skills or images before requesting or creating any result', async () => {
    mocks.chatCatalog.mockReturnValueOnce([]);
    const id = source(CANVAS_NODE_TYPES.aiText, { prompt: 'Hello', content: 'Prior draft' });
    expect(await submitNodeGeneration(id)).toMatchObject({ok: false, reason: 'missing-model'});
    useNodeSkillSelections.setState({ [id]: ['unavailable-generation-test-skill'] });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, message: expect.stringContaining('unavailable-generation-test-skill/SKILL.md') });
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    const missing = source(CANVAS_NODE_TYPES.upload, { imageUrl: 'asset-media:image%2Fpng:unavailable-generation-reference' });
    useCanvasStore.getState().addEdge(missing, id);
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, reason: 'invalid-input', message: '有参考图片无法读取，请重新选择图片后再生成' });
    expect(liveNode(id)?.data.content).toBe('Prior draft');
    expect(mocks.text).not.toHaveBeenCalled();
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it('keeps prior text when a single configured model request returns no new content', async () => {
    useSettingsStore.setState({ enableAiTextStreaming: false });
    mocks.text.mockResolvedValueOnce({ text: ' ' });
    const id = source(CANVAS_NODE_TYPES.aiText, { prompt: 'Rewrite', content: 'Prior draft', rawContent: 'Prior draft' });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, message: '本次未生成新内容' });
    expect(liveNode(id)?.data).toMatchObject({ content: 'Prior draft', rawContent: 'Prior draft', isGenerating: false });
    expect(liveNode(id)?.data.mediaVersions).toBeUndefined();
    expect(mocks.text).toHaveBeenCalledOnce();
  });

  it('routes the desktop script preset through OpenCode with streaming enabled and retains images in ordinary text mode', async () => {
    const id = source(CANVAS_NODE_TYPES.aiText, { textPresetKind: 'script-generation', prompt: '海港' });
    const rules = vi.spyOn(skillsFs, 'skillsFsReadInstructions').mockResolvedValue('剧本规范');
    vi.stubGlobal('isTauri', true);
    try {
      expect(await assembleTextRequest(id)).toMatchObject({ stream: false, managedPrompt: expect.stringContaining('剧本规范') });
      const image = source(CANVAS_NODE_TYPES.upload, { imageUrl: 'data:image/png;base64,AA==' });
      useCanvasStore.getState().addEdge(image, id);
      await expect(assembleTextRequest(id)).rejects.toThrow('暂不支持图片参考');
      useCanvasStore.getState().updateNodeData(id, { textPresetKind: undefined });
      expect(await assembleTextRequest(id)).toMatchObject({ stream: true, inputParts: [expect.objectContaining({ kind: 'image' })] });
    } finally {
      rules.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('does not allocate outputs or submit after switching project during preparation', async () => {
    useProjectStore.setState({ currentProjectId: 'original-project' });
    let finish!: (value: object) => void;
    mocks.diagnostics.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'Original request' });
    const pending = submitNodeGeneration(id);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    useProjectStore.setState({ currentProjectId: 'another-project' });
    const nodes = useCanvasStore.getState().nodes;
    finish({});
    expect(await pending).toMatchObject({ ok: false, reason: 'failed' });
    expect(useCanvasStore.getState().nodes).toBe(nodes); expect(mocks.image).not.toHaveBeenCalled();
  });

  it.each(['delete', 'switch-away-and-back'] as const)('invalidates preparation after %s even if the same source ID is restored', async action => {
    useProjectStore.setState({ currentProjectId: 'original-project' });
    let finish!: (value: object) => void;
    mocks.diagnostics.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'Original request' });
    const pending = submitNodeGeneration(id);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const nodes = useCanvasStore.getState().nodes;
    if (action === 'delete') { useCanvasStore.setState({ nodes: [] }); useCanvasStore.setState({ nodes }); }
    else { useProjectStore.setState({ currentProjectId: 'another-project' }); useProjectStore.setState({ currentProjectId: 'original-project' }); }
    finish({});
    expect(await pending).toMatchObject({ ok: false }); expect(mocks.image).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes).toBe(nodes);
  });

  it.each(['success', 'failure'] as const)('keeps a late provider %s from updating reused node IDs in another project', async status => {
    useProjectStore.setState({ currentProjectId: 'original-project' });
    let finish!: (value: string) => void; let fail!: (error: Error) => void;
    mocks.image.mockImplementationOnce(() => new Promise<string>((resolve, reject) => { finish = resolve; fail = reject; }));
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'Original request' });
    const pending = submitNodeGeneration(id);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    useProjectStore.setState({ currentProjectId: 'another-project' });
    const foreignNodes = useCanvasStore.getState().nodes.map(node => ({ ...node, data: { ...node.data, displayName: 'Other project', generationJobId: 'other-job' } }));
    useCanvasStore.setState({ nodes: foreignNodes });
    if (status === 'success') finish('accepted-original-job'); else fail(new Error('Late provider failure'));
    const outcome = await pending;
    if (status === 'success') expect(outcome).toMatchObject({ ok: true, jobIds: ['accepted-original-job'] });
    expect(useCanvasStore.getState().nodes).toBe(foreignNodes); expect(showErrorDialog).not.toHaveBeenCalled();
  });

  it('updates an aiVideo node in place carrying the submitted job and identical preview payload', async () => {
    const id = source(CANVAS_NODE_TYPES.aiVideo, { displayName: '分镜 1', prompt: 'Slow @[skill:obsolete] dolly', modelConfig: { ...videoModelConfig, extraParams: { seed: 7 } } });
    const preview = await previewNodeGenerationRequest(id);
    const result = await submitSuccessfully(id);
    expect(mocks.text).not.toHaveBeenCalled();
    expect(result.resultNodeIds).toEqual([id]);
    const output = liveNode(id);
    expect(output).toMatchObject({ type: CANVAS_NODE_TYPES.aiVideo, data: { displayName: '分镜 1', isGenerating: true, generationJobId: 'video-job', aspectRatio: '16:9', durationSeconds: 5, sourcePrompt: 'Slow dolly' } });
    expect(preview).toMatchObject({ gatewayRequest: mocks.video.mock.calls[0][0] });
    expect(mocks.video.mock.calls[0][0]).toMatchObject({ prompt: 'Slow dolly', model: 'custom:test:video', size: '1280x720', seconds: 5, aspectRatio: '16:9', referenceImages: [], referenceVideos: [], referenceAudios: [], extraParams: { seed: 7 } });
  });

  it('keeps connected image/video/audio references when the selected mode is not the first text mode', async () => {
    mocks.videoCatalog.mockReturnValue([{ ...mocks.videoCatalog()[0], modes: listModelModes({ id: 'video', operations: ['video.generate'], params: [], modes: [
      { id: 'text', label: 'Text', operation: 'video.generate', slots: [] },
      { id: 'refs', label: 'References', operation: 'video.generate', slots: [
        { key: 'image', label: 'Image', kind: 'image', max: 2 }, { key: 'video', label: 'Video', kind: 'video', max: 1 }, { key: 'audio', label: 'Audio', kind: 'audio', max: 1 },
      ] },
    ] }) }]);
    const id = source(CANVAS_NODE_TYPES.aiVideo, { prompt: 'Keep all media', channelModeId: 'refs', modelConfig: { ...videoModelConfig } });
    const image = source(CANVAS_NODE_TYPES.upload, { imageUrl: '/first.png' });
    const video = source(CANVAS_NODE_TYPES.video, { videoUrl: '/clip.mp4', durationSeconds: 5 });
    const audio = source(CANVAS_NODE_TYPES.audio, { audioUrl: '/sound.wav' });
    for (const reference of [image, video, audio]) useCanvasStore.getState().addEdge(reference, id);
    const preview = await previewNodeGenerationRequest(id);
    const expectedRequest = { channelModeId: 'refs', referenceImages: ['/first.png'], referenceVideos: ['/clip.mp4'], referenceAudios: ['/sound.wav'] };
    expect(preview).toMatchObject({ gatewayRequest: expectedRequest });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: true });
    expect(mocks.video.mock.calls[0][0]).toMatchObject(expectedRequest);
  });

  it('maps the chosen frame identities to first/last slots and rejects too-short Seedance references before submission', async () => {
    const base = mocks.videoCatalog()[0];
    mocks.videoCatalog.mockReturnValue([{ ...base, modelId: 'doubao-seedance-2-0-260128', modes: listModelModes({ id: 'video', operations: ['video.generate'], params: [], modes: [
      { id: 'text', label: 'Text', operation: 'video.generate', slots: [] },
      { id: 'frames', label: 'Frames', operation: 'video.generate', slots: [{ key: 'first_frame', label: 'First', kind: 'image', min: 1, max: 1 }, { key: 'last_frame', label: 'Last', kind: 'image', min: 1, max: 1 }] },
      { id: 'video', label: 'Video', operation: 'video.generate', slots: [{ key: 'video', label: 'Video', kind: 'video', min: 1, max: 1 }] },
    ] }), inputSchema: normalizeVideoInputSchema({ ...base.inputSchema, images: { enabled: true, max: 2, roles: ['firstFrame', 'lastFrame'] } }) }]);
    const first = source(CANVAS_NODE_TYPES.upload, { imageUrl: '/first.png' });
    const last = source(CANVAS_NODE_TYPES.upload, { imageUrl: '/last.png' });
    const id = source(CANVAS_NODE_TYPES.aiVideo, { prompt: 'Frames', videoReferenceMode: 'frames', videoStartFrameNodeId: last, videoEndFrameNodeId: first,
      modelConfig: { ...videoModelConfig } });
    for (const image of [first, last]) useCanvasStore.getState().addEdge(image, id);
    expect(await previewNodeGenerationRequest(id)).toMatchObject({ gatewayRequest: { channelModeId: 'frames', referenceSlots: { first_frame: ['/last.png'], last_frame: ['/first.png'] } } });
    const short = source(CANVAS_NODE_TYPES.video, { videoUrl: '/short.mp4', durationSeconds: 1 });
    const target = source(CANVAS_NODE_TYPES.aiVideo, { prompt: 'Reference', channelModeId: 'video', modelConfig: { ...videoModelConfig } });
    useCanvasStore.getState().addEdge(short, target);
    expect(await submitNodeGeneration(target)).toMatchObject({ ok: false, message: expect.stringContaining('至少 2 秒') });
    expect(mocks.video).not.toHaveBeenCalled();
  });

  it.each([CANVAS_NODE_TYPES.imageEdit, CANVAS_NODE_TYPES.aiVideo])('normalizes persisted mode fields and uses them for %s preview and submission', async (type) => {
    const id = source(type, { prompt: 'Frames', channelModeId: 'frames',
      referenceSlots: { first_frame: ['/first.png', 4, null, ''], last_frame: ['/last.png'], empty: [], invalid: false },
      modelConfig: type === CANVAS_NODE_TYPES.aiVideo
        ? { ...videoModelConfig }
        : { ...imageModelConfig } });
    const state = useCanvasStore.getState();
    state.setCanvasData(state.nodes, state.edges);
    const referenceSlots = { first_frame: ['/first.png'], last_frame: ['/last.png'] };
    expect(liveNode(id)?.data).toMatchObject({ channelModeId: 'frames', referenceSlots });
    const preview = await previewNodeGenerationRequest(id);
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: true });
    const payload = (type === CANVAS_NODE_TYPES.aiVideo ? mocks.video : mocks.image).mock.calls[0][0];
    expect(payload).toMatchObject({ channelModeId: 'frames', referenceSlots });
    expect(preview).toMatchObject({ gatewayRequest: payload });
  });

  it('streams text in place onto AiTextNode including saved jsonCard output preferences', async () => {
    mocks.stream.mockImplementation(async (_id, _payload, options) => {
      options.onTextDelta('{"shot":', '{"shot":');
      const liveNode = useCanvasStore.getState().nodes.find(node => node.type === CANVAS_NODE_TYPES.aiText);
      expect(liveNode?.data).toMatchObject({ isStreaming: true, streamReceivedCharacters: 8, content: '{"shot":' });
      return { text: '{"shot":"wide"}', finishReason: 'stop', status: 200 };
    });
    const id = source(CANVAS_NODE_TYPES.aiText, { prompt: 'Return a shot' });
    const result = await submitSuccessfully(id);
    expect(result.resultNodeIds).toEqual([id]);
    const output = liveNode(id);
    expect(output?.data).toMatchObject({ content: '{"shot":"wide"}', rawContent: '{"shot":"wide"}', parsedJson: { shot: 'wide' }, isGenerating: false, isStreaming: false });
    expect(mocks.text).not.toHaveBeenCalled();

    mocks.stream.mockImplementationOnce(async () => ({ text: '{"card":true}', finishReason: 'stop', status: 200 }));
    const cardSource = source(CANVAS_NODE_TYPES.aiText, { prompt: 'Spawn json card', outputMode: 'jsonCard' });
    expect(await submitNodeGeneration(cardSource)).toMatchObject({ ok: true, resultNodeIds: [cardSource] });
    expect(liveNode(cardSource)?.data.parsedJson).toEqual({ card: true });
    expect(useCanvasStore.getState().nodes.some(node => node.type === CANVAS_NODE_TYPES.jsonCard)).toBe(false);
  });

  it('does not retry an ambiguous interrupted stream', async () => {
    mocks.stream.mockRejectedValue(new Error('Connection closed after send'));
    const id = source(CANVAS_NODE_TYPES.aiText, { prompt: 'Hello' });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, reason: 'failed' });
    expect(mocks.text).not.toHaveBeenCalled();
    expect(liveNode(id)?.data.isGenerating).toBe(false);
  });

  it.each(['input_moderation', 'output_moderation'] as const)('persists %s on an in-place rejected result without resubmitting', async (category) => {
    mocks.image.mockRejectedValue(new ProviderFailure('Provider rejected the request',
      { failure_reason: category, retryable: true }));
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'Original shot' });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, reason: 'failed' });
    const state = useCanvasStore.getState();
    const output = state.nodes.find((node) => node.id === id);
    expect(output?.data).toMatchObject({ isGenerating: false, generationJobId: null,
      generationFailure: { category, retryable: false, moderation: true } });
    expect(mocks.image).toHaveBeenCalledOnce();
  });

  it('preserves previous mediaVersions on repeated in-place image generations and keeps container parentId/displayName', async () => {
    const { groupId, slotId } = createCharacterImageSlot('V2 prompt', { imageUrl: '/v1.png', sourcePrompt: 'V1 prompt' });
    const result = await submitNodeGeneration(slotId);
    expect(result).toMatchObject({ ok: true, resultNodeIds: [slotId] });
    const updated = liveNode(slotId)!;
    expect(updated.parentId).toBe(groupId);
    expect(updated.data.displayName).toBe('林雾 · 形象');
    expect(updated.data.containerSlot).toBe('image');
    expect((updated.data as { mediaVersions?: Array<{ url: string; prompt: string }> }).mediaVersions).toEqual([
      expect.objectContaining({ url: '/v1.png', prompt: 'V1 prompt' }),
    ]);
  });

  it('forks child results when a container image slot asks for more than one image', async () => {
    const { groupId, slotId } = createCharacterImageSlot('slot portrait');
    const result = await submitSuccessfully(slotId, { count: 2 });
    expect(result).toMatchObject({ ok: true });
    expect(result.resultNodeIds).toHaveLength(2);
    expect(result.resultNodeIds).not.toContain(slotId);
    const slot = liveNode(slotId);
    expect(slot?.parentId).toBe(groupId);
    expect(slot?.data.displayName).toBe('林雾 · 形象');
    expect(slot?.data.isGenerating).not.toBe(true);
  });

  it('uses the exact image preview request for send', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: 'A paper boat'});
    const preview = await previewNodeGenerationRequest(id);
    await submitNodeGeneration(id);
    expect(preview).toMatchObject({gatewayRequest: mocks.image.mock.calls[0][0], providerRequest: mocks.image.mock.calls[0][0]});
  });

  it('executes a selected v2 audio catalog model without local settings and publishes every typed output', async () => {
    const profile: ChannelProfileV2 = { version: 2, id: 'voice-channel', name: 'Voice', baseUrl: 'https://voice.test', auth: { type: 'none' },
      operations: { 'audio.generate': { method: 'POST', path: '/audio', body: 'json', template: { text: '{{prompt}}', voice: '{{param.voice}}' },
        response: { mode: 'sync', outputs: [{ path: 'url', as: 'url', kind: 'audio' }] } } },
      models: [{ id: 'speaker', operations: [], params: [{ key: 'voice', label: 'Voice', type: 'text', default: 'calm' }],
        modes: [{ id: 'effect', label: 'Effect', operation: 'audio.generate', slots: [] }, { id: 'speech', label: 'Speech', operation: 'audio.generate', slots: [] }] }] };
    useNativeProfile(profile);
    const retired = source(CANVAS_NODE_TYPES.aiAudio, { prompt: 'Keep my old result', modelId: 'local-doubao-tts', resultNodeId: 'previous-audio' });
    const originalNodes = useCanvasStore.getState().nodes.length;
    expect(await submitNodeGeneration(retired)).toMatchObject({ ok: false, reason: 'missing-model' });
    expect(mocks.channelSubmit).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes).toHaveLength(originalNodes);
    expect(liveNode(retired)?.data).toMatchObject({ modelId: 'local-doubao-tts', resultNodeId: 'previous-audio' });
    const id = source(CANVAS_NODE_TYPES.aiAudio, { prompt: '  Hello\r\n', modelId: 'custom:channel-voice-channel-audio:speaker', channelModeId: 'effect', audioComposerMode: 'tts' });
    useCanvasStore.getState().addEdge(source(CANVAS_NODE_TYPES.video, { videoUrl: '/reference.mp4', displayName: 'Reference title' }), id);
    const preview = await previewNodeGenerationRequest(id);
    expect(preview).toMatchObject({ body: { json: { text: '  Hello\r\n', voice: 'calm' } } });
    const result = await submitSuccessfully(id);
    expect(result).toMatchObject({ ok: true, jobIds: ['custom-local-channel-job-audio'] });
    expect(result.resultNodeIds).toHaveLength(3);
    expect(mocks.channelSubmit).toHaveBeenCalledWith(profile, expect.objectContaining({ operation: 'audio.generate', modeId: 'speech', params: { voice: 'calm' } }));
    const outputs = result.resultNodeIds.map((nodeId) => liveNode(nodeId));
    expect(outputs.map((node) => node?.type)).toEqual([CANVAS_NODE_TYPES.aiAudio, CANVAS_NODE_TYPES.audio, CANVAS_NODE_TYPES.jsonCard]);
    expect(outputs[0]?.id).toBe(id);
    expect(outputs[0]?.data).toMatchObject({ audioUrl: '/first.wav', localAudioUrl: '/first.wav', isGenerating: false });
    expect(outputs[1]?.data.audioUrl).toBe('/second.wav');
    expect(outputs[2]?.data.rawContent).toBe('Transcript');
  });
  it('uses the audio operation for a multi-operation channel model without explicit modes', async () => {
    const operation = { method: 'POST' as const, path: '/audio', body: 'json' as const, template: { text: '{{prompt}}' },
      response: { mode: 'sync' as const, outputs: [{ path: 'url', as: 'url' as const, kind: 'audio' as const }] } };
    const profile: ChannelProfileV2 = { version: 2, id: 'mixed-channel', name: 'Mixed', baseUrl: 'https://voice.test', auth: { type: 'none' },
      operations: { chat: operation, 'audio.generate': operation },
      models: [{ id: 'speaker', operations: ['chat', 'audio.generate'], params: [] }] };
    useNativeProfile(profile);
    const id = source(CANVAS_NODE_TYPES.aiAudio, { prompt: 'Hello', modelId: 'custom:channel-mixed-channel-audio:speaker' });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: true });
    expect(mocks.channelSubmit).toHaveBeenCalledWith(profile, expect.objectContaining({ operation: 'audio.generate' }));
  });

  it('captures the original mounted-node image and video assemblers for payload parity', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: 'A crane at sunset', modelConfig: { ...imageModelConfig }});
    const imageNode = liveNode(id)!;
    const common = { useCanvasStore, useSettingsStore, useCustomProvidersStore, collectInputReferences, buildReferenceContextPrompt, normalizeReferenceTokensForSubmission, t, setError: vi.fn(), showErrorDialog: vi.fn(), flushPromptDraft: vi.fn(), normalizeImageRequestGeometry, appendGenerationParameterConstraints };
    const capturedImage = await captureNodeAssembler('ImageEditNode.tsx', {
      ...common, id, data: imageNode.data, promptDraftRef: {current: 'A crane at sunset'}, isImageEditNode, effectiveExtraParams: {}, selectedResolution: resolveImageModelResolution(getImageModel('kie/nano-banana-2')!, undefined), nodeModelConfig: null,
      resolveActiveModelForPanel: mocks.imageModel, customCount: '', generateCount: 3, getLocalDateStamp, resolveNextGeneratedMediaSequence, setShowCountPicker: vi.fn(),
    });
    await submitNodeGeneration(id, {count: 3});
    expect(mocks.image.mock.calls[0][0]).toEqual(capturedImage.gatewayPayload);
    const videoId = source(CANVAS_NODE_TYPES.aiVideo, {prompt: 'Slow dolly', modelConfig: { ...videoModelConfig, extraParams: {seed: 7} }});
    const capturedVideo = await captureNodeAssembler('AiVideoNode.tsx', {
      ...common, id: videoId, data: liveNode(videoId)!.data, promptDraftRef: {current: 'Slow dolly'}, isAiVideoNode,
      buildVideoModelCatalog: mocks.videoCatalog, resolveVideoModelConfig: (_catalog: unknown, config: unknown) => config, resolvedModelConfig: null,
      resolveConfigEntry: (catalog: Array<{id: string}>, config: {entryId: string}) => catalog.find(entry => entry.id === config.entryId),
      resolveEntryInputSchema: (entry: {inputSchema: unknown}) => normalizeVideoInputSchema(entry.inputSchema, DEFAULT_VIDEO_INPUT_SCHEMA), getVideoReferenceOverflow,
      aspectRatioFromPixelResolution: () => '16:9',
    });
    await submitNodeGeneration(videoId);
    expect(mocks.video.mock.calls[0][0]).toEqual(capturedVideo.gatewayPayload);
  });

  it('keeps the configured image and video gateway request contracts', async () => {
    const image = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'A crane at sunset', modelConfig: { ...imageModelConfig } });
    await submitNodeGeneration(image, { count: 3 });
    expect(mocks.image.mock.calls[0][0]).toEqual({
      prompt: 'A crane at sunset', model: 'custom:test:image', size: '2K', aspectRatio: '16:9',
      referenceImages: [], extraParams: { resolutionType: '2K' },
    });
    const video = source(CANVAS_NODE_TYPES.aiVideo, { prompt: 'Slow dolly', modelConfig: { ...videoModelConfig, extraParams: { seed: 7 } } });
    await submitNodeGeneration(video);
    expect(mocks.video.mock.calls[0][0]).toEqual({
      prompt: 'Slow dolly', model: 'custom:test:video', size: '1280x720', aspectRatio: '16:9', seconds: 5,
      referenceImages: [], referenceVideos: [], referenceAudios: [], extraParams: { seed: 7, videoInputSchema: {
        images: { enabled: true, max: 9, min: 0, requireImageHost: false, roles: ['reference'] },
        video: { enabled: true, field: '', max: 3, min: 0 }, audio: { enabled: true, field: '', max: 3, min: 0 },
      } },
    });
  });

  it('continues the original job when the provider cannot cancel, without resubmitting', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: 'Boat'});
    const result = await submitSuccessfully(id);
    cancelNodeGeneration(id);
    expect(liveNode(result.resultNodeIds[0])?.data).toMatchObject({isGenerating: true, generationJobId: 'image-job'});
    expect(await submitNodeGeneration(id)).toMatchObject({ok: false, reason: 'busy'});
    expect(mocks.image).toHaveBeenCalledOnce();
  });

  it('creates storyboard output with grid reference and recovery metadata', async () => {
    useSettingsStore.setState({storyboardGenKeepStyleConsistent: true, storyboardGenDisableTextInImage: true, storyboardGenAutoInferEmptyFrame: true});
    const id = source(CANVAS_NODE_TYPES.storyboardGen, {gridRows: 1, gridCols: 2, frames: [{id: 'frame-1', description: '开场远景'}, {id: 'frame-2', description: ''}], modelConfig: { ...imageModelConfig }});
    const result = await submitSuccessfully(id);
    expect(mocks.image.mock.calls[0][0]).toMatchObject({referenceImages: ['data:image/png;base64,GRID'], prompt: expect.stringContaining('分镜2：依据之前的内容进行推测')});
    expect(liveNode(result.resultNodeIds[0])?.data).toMatchObject({resultKind: 'storyboardGenOutput', generationSourceType: 'storyboardGen', generationStoryboardMetadata: {gridRows: 1, gridCols: 2, frameNotes: ['开场远景', '']}});
  });

  it('hydrates a stored panorama original for decoding while preserving its durable source ID', async () => {
    const durable = 'asset-media:test-panorama';
    const load = vi.spyOn(assetMedia, 'getAssetDisplaySource').mockResolvedValueOnce('blob:panorama-preview');
    try {
      const id = source(CANVAS_NODE_TYPES.exportImage, { imageUrl: durable });
      const result = await submitNodeGeneration(id, { tool: { id: 'panorama', prompt: '', params: { projection: 'cylindrical', sourceMode: 'image', directImageUrl: durable } } });
      expect(result.ok).toBe(true);
      expect(load).toHaveBeenCalledWith(durable);
      expect(prepareLocalPanoramaSource).toHaveBeenCalledWith(durable, 'cylindrical', 'blob:panorama-preview');
      expect(mocks.image).not.toHaveBeenCalled();
    } finally { load.mockRestore(); }
  });

  it('submits text panorama into the existing node and supports local-image conversion without a paid request', async () => {
    const id = source(CANVAS_NODE_TYPES.panorama, {sourcePrompt: 'An empty hall', smartBase: true});
    expect(await submitNodeGeneration(id)).toMatchObject({ok: true, resultNodeIds: [id], jobIds: ['image-job']});
    expect(mocks.image.mock.calls[0][0]).toMatchObject({prompt: 'An empty hall', aspectRatio: '2:1', referenceImages: ['data:image/png;base64,WHITE']});
    const local = source(CANVAS_NODE_TYPES.panorama, {sourceMode: 'image', sourceImageUrl: '/source.png'});
    expect(await submitNodeGeneration(local)).toMatchObject({ok: true, resultNodeIds: [local], jobIds: []});
    expect(liveNode(local)?.data).toMatchObject({imageUrl: '/panorama.png', isGenerating: false});
    expect(mocks.image).toHaveBeenCalledTimes(1);
  });

  it('uses the selected toolbar prompt/model while taking the source image from the current graph', async () => {
    const id = source(CANVAS_NODE_TYPES.upload, {imageUrl: '/source.png', aspectRatio: '3:2'});
    const result = await submitNodeGeneration(id, {tool: {id: 'lighting', prompt: 'Soft key light'}});
    expect(result.ok).toBe(true);
    expect(mocks.imageModel).toHaveBeenCalledWith('lighting', undefined);
    expect(mocks.image.mock.calls[0][0]).toMatchObject({prompt: 'Soft key light', referenceImages: ['/source.png']});
  });

  it('clears every failed batch result and retains diagnostic context without retrying', async () => {
    mocks.image.mockRejectedValue(new Error('Network closed after send'));
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: 'Boat'});
    expect(await submitNodeGeneration(id, {count: 3})).toMatchObject({ok: false, reason: 'failed'});
    expect(mocks.image).toHaveBeenCalledTimes(3);
    const results = useCanvasStore.getState().nodes.filter(node => node.type === CANVAS_NODE_TYPES.exportImage);
    expect(results).toHaveLength(3);
    expect(results.every(node => node.data.isGenerating === false && node.data.generationJobId === null && node.data.generationError === 'Network closed after send')).toBe(true);
  });

  it('keeps a local-slot rejection on the in-place source node and resubmits only after hosting that slot', async () => {
    mocks.image.mockRejectedValueOnce(new ReferenceNeedsPublicUrlError({ kind: 'image', slot: 'first_frame' }));
    mocks.hostUpload.mockResolvedValue('https://host.test/first.png');
    const id = source(CANVAS_NODE_TYPES.imageEdit, { prompt: 'Frames', channelModeId: 'frames', referenceSlots: { first_frame: ['/first.png'] },
      modelConfig: { ...imageModelConfig } });
    expect(await submitNodeGeneration(id)).toMatchObject({ ok: false, reason: 'failed' });
    const failed = liveNode(id)!;
    expect(failed.data.generationReferenceFailure).toEqual({ sourceNodeId: id, slotKey: 'first_frame', slotKind: 'image' });
    expect(showErrorDialog).not.toHaveBeenCalled();
    expect(mocks.hostUpload).not.toHaveBeenCalled();
    expect(await retryGenerationWithHostedReference(failed.id, { confirmed: true })).toMatchObject({ ok: true });
    const state = useCanvasStore.getState();
    expect(state.nodes.find(node => node.id === id)?.data.referenceSlots).toEqual({ first_frame: ['https://host.test/first.png'] });
    expect(state.nodes.some(node => node.id === id)).toBe(true);
    expect(mocks.image).toHaveBeenCalledTimes(2);
    expect(mocks.image.mock.calls[0][0]).toEqual(expect.objectContaining({ referenceSlots: { first_frame: ['/first.png'] } }));
    expect(mocks.image).toHaveBeenLastCalledWith(expect.objectContaining({ referenceSlots: { first_frame: ['https://host.test/first.png'] } }));
  });

  it('rejects missing credentials and an empty prompt before paid submission', async () => {
    const id = source(CANVAS_NODE_TYPES.imageEdit, {prompt: ''});
    expect(await submitNodeGeneration(id)).toMatchObject({ok: false, reason: 'empty-prompt'});
    useCanvasStore.getState().updateNodeData(id, {prompt: 'Boat'});
    const resolved = mocks.imageModel();
    mocks.imageModel.mockReturnValue({...resolved, apiKey: '', usable: false});
    expect(await submitNodeGeneration(id)).toMatchObject({ok: false, reason: 'missing-credentials'});
    expect(mocks.image).not.toHaveBeenCalled();
  });
});
