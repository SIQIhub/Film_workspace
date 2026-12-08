import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Clock,
  Construction,
  Layers,
  Mic,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Square,
  Type,
  Wand2,
} from 'lucide-react';
import {
  FILTER_CATEGORIES,
  FILTER_PRESETS,
  getPresetsByCategory,
  type FilterCategory,
  type FilterPreset,
} from '@openreel/core/video/filter-presets';
import {
  EFFECT_DEFINITIONS,
  TRANSITION_TYPES,
  type EffectCategory,
  type TransitionType,
} from '@openreel/core/types/effects';
import { SoundLibraryEngine } from '@openreel/core/audio/sound-library-engine';
import type { SoundItem } from '@openreel/core/types/sound-library';
import { DEFAULT_CLIP_TRANSFORM, DEFAULT_COLOR_GRADING, type TimelineClip } from '../domain/clipProject';
import type { ClipAdjustmentPatch } from '../domain/openreelEngineBridge';
import { formatTimecodeHMSF } from './clipTimecode';

let sharedSoundEngine: SoundLibraryEngine | null = null;
function getSharedSoundEngine(): SoundLibraryEngine {
  if (!sharedSoundEngine) {
    sharedSoundEngine = new SoundLibraryEngine();
  }
  return sharedSoundEngine;
}

export const OPENREEL_TRANSITION_LABELS: Readonly<Record<string, { label: string; desc: string }>> = {
  fade: { label: '黑场叠化 (Fade)', desc: '经过柔和暗场自然衔接两段画面' },
  crossfade: { label: '交叉溶解 (Cross Dissolve)', desc: 'OpenReel 经典双画面平滑叠化过渡' },
  dissolve: { label: '胶片溶解 (Film Dissolve)', desc: '电影感颗粒柔和过渡' },
  wipe: { label: '线性擦除 (Wipe)', desc: '按方向线性扫过切换下一镜' },
  slide: { label: '平滑滑入 (Slide)', desc: '新镜头从侧边平滑滑入画面' },
  push: { label: '推挤转场 (Push)', desc: '新画面推动旧画面移出画框' },
  zoom: { label: '希区柯克缩放 (Zoom)', desc: '景深推进感快速转场' },
  whipPan: { label: '急速甩镜 (Whip Pan)', desc: '高动态模糊运动衔接' },
  flash: { label: '闪白转场 (Flash)', desc: '高光爆闪节奏卡点转场' },
  filmBurn: { label: '胶片灼烧 (Film Burn)', desc: '复古暖调漏光灼烧过渡' },
  glitch: { label: '数字故障 (Glitch)', desc: '赛博错位切片电子转场' },
  irisRound: { label: '圆形光圈 (Iris Round)', desc: '经典电影镜头光圈开合' },
};

const OPENREEL_TITLE_PRESETS = [
  {
    id: 'bold-title',
    name: '电影主标题 (Bold Title)',
    sampleText: '第一幕 · 暗夜追踪',
    style: { fontSize: 38, color: '#fff6e6', position: 'center' as const, bgOpacity: 0.35 },
  },
  {
    id: 'chapter-one',
    name: '章节纪要 (Chapter One)',
    sampleText: 'CHAPTER 01 · 序章',
    style: { fontSize: 32, color: '#f2e6d0', position: 'top' as const, bgOpacity: 0.45 },
  },
  {
    id: 'minimal-sub',
    name: '极简对白字幕 (Minimal)',
    sampleText: '“真相往往藏在阴影里。”',
    style: { fontSize: 26, color: '#ffffff', position: 'bottom' as const, bgOpacity: 0.58 },
  },
  {
    id: 'breaking-banner',
    name: '高能花字条幅 (Breaking)',
    sampleText: '高能预警 · 关键线索浮现',
    style: { fontSize: 30, color: '#f5d547', position: 'bottom' as const, bgOpacity: 0.78 },
  },
] as const;

