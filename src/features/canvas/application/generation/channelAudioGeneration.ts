import { useCanvasStore } from '@/stores/canvasStore';
import { t } from 'i18next';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { buildChannelAudioModelCatalog, type ChannelAudioModelEntry } from '@/features/channels/application/audioModelCatalog';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { normalizeChannelGenerationFields } from '@/features/channels/application/generationFields';
import { modeParamDefaults, resolveModelMode } from '@/features/channels/application/modelModes';
import { channelJobFromRequest, getChannelJobAsync, submitChannelJob } from '@/features/channels/runtime/channelExecution';
import { channelRequestOptions } from '@/features/channels/runtime/requestReferences';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import { templateVariables } from '@/features/channels/domain/profile';
import type { JobInput } from '@/features/channels/runtime/types';
import { CANVAS_NODE_TYPES, type AiAudioNodeData } from '../../domain/canvasNodes';
import { collectInputReferences } from '../graphReferenceResolver';
import { publishGenerationJobResults } from './publishJobResults';
import { GenerationInputError } from './types';
import { bindCanvasGenerationJob, generationCanvasMutations, previousGenerationVersions, type GenerationCanvasMutations } from './canvasMutations';
import type { AudioComposerMode } from '../../composer/AudioParams';

const audioModeNames: Record<AudioComposerMode, RegExp> = {
  tts: /^(tts|speech|text.to.speech)$|朗读|语音合成/i,
  video_dubbing: /^(video.dubbing|dubbing|voice.over)$|配音/i,
  effect: /^(effect|sfx|sound.effect)$|音效/i,
  music: /^music$|音乐/i,
};

function audioModeIntent({ mode }: ChannelAudioModelEntry['modes'][number]) {
  return (Object.keys(audioModeNames) as AudioComposerMode[])
    .find((intent) => audioModeNames[intent].test(mode.id) || audioModeNames[intent].test(mode.label));
}

export function selectAudioChannelMode(modes: ChannelAudioModelEntry['modes'], intent?: AudioComposerMode, modeId?: string) {
  const explicit = modes.find(candidate => candidate.mode.id === modeId);
  const explicitIntent = explicit && audioModeIntent(explicit);
  if (explicit && (!intent || !explicitIntent || explicitIntent === intent)) return explicit;
  const candidates = modes.filter(candidate => !intent || audioModeIntent(candidate) === intent);
  if (candidates.length === 1) return candidates[0];
  return modes.length === 1 && !audioModeIntent(modes[0]) ? modes[0] : undefined;
}

const liveAudioReads = new Map<string, () => boolean>();
export function isCanvasAudioJobActive(jobId: unknown): boolean {
  return typeof jobId === 'string' && liveAudioReads.get(jobId)?.() === true;
}

export interface ChannelAudioRequestAssembly {
  kind: 'channel';
  text: string;
  latestModel: ChannelAudioModelEntry;
  latestGenerationParams: Record<string, unknown>;
  profile: ChannelProfileV2;
  input: JobInput;
}

