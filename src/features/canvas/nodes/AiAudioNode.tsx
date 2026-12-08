import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { AudioLines, Bug, FilePlus2, Loader2, Pause, Play, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { cancelNodeGeneration, submitNodeGeneration } from '@/features/canvas/application/generation';
import { selectAudioChannelMode } from '@/features/canvas/application/generation/channelAudioGeneration';
import { CANVAS_NODE_TYPES, type AiAudioNodeData } from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { BUILTIN_SEEDAUDIO_MODEL_ID, currentAudioInputHash } from '@/features/canvas/application/generation/audioGeneration';
import {
  AudioModelControls,
  COMPOSER_MODES,
  optimizeAudioPromptText,
  type AudioChannelState,
  type AudioComposerMode,
} from '@/features/canvas/composer/AudioParams';
import { declaredChannelModes } from '@/features/canvas/composer/ChannelModeSections';
import { useChannelAudioModelCatalog, type ChannelAudioModelEntry } from '@/features/channels/application/audioModelCatalog';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { modeParamDefaults, retainModeState } from '@/features/channels/application/modelModes';
import { NodeComposer } from '@/features/canvas/composer/NodeComposer';
import { PayloadPreviewDialog } from '@/features/canvas/composer/PayloadPreviewDialog';
import { useNodeReferences, type ComposerReference } from '@/features/canvas/composer/useNodeReferences';
import { usePromptDraft } from '@/features/canvas/composer/usePromptDraft';
import { GeneratorFace } from '@/features/canvas/ui/GeneratorFace';
import { NodeVersionSelect } from '@/features/canvas/ui/NodeVersionSelect';
import { NodeFrame, resolveNodeBox, type NodeFrameStatus } from '@/features/canvas/ui/NodeFrame';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';

type AiAudioNodeProps = NodeProps & {
  id: string;
  data: AiAudioNodeData;
  selected?: boolean;
};

const RESIZE = { minWidth: 300, minHeight: 180, maxWidth: 1200, maxHeight: 900 } as const;

const AUDIO_WAVE_BARS = Array.from({ length: 48 }, (_, idx) => {
  const v = Math.abs(Math.sin(idx * 1.49) * 0.65 + Math.cos(idx * 0.57) * 0.35);
  return Math.max(20, Math.min(94, Math.round(22 + v * 72)));
});

function formatAudioSeconds(sec: number | null | undefined): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** Audio generator: supports in-place audio playback, generating status, and channel voice parameters. */
export const AiAudioNode = memo(({ id, data, selected = false, width, height }: AiAudioNodeProps) => {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const showPayloadPreview = useSettingsStore((state) => state.showNodePayloadPreview);
  const draft = usePromptDraft(id, 'prompt', data.prompt ?? '');
  const references = useNodeReferences(id);
  const [payloadOpen, setPayloadOpen] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadedDuration, setLoadedDuration] = useState<number | null>(null);

  const rawAudioSource = (typeof data.localAudioUrl === 'string' && data.localAudioUrl.trim())
    || (typeof data.audioUrl === 'string' && data.audioUrl.trim())
    || null;
  const { url: playableAudioUrl } = useAssetDisplaySource(rawAudioSource);

  const isGenerating = data.isGenerating === true;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const generationError = (typeof data.generationError === 'string' && data.generationError.trim())
    || (typeof data.lastError === 'string' && data.lastError.trim())
    || null;

  const channelCatalog = useChannelAudioModelCatalog();
  const usableAudioCatalog = useMemo(() => channelCatalog.filter((entry) => entry.usable), [channelCatalog]);
  const isLegacyBuiltin = data.modelId === BUILTIN_SEEDAUDIO_MODEL_ID;
  const native = data.modelId && !isLegacyBuiltin ? resolveNativeChannelModel(data.modelId) : null;
  const channelEntry = native
    ? channelCatalog.find((entry) => entry.channelModelRef.profileId === native.profile.id && entry.modelId === native.model.id)
    : undefined;

  useEffect(() => {
    const firstUsable = usableAudioCatalog[0];
    if ((!data.modelId || isLegacyBuiltin) && firstUsable) {
      updateNodeData(id, { modelId: firstUsable.id });
    } else if (isLegacyBuiltin && !firstUsable) {
      updateNodeData(id, { modelId: '' });
    }
  }, [data.modelId, id, isLegacyBuiltin, updateNodeData, usableAudioCatalog]);

  const acceptsReference = useCallback(
    (reference: ComposerReference) => reference.kind === 'text' || reference.kind === 'video' || reference.kind === 'audio',
    [],
  );

  const activeComposerMode = data.audioComposerMode as AudioComposerMode | undefined;
  const channelMode = channelEntry ? selectAudioChannelMode(channelEntry.modes, activeComposerMode, data.channelModeId) ?? channelEntry.modes[0] : undefined;
  const channel: AudioChannelState | null = channelEntry && channelMode ? {
    entry: channelEntry,
    mode: channelMode,
    params: { ...modeParamDefaults(channelMode), ...(data.audioGenerationParams ?? {}) },
    slots: data.referenceSlots ?? {},
    references: references.all,
    onChange: (patch) => updateNodeData(id, patch),
  } : null;

  const pickChannelModel = (entry: ChannelAudioModelEntry) => {
    const selectedMode = selectAudioChannelMode(entry.modes, activeComposerMode);
    const mode = selectedMode ?? entry.modes[0];
    if (!mode) return;
    const declared = Boolean(declaredChannelModes(entry.modes));
    const kept = retainModeState(mode, (data.audioGenerationParams ?? {}), data.referenceSlots ?? {});
    updateNodeData(id, {
      modelId: entry.id,
      channelModeId: declared ? selectedMode?.mode.id : undefined,
      referenceSlots: declared ? kept.slots : undefined,
      audioGenerationParams: kept.params,
    });
  };

  const activeModeMeta = COMPOSER_MODES.find((m) => m.id === activeComposerMode) ?? COMPOSER_MODES[0];

  const textCount = references.all.filter((reference) => reference.kind === 'text').length;
  const videoCount = references.all.filter((reference) => reference.kind === 'video').length;
  const stale = useMemo(() => {
    if (!data.lastRunInputHash) return false;
    const current = currentAudioInputHash(id);
    return current !== null && current !== data.lastRunInputHash;
  }, [channelCatalog, data, id, references.all]);

  const status: NodeFrameStatus | null = isGenerating
    ? { kind: 'generating', startedAt }
    : data.modelId && !isLegacyBuiltin && !channelEntry
      ? { kind: 'error', label: t('node.aiAudio.unavailableModel') }
      : generationError
        ? { kind: 'error', label: generationError }
        : stale
          ? { kind: 'attention', label: t('node.aiAudio.staleResult') }
          : null;

  const badgeParts = [
    textCount ? t('node.aiText.textInputCount', { count: textCount }) : null,
    videoCount ? `已连入 ${videoCount} 段视频` : null,
  ].filter(Boolean).join(' · ');

  const totalDur = loadedDuration ?? (typeof data.durationSeconds === 'number' ? data.durationSeconds : 0);
  const playheadPct = totalDur > 0 ? Math.min(100, Math.max(0, (currentTime / totalDur) * 100)) : 0;

  const togglePlayback = async () => {
    const el = audioRef.current;
    if (!el || !playableAudioUrl) return;
    if (el.paused) {
      try { await el.play(); } catch { setIsPlaying(false); }
    } else {
      el.pause();
    }
  };

  return (
    <>
      <NodeFrame
        type={CANVAS_NODE_TYPES.aiAudio}
        selected={selected}
        icon={<AudioLines />}
        title={resolveNodeDisplayName(CANVAS_NODE_TYPES.aiAudio, data)}
        onRename={(displayName) => updateNodeData(id, { displayName })}
        meta={channel?.entry.modelLabel ?? '未配置音频模型'}
        status={status}
        badges={selected && <NodeVersionSelect nodeId={id} kind="audio" />}
        actions={showPayloadPreview ? (
          <button
            type="button"
            className="nodrag"
            aria-label={t('node.aiAudio.payloadDebug')}
            title={t('node.aiAudio.payloadDebug')}
            onClick={(event) => {
              event.stopPropagation();
              setPayloadOpen(true);
            }}
          >
            <Bug />
          </button>
        ) : null}
        variant="media"
        {...resolveNodeBox(CANVAS_NODE_TYPES.aiAudio, width, height, RESIZE)}
        resize={RESIZE}
      >
        <div className="relative flex h-full w-full flex-col justify-center">
          {playableAudioUrl ? (
            <div
              data-testid="ai-audio-inline-player"
              className="flex h-full w-full flex-col justify-center gap-2.5 bg-[#16171b] px-4 py-3"
            >
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  aria-label={isPlaying ? '暂停音频' : '播放音频'}
                  className="nodrag grid size-9 shrink-0 place-items-center rounded-full bg-[#00c1cd]/20 text-[#7ce8ef] transition hover:bg-[#00c1cd]/35"
                  onClick={(e) => {
                    e.stopPropagation();
                    void togglePlayback();
                  }}
                >
                  {isPlaying ? <Pause className="size-4" /> : <Play className="size-4 translate-x-[0.5px]" />}
                </button>
                <div className="relative flex h-9 min-w-0 flex-1 items-center gap-[2px] px-1" aria-hidden>
                  <span
                    className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-[#00c1cd]"
                    style={{ left: `${playheadPct}%` }}
                  />
                  {AUDIO_WAVE_BARS.map((h, idx) => {
                    const active = (idx / AUDIO_WAVE_BARS.length) * 100 <= playheadPct;
                    return (
                      <span
                        key={idx}
                        className={`min-w-[2px] flex-1 rounded-full ${active ? 'bg-[#00c1cd]' : 'bg-white/25'}`}
                        style={{ height: `${h}%` }}
                      />
                    );
                  })}
                </div>
                <span className="shrink-0 font-mono text-xs tabular-nums text-[#a0a0a8]">
                  {formatAudioSeconds(isPlaying ? currentTime : totalDur)}
                </span>
              </div>
              {draft.value ? (
                <p className="m-0 line-clamp-2 text-[11px] text-[#8e8e93]">{draft.value}</p>
              ) : null}
              <audio
                ref={audioRef}
                src={playableAudioUrl}
                preload="metadata"
                className="hidden"
                onLoadedMetadata={(e) => {
                  if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                    setLoadedDuration(e.currentTarget.duration);
                  }
                }}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => { setIsPlaying(false); setCurrentTime(0); }}
              />
            </div>
          ) : (
            <GeneratorFace
              kind="audio"
              generating={isGenerating}
              badge={badgeParts || null}
              caption={isGenerating ? '音频生成中...' : draft.value}
            />
          )}

          {isGenerating ? (
            <div
              data-testid="audio-node-generating-overlay"
              className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/65 p-4 text-center backdrop-blur-[2px]"
            >
              <Loader2 className="size-6 animate-spin text-[#00c1cd]" />
              <span className="text-xs font-medium text-white">音频生成中...</span>
              <button type="button" className="pointer-events-auto nodrag rounded px-2 py-1 text-xs text-white hover:bg-white/15"
                onClick={(event) => { event.stopPropagation(); cancelNodeGeneration(id); }}>取消</button>
            </div>
          ) : generationError ? (
            <div
              data-testid="audio-node-error-banner"
              className="nodrag absolute inset-x-2.5 bottom-2.5 z-30 flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-[#221416]/95 px-3 py-2 text-xs text-red-200 shadow-lg backdrop-blur-md"
            >
              <span className="line-clamp-2 flex-1 text-[11px]" title={generationError}>{generationError}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
                onClick={(event) => {
                  event.stopPropagation();
                  void submitNodeGeneration(id);
                }}
              >
                <RefreshCw className="size-3" />
                <span>{data.generationJobId || data.generationRetryResultUrl ? '查询原任务' : '重试'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </NodeFrame>
      <NodeComposer
        nodeId={id}
        open={selected}
        draft={draft}
        placeholder={activeModeMeta.placeholder}
        acceptsReference={acceptsReference}
        generateLabel={t('node.aiAudio.generate')}
        useCompactHeader
        compactHeaderActions={(
          <button
            type="button"
            data-testid="audio-optimize-prompt-btn"
            aria-label="优化提示词"
            title="优化提示词"
            className="canvas-action canvas-action--icon text-white/70 hover:text-white"
            onClick={() => {
              const next = optimizeAudioPromptText(draft.read());
              draft.flush(next);
              updateNodeData(id, { prompt: next });
            }}
          >
            <FilePlus2 className="size-3.5" />
          </button>
        )}
        params={(
          <AudioModelControls
            nodeId={id}
            selectedModelId={isLegacyBuiltin ? '' : (data.modelId ?? '')}
            channelCatalog={channelCatalog}
            channel={channel}
            onPickChannelModel={pickChannelModel}
            composerMode={activeComposerMode ?? 'effect'}
            onComposerModeChange={(audioComposerMode) => updateNodeData(id, {
              audioComposerMode,
              channelModeId: channelEntry && declaredChannelModes(channelEntry.modes)
                ? selectAudioChannelMode(channelEntry.modes, audioComposerMode, data.channelModeId)?.mode.id : undefined,
            })}
            voiceId={data.voiceId ?? null}
            onVoicePick={(voiceId) => updateNodeData(id, { voiceId })}
            speechRate={typeof data.speechRate === 'number' ? data.speechRate : 1}
            onSpeechRateChange={(speechRate) => updateNodeData(id, { speechRate, audioGenerationParams: { ...(data.audioGenerationParams ?? {}), speechRate } })}
            smartMode={(data.audioSmartMode as 'smart' | 'custom' | undefined) ?? 'smart'}
            onSmartModeChange={(audioSmartMode) => updateNodeData(id, { audioSmartMode })}
            customDurationSec={typeof data.audioCustomDurationSec === 'number' ? data.audioCustomDurationSec : 5}
            onCustomDurationChange={(audioCustomDurationSec) => updateNodeData(id, { audioCustomDurationSec })}
          />
        )}
      />
      <PayloadPreviewDialog nodeId={id} open={payloadOpen} onClose={() => setPayloadOpen(false)} />
    </>
  );
});

AiAudioNode.displayName = 'AiAudioNode';