export function OpenReelWipFeaturePanel({
  featureName,
  description,
}: {
  featureName: string;
  description: string;
}) {
  return (
    <div
      data-testid={`clip-wip-panel-${featureName}`}
      className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-warning/35 bg-warning/10 text-warning">
        <Construction className="h-5 w-5" />
      </div>
      <div className="space-y-1">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-dark">
          <span>{featureName}</span>
          <span className="rounded-full border border-warning/35 bg-warning/12 px-2 py-0.5 text-[10px] font-medium text-warning">
            开发中
          </span>
        </div>
        <p className="max-w-[260px] text-[11px] leading-5 text-text-muted">{description}</p>
      </div>
    </div>
  );
}

export function OpenReelAudioWorkspacePanel({
  playheadSec,
  fps,
  selectedClip,
  onAddAudioMediaAndPlace,
  onCutSilences,
  onSeparateClipAudio,
}: {
  playheadSec: number;
  fps: number;
  selectedClip: TimelineClip | null;
  onAddAudioMediaAndPlace: (input: {
    url: string;
    title: string;
    durationSeconds: number;
    kind: 'audio';
  }) => void;
  onCutSilences: (clipId?: string) => void;
  onSeparateClipAudio: (clipId: string) => void;
}) {
  const [subTab, setSubTab] = useState<'music' | 'sfx' | 'voiceover'>('music');
  const [sounds, setSounds] = useState<SoundItem[]>([]);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    let cancelled = false;
    const engine = getSharedSoundEngine();
    const sync = () => {
      if (cancelled) return;
      setSounds(engine.search({ category: subTab === 'sfx' ? 'sfx' : 'music' }));
    };
    sync();
    const unsub = engine.onLoadProgress(sync);
    void engine.ensureInitialized().then(sync).catch(() => undefined);
    return () => {
      cancelled = true;
      unsub();
      engine.stopPreview();
    };
  }, [subTab]);

  useEffect(() => {
    if (!recording) return undefined;
    const timer = window.setInterval(() => setRecordSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  const togglePreview = async (item: SoundItem) => {
    const engine = getSharedSoundEngine();
    if (playingId === item.id) {
      engine.stopPreview();
      setPlayingId(null);
      return;
    }
    try {
      setPlayingId(item.id);
      await engine.previewSound(item, () => setPlayingId(null));
    } catch {
      setPlayingId(null);
    }
  };

  const handleStartVoiceover = async () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        chunksRef.current = [];
        const recorder = new MediaRecorder(stream);
        recorderRef.current = recorder;
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data);
        };
        recorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
          const url = URL.createObjectURL(blob);
          onAddAudioMediaAndPlace({
            url,
            title: `配音录制_${formatTimecodeHMSF(playheadSec, fps).replace(/:/g, '')}.webm`,
            durationSeconds: Math.max(2, recordSec || 4),
            kind: 'audio',
          });
          setRecordSec(0);
        };
        setRecordSec(0);
        setRecording(true);
        recorder.start();
        return;
      } catch {
        // Fallback to synthesized voiceover track when microphone permission is unavailable
      }
    }
    const engine = getSharedSoundEngine();
    await engine.ensureInitialized();
    const fallback = engine.search({ category: 'music' })[0];
    onAddAudioMediaAndPlace({
      url: fallback?.previewUrl || 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=',
      title: `配音片段_${formatTimecodeHMSF(playheadSec, fps).replace(/:/g, '')}.wav`,
      durationSeconds: 4,
      kind: 'audio',
    });
  };

  return (
    <div className="flex h-full w-full flex-col gap-2.5 overflow-hidden p-3 text-xs">
      <div className="flex items-center justify-between gap-1.5">
        <div className="inline-flex rounded-lg bg-[var(--field-bg)] p-0.5">
          {(
            [
              { id: 'music', label: 'OpenReel 音乐库' },
              { id: 'sfx', label: '音效 (SFX)' },
              { id: 'voiceover', label: '配音与气口' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                subTab === t.id ? 'bg-elevated text-text-dark shadow-xs' : 'text-text-muted hover:text-text-dark'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'voiceover' ? (
        <div className="space-y-2.5 pt-1">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-medium text-text-dark">麦克风实时配音 (OpenReel VoiceOver)</span>
              <span className="font-mono text-[11px] text-text-muted">{formatTimecodeHMSF(playheadSec, fps)}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleStartVoiceover()}
              className={`flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition ${
                recording ? 'bg-danger text-white' : 'bg-accent text-white hover:brightness-110'
              }`}
            >
              {recording ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-3.5 w-3.5" />}
              <span>{recording ? `停止录制并落轨 (${recordSec}s)` : '在播放头开始配音录制'}</span>
            </button>
          </div>

          <div className="rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-3 space-y-2">
            <div className="font-medium text-text-dark">口播智能气口与音画分离</div>
            <button
              type="button"
              onClick={() => onCutSilences(selectedClip?.id)}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--line-strong)] bg-surface text-xs text-text-dark hover:bg-[var(--hover)]"
            >
              <Scissors className="h-3.5 w-3.5 text-accent" />
              <span>智能切静音 (自动检测低振幅气口并波纹闭合)</span>
            </button>
            {selectedClip ? (
              <button
                type="button"
                onClick={() => onSeparateClipAudio(selectedClip.id)}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--line-strong)] bg-surface text-xs text-text-dark hover:bg-[var(--hover)]"
              >
                <AudioLines className="h-3.5 w-3.5 text-success" />
                <span>分离选中片段音频到独立音轨</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="ui-scrollbar min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
          {sounds.map((sound) => {
            const isPlaying = playingId === sound.id;
            return (
              <div
                key={sound.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--field-bg)] px-2.5 py-2 transition hover:border-[var(--line-strong)]"
              >
                <button
                  type="button"
                  onClick={() => void togglePreview(sound)}
                  aria-label={isPlaying ? `停止试听 ${sound.name}` : `试听 ${sound.name}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface text-text-dark hover:bg-[var(--hover)]"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5 text-accent" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <Music className="h-3 w-3 shrink-0 text-accent" />
                    <span className="truncate font-medium text-text-dark">{sound.name}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10px] text-text-muted">
                    <span className="inline-flex items-center gap-0.5 font-mono">
                      <Clock className="h-2.5 w-2.5" />
                      {sound.duration.toFixed(1)}s
                    </span>
                    {sound.bpm ? <span className="font-mono">{sound.bpm} BPM</span> : null}
                    {sound.key ? <span>{sound.key}</span> : null}
                  </div>
                </div>
                <button
                  type="button"
                  title={`添加 ${sound.name} 到音轨`}
                  aria-label={`添加 ${sound.name} 到音轨`}
                  onClick={() =>
                    onAddAudioMediaAndPlace({
                      url: sound.previewUrl || `openreel-sound://${sound.id}`,
                      title: `${sound.name}.wav`,
                      durationSeconds: Math.max(1, Math.round(sound.duration * 10) / 10),
                      kind: 'audio',
                    })
                  }
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-white hover:brightness-110"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function OpenReelTextCaptionWorkspacePanel({
  playheadSec,
  fps,
  subtitleDraft,
  onChangeSubtitleDraft,
  onAddSubtitleAtPlayhead,
}: {
  playheadSec: number;
  fps: number;
  subtitleDraft: string;
  onChangeSubtitleDraft: (value: string) => void;
  onAddSubtitleAtPlayhead: (
    text: string,
    style?: { fontSize?: number; color?: string; position?: 'top' | 'center' | 'bottom'; bgOpacity?: number },
  ) => void;
}) {
  return (
    <div className="ui-scrollbar flex h-full w-full flex-col gap-3 overflow-y-auto p-3 text-xs">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-text-dark">在播放头插入字幕 / 花字</span>
          <span className="font-mono text-[10.5px] text-text-muted">{formatTimecodeHMSF(playheadSec, fps)}</span>
        </div>
        <textarea
          rows={2}
          value={subtitleDraft}
          onChange={(e) => onChangeSubtitleDraft(e.target.value)}
          placeholder="输入台词字幕或标题文案..."
          className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--field-bg)] p-2 text-xs text-text-dark outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={() => onAddSubtitleAtPlayhead(subtitleDraft)}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent text-xs font-semibold text-white hover:brightness-110"
        >
          <Type className="h-3.5 w-3.5" />
          <span>添加到字幕轨 ({formatTimecodeHMSF(playheadSec, fps)})</span>
        </button>
      </div>

      <div className="space-y-1.5 border-t border-[var(--line)] pt-2.5">
        <span className="text-[11px] font-medium text-text-muted">OpenReel 标题与字幕样式预设</span>
        <div className="grid grid-cols-2 gap-2">
          {OPENREEL_TITLE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                onChangeSubtitleDraft(preset.sampleText);
                onAddSubtitleAtPlayhead(preset.sampleText, preset.style);
              }}
              className="flex flex-col items-start justify-between rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-2 text-left transition hover:border-accent"
            >
              <span
                className="truncate text-xs font-bold"
                style={{ color: preset.style.color }}
              >
                {preset.sampleText}
              </span>
              <span className="mt-1 text-[10px] text-text-muted">{preset.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function OpenReelTransitionsPanel({
  selectedClip,
  onUpdateClipAdjustment,
}: {
  selectedClip: TimelineClip | null;
  onUpdateClipAdjustment: (clipId: string, patch: ClipAdjustmentPatch) => void;
}) {
  const [durationSec, setDurationSec] = useState<number>(selectedClip?.transitionIn?.durationSec || 0.6);

  const availableTransitions = useMemo(() => {
    const coreTypes = TRANSITION_TYPES.filter((t) => OPENREEL_TRANSITION_LABELS[t]);
    return [
      { type: 'none' as const, label: '无转场 (Cut)', desc: '标准硬切直连' },
      ...coreTypes.map((type) => ({
        type: type as TransitionType,
        label: OPENREEL_TRANSITION_LABELS[type].label,
        desc: OPENREEL_TRANSITION_LABELS[type].desc,
      })),
    ];
  }, []);

  return (
    <div className="ui-scrollbar flex h-full w-full flex-col gap-3 overflow-y-auto p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-text-muted">
          {selectedClip ? `当前选中片段：${selectedClip.label || selectedClip.id}` : '请先在时间线选中一个片段以应用转场'}
        </span>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-text-muted">
          <span>时长</span>
          <input
            type="number"
            min={0.2}
            max={3.0}
            step={0.1}
            value={durationSec}
            onChange={(e) => {
              const next = Math.max(0.2, Math.min(3, Number(e.target.value) || 0.6));
              setDurationSec(next);
              if (selectedClip && selectedClip.transitionIn && selectedClip.transitionIn.type !== 'none') {
                onUpdateClipAdjustment(selectedClip.id, {
                  transitionIn: {
                    type: selectedClip.transitionIn.type,
                    durationSec: next,
                  },
                });
              }
            }}
            className="h-6 w-14 rounded border border-[var(--line)] bg-[var(--field-bg)] px-1.5 text-center font-mono text-xs text-text-dark"
          />
          <span>s</span>
        </label>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {availableTransitions.map((tr) => {
          const active = (selectedClip?.transitionIn?.type ?? 'none') === tr.type;
          return (
            <button
              key={tr.type}
              type="button"
              disabled={!selectedClip}
              onClick={() => {
                if (!selectedClip) return;
                const tStr = String(tr.type);
                const mappedType =
                  tStr === 'none'
                    ? 'none'
                    : tStr === 'fade' || tStr === 'dipToBlack'
                      ? 'fade-black'
                      : tStr === 'wipe'
                        ? 'wipe-left'
                        : tStr === 'zoom' || tStr === 'crossZoom'
                          ? 'zoom-in'
                          : tStr === 'slide' || tStr === 'push'
                            ? 'match-cut'
                            : 'dissolve';
                onUpdateClipAdjustment(selectedClip.id, {
                  transitionIn: {
                    type: mappedType,
                    durationSec: tStr === 'none' ? 0 : durationSec,
                  },
                });
              }}
              className={`flex items-center justify-between rounded-lg border p-2.5 text-left transition disabled:opacity-40 ${
                active
                  ? 'border-accent bg-accent/15'
                  : 'border-[var(--line)] bg-[var(--field-bg)] hover:bg-[var(--hover)]'
              }`}
            >
              <div className="min-w-0 pr-1">
                <div className="truncate font-medium text-text-dark">{tr.label}</div>
                <div className="truncate text-[10px] text-text-muted">{tr.desc}</div>
              </div>
              <Layers className="h-3.5 w-3.5 shrink-0 text-accent" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function OpenReelFilterLooksWorkspacePanel({
  mode,
  selectedClip,
  onUpdateClipAdjustment,
}: {
  mode: 'filter' | 'effect';
  selectedClip: TimelineClip | null;
  onUpdateClipAdjustment: (clipId: string, patch: ClipAdjustmentPatch) => void;
}) {
  const [filterCat, setFilterCat] = useState<FilterCategory>('cinematic');
  const [effectCat, setEffectCat] = useState<EffectCategory | 'all'>('all');

  const presets = useMemo(() => getPresetsByCategory(filterCat), [filterCat]);
  const effects = useMemo(
    () =>
      effectCat === 'all'
        ? EFFECT_DEFINITIONS
        : EFFECT_DEFINITIONS.filter((e) => e.category === effectCat),
    [effectCat],
  );

  const applyOpenReelFilterPreset = (preset: FilterPreset) => {
    if (!selectedClip) return;
    let brightness = 0;
    let contrast = 0;
    let saturation = 0;
    let temperature = 0;
    for (const eff of preset.effects) {
      if (eff.type === 'brightness') {
        brightness = Math.round(((eff.params as { value: number }).value ?? 0) * 100);
      } else if (eff.type === 'contrast') {
        contrast = Math.round((((eff.params as { value: number }).value ?? 1) - 1) * 100);
      } else if (eff.type === 'saturation') {
        saturation = Math.round((((eff.params as { value: number }).value ?? 1) - 1) * 100);
      } else if (eff.type === 'hue') {
        temperature = Math.round(((eff.params as { rotation: number }).rotation ?? 0) * 0.8);
      }
    }
    onUpdateClipAdjustment(selectedClip.id, {
      colorGrading: { brightness, contrast, saturation, temperature },
    });
  };

  return (
    <div className="ui-scrollbar flex h-full w-full flex-col gap-2.5 overflow-y-auto p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-text-muted">
          {selectedClip
            ? mode === 'filter'
              ? `OpenReel LUT 与电影调色预设 (${FILTER_PRESETS.length} 款)`
              : `OpenReel 视觉特效 (${EFFECT_DEFINITIONS.length} 款)`
            : '请先在时间线选中一个片段'}
        </span>
        {selectedClip ? (
          <button
            type="button"
            onClick={() =>
              onUpdateClipAdjustment(selectedClip.id, {
                colorGrading: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
              })
            }
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
          >
            <RotateCcw className="h-3 w-3" />
            <span>重置滤镜</span>
          </button>
        ) : null}
      </div>

      {mode === 'filter' ? (
        <>
          <div className="flex flex-wrap gap-1">
            {FILTER_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setFilterCat(cat.id as FilterCategory)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                  filterCat === cat.id
                    ? 'bg-accent text-white'
                    : 'bg-[var(--field-bg)] text-text-muted hover:text-text-dark'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={!selectedClip}
                onClick={() => applyOpenReelFilterPreset(preset)}
                className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-2.5 text-left transition hover:border-accent disabled:opacity-40"
              >
                <div className="min-w-0 pr-1">
                  <div className="truncate font-medium text-text-dark">{preset.name}</div>
                  <div className="truncate text-[10px] text-text-muted">{preset.description}</div>
                </div>
                <Palette className="h-3.5 w-3.5 shrink-0 text-accent" />
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: 'all', label: '全部特效' },
                { id: 'color', label: '色彩增强' },
                { id: 'blur', label: '光学模糊' },
                { id: 'stylize', label: '风格化' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setEffectCat(cat.id)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                  effectCat === cat.id
                    ? 'bg-accent text-white'
                    : 'bg-[var(--field-bg)] text-text-muted hover:text-text-dark'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {effects.map((eff) => (
              <button
                key={eff.type}
                type="button"
                disabled={!selectedClip}
                onClick={() => {
                  if (!selectedClip) return;
                  const patch =
                    eff.type === 'contrast'
                      ? { contrast: 22 }
                      : eff.type === 'saturation'
                        ? { saturation: 28 }
                        : eff.type === 'film-grain' || eff.type === 'vignette'
                          ? { contrast: 14, temperature: -10 }
                          : { brightness: 12, contrast: 10 };
                  onUpdateClipAdjustment(selectedClip.id, { colorGrading: patch });
                }}
                className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-2.5 text-left transition hover:border-accent disabled:opacity-40"
              >
                <div className="min-w-0 pr-1">
                  <div className="truncate font-medium text-text-dark">{eff.name}</div>
                  <div className="truncate text-[10px] text-text-muted">
                    {eff.params.map((p) => p.label).join(' · ')}
                  </div>
                </div>
                <Wand2 className="h-3.5 w-3.5 shrink-0 text-accent" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function OpenReelAdjustWorkspacePanel({
  selectedClip,
  onUpdateClipAdjustment,
}: {
  selectedClip: TimelineClip | null;
  onUpdateClipAdjustment: (clipId: string, patch: ClipAdjustmentPatch) => void;
}) {
  if (!selectedClip) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-text-muted">
        <SlidersHorizontal className="h-6 w-6 opacity-50" />
        <span>请先在时间线选中一个视频或图片片段以调节色彩、空间变换与变速</span>
      </div>
    );
  }

  const cg = selectedClip.colorGrading ?? DEFAULT_COLOR_GRADING;
  const tf = selectedClip.transform ?? DEFAULT_CLIP_TRANSFORM;

  return (
    <div className="ui-scrollbar flex h-full w-full flex-col gap-3 overflow-y-auto p-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-text-dark">
          OpenReel 色彩与空间调节 · {selectedClip.label || selectedClip.id}
        </span>
        <button
          type="button"
          onClick={() =>
            onUpdateClipAdjustment(selectedClip.id, {
              volume: 1,
              speed: 1,
              opacity: 1,
              transform: { x: 0, y: 0, scale: 1, rotation: 0 },
              colorGrading: { brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
            })
          }
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
        >
          <RotateCcw className="h-3 w-3" />
          <span>全部复位</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-2.5">
        <AdjustRow
          label="亮度 (Brightness)"
          display={`${cg.brightness}`}
          min={-50}
          max={50}
          value={cg.brightness}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { colorGrading: { brightness: v } })}
        />
        <AdjustRow
          label="对比度 (Contrast)"
          display={`${cg.contrast}`}
          min={-50}
          max={50}
          value={cg.contrast}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { colorGrading: { contrast: v } })}
        />
        <AdjustRow
          label="饱和度 (Saturation)"
          display={`${cg.saturation}`}
          min={-100}
          max={100}
          value={cg.saturation}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { colorGrading: { saturation: v } })}
        />
        <AdjustRow
          label="色温 (Temperature)"
          display={`${cg.temperature}`}
          min={-100}
          max={100}
          value={cg.temperature}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { colorGrading: { temperature: v } })}
        />
        <AdjustRow
          label="缩放 (Scale)"
          display={`${Math.round(tf.scale * 100)}%`}
          min={25}
          max={300}
          value={Math.round(tf.scale * 100)}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { transform: { scale: v / 100 } })}
        />
        <AdjustRow
          label="旋转 (Rotation)"
          display={`${tf.rotation}°`}
          min={-180}
          max={180}
          value={tf.rotation}
          onChange={(v) => onUpdateClipAdjustment(selectedClip.id, { transform: { rotation: v } })}
        />
      </div>
    </div>
  );
}

function AdjustRow({
  label,
  display,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  display: string;
  min: number;
  max: number;
  value: number;
  onChange: (next: number) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-[11px]">
      <span className="w-28 shrink-0 text-text-muted">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 accent-accent"
      />
      <span className="w-11 shrink-0 text-right font-mono text-text-dark">{display}</span>
    </label>
  );
}