/** Native audio is selected by the same catalog ID as workbench, not a local audio settings record. */
export function assembleChannelAudioRequest(id: string, text: string): ChannelAudioRequestAssembly {
  const state = useCanvasStore.getState();
  const node = state.nodes.find((candidate) => candidate.id === id);
  if (!node || node.type !== CANVAS_NODE_TYPES.aiAudio) throw new GenerationInputError('unsupported', 'Audio generator does not exist');
  const data = node.data as AiAudioNodeData;
  const catalog = buildChannelAudioModelCatalog(useChannelStore.getState().channels);
  const fallback = !data.modelId ? catalog.find((entry) => entry.usable)?.id : undefined;
  const native = resolveNativeChannelModel(data.modelId || fallback || '');
  if (!native) throw new GenerationInputError('missing-model', t(data.modelId ? 'node.aiAudio.unavailableModel' : 'node.aiAudio.noModel'));
  const entry = catalog.find((candidate) => candidate.channelModelRef.profileId === native.profile.id && candidate.modelId === native.model.id);
  if (!entry) throw new GenerationInputError('missing-model', '所选渠道模型不支持音频生成');
  if (!entry.usable) throw new GenerationInputError('missing-credentials', entry.notReadyReason || '渠道未配置 API Key');
  const fields = normalizeChannelGenerationFields(data);
  const chosen = selectAudioChannelMode(entry.modes, data.audioComposerMode as AudioComposerMode | undefined, fields.channelModeId);
  if (native.model.modes && !chosen) throw new GenerationInputError('invalid-input', '请为当前音频用途选择明确的渠道模式');
  const mode = resolveModelMode(native.model, chosen?.mode.id);
  if (native.model.modes && mode.operation !== 'audio.generate') throw new GenerationInputError('invalid-input', '所选模式不支持音频生成');
  const params = { ...modeParamDefaults(mode), ...data.audioGenerationParams };
  const references = collectInputReferences(id, state.nodes, state.edges);
  const voices = [...new Map(references.flatMap((reference) => reference.characterProviderVoice ? [[JSON.stringify(reference.characterProviderVoice), reference.characterProviderVoice] as const] : [])).values()];
  if (voices.length > 1) throw new GenerationInputError('invalid-input', '一次语音生成只能使用一种角色音色');
  if (voices[0]) {
    if (voices[0].providerId !== native.profile.id) throw new GenerationInputError('invalid-input', '角色音色所属渠道与所选音频模型不同');
    const operation = mode.operationSpec || native.profile.operations[mode.operation];
    const variables = [...templateVariables(operation?.template), ...templateVariables(operation?.path)];
    const voiceParam = ['voice', 'voice_id', 'voiceId', 'voice_key', 'voiceKey', 'speaker'].find((key) => mode.params.some((param) => param.key === key) && (variables.includes(`param.${key}`) || key === 'speaker' && variables.includes('doubaoAudioReferences')));
    if (!voiceParam) throw new GenerationInputError('invalid-input', '所选音频模型未声明可用的音色参数');
    params[voiceParam] = voices[0].voiceId;
  } else if (typeof data.voiceId === 'string' && data.voiceId.trim()) {
    const pickedVoice = data.voiceId.trim();
    const declaredVoiceParam = mode.params.find((param) =>
      ['voice', 'voice_id', 'voiceId', 'voice_key', 'voiceKey', 'speaker'].includes(param.key),
    );
    if (declaredVoiceParam) {
      const enumOptions = (declaredVoiceParam as { options?: ReadonlyArray<{ value?: unknown } | string> }).options;
      const matchesDeclaredOption = !Array.isArray(enumOptions) || enumOptions.length === 0 || enumOptions.some((opt) =>
        typeof opt === 'string' ? opt === pickedVoice : opt?.value === pickedVoice,
      );
      if (matchesDeclaredOption) {
        params[declaredVoiceParam.key] = pickedVoice;
      }
    }
  }
  if (references.some((reference) => reference.characterId && reference.kind === 'audio') && !mode.slots.some((slot) => slot.kind === 'audio' && slot.max > 0)) throw new GenerationInputError('invalid-input', '所选音频模式不支持角色声音样本，请选择支持参考音频的模式或绑定渠道音色');
  const request = { model: entry.id, prompt: text, size: '', aspect_ratio: '', channel_mode_id: native.model.modes ? mode.mode.id : undefined,
    reference_slots: fields.referenceSlots, extra_params: params,
    reference_images: references.flatMap((reference) => !reference.characterId && reference.kind === 'image' && reference.imageUrl ? [reference.imageUrl] : []),
    reference_videos: mode.slots.some(slot => slot.kind === 'video' && slot.max > 0)
      ? references.flatMap((reference) => reference.kind === 'video' && reference.videoUrl ? [reference.videoUrl] : []) : [],
    reference_audios: references.flatMap((reference) => reference.kind === 'audio' && reference.audioUrl ? [reference.audioUrl] : []) };
  const input = channelJobFromRequest(native.profile, native.model.id, request, 'audio', channelRequestOptions(native.profile, native.model.id, request));
  input.refs = input.refs.map(ref => {
    const reference = references.find(item => item.audioUrl === ref.path);
    const duration = state.nodes.find(item => item.id === reference?.sourceNodeId)?.data.durationSeconds;
    return ref.kind === 'audio' && typeof duration === 'number' && duration > 0 ? { ...ref, durationSeconds: duration } : ref;
  });
  return { kind: 'channel', text, latestModel: entry, latestGenerationParams: params, profile: native.profile, input };
}

/** One shared durable submit; polling and explicit recovery never recreate an accepted audio job. */
export async function executeChannelAudioRequest(id: string, assembled: ChannelAudioRequestAssembly, resultNodeIds: string[], jobIds: string[], agentTurnId?: string, mutations: GenerationCanvasMutations = generationCanvasMutations(agentTurnId)): Promise<void> {
  const state = useCanvasStore.getState();
  const source = state.nodes.find((n) => n.id === id);
  mutations.assertCurrent();
  const startedAt = Date.now();
  const resultId = id;
  mutations.updateNodeData(resultId, {
    isGenerating: true,
    generationStartedAt: startedAt,
    generationError: null,
    generationErrorDetails: null,
    generationFailure: null,
    lastError: null,
    sourcePrompt: assembled.text,
    sourceModelId: assembled.latestModel.id,
    ...previousGenerationVersions(source?.data ?? {}, 'audio', startedAt, assembled.text),
  });
  resultNodeIds.push(resultId);
  let ownedJobId: string | undefined;
  const tracking = bindCanvasGenerationJob(mutations, generationJobId => {
    ownedJobId = generationJobId;
    liveAudioReads.set(generationJobId, mutations.isCurrent);
    mutations.updateNodeData(resultId, { generationJobId, generationJobState: 'queued', generationProviderId: assembled.profile.id });
  });
  try {
    const jobId = await (tracking.args.length
      ? submitChannelJob(assembled.profile, assembled.input, undefined, undefined, tracking.args[0])
      : submitChannelJob(assembled.profile, assembled.input));
    jobIds.push(jobId);
    tracking.finish(jobId);
    while (mutations.isCurrent()) {
      const job = await getChannelJobAsync(jobId);
      if (!mutations.isCurrent()) return;
      if (job.status === 'succeeded') {
        const outputs = await publishGenerationJobResults(resultId, job);
        resultNodeIds.push(...outputs.filter(outputId => !resultNodeIds.includes(outputId)));
        return;
      }
      if (['failed', 'unknown', 'recoverable_wait', 'canceled', 'not_found'].includes(job.status)) {
        mutations.updateNodeData(resultId, {
          generationJobState: job.status === 'not_found' ? 'unknown' : job.status,
          generationSafeRecoveryAvailable: job.resumable === true,
          ...(['failed', 'canceled'].includes(job.status) ? { generationJobId: null } : {}),
        });
        throw new Error(job.error || '音频生成结果尚未确认，原任务编号可用于查询');
      }
      mutations.updateNodeData(resultId, { generationJobState: job.status });
      await new Promise<void>(resolve => setTimeout(resolve, 500));
    }
  } finally {
    if (ownedJobId) liveAudioReads.delete(ownedJobId);
  }
}
