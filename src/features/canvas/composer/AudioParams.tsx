import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, ChevronDown, Gem, Heart, SlidersHorizontal, UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PopoverSurface, UiButton, UiModal, anchorAbove, type MenuAnchor } from '@/components/ui';
import { BUILTIN_SEEDAUDIO_MODEL_ID } from '@/features/canvas/application/generation/audioGeneration';
import type { ChannelAudioModelEntry } from '@/features/channels/application/audioModelCatalog';
import { retainModeState, type ResolvedMode } from '@/features/channels/application/modelModes';
import { DeclaredParameters } from '@/features/channels/ui/DeclaredParameters';
import { ChannelModeSections, declaredChannelModes } from './ChannelModeSections';
import { mergeProtectedAtoms } from './protectedAtoms';
import type { ComposerReference } from './useNodeReferences';

export type AudioComposerMode = 'effect' | 'tts' | 'video_dubbing' | 'music';

export interface AudioChannelState {
  entry: ChannelAudioModelEntry;
  mode: ResolvedMode;
  params: Record<string, unknown>;
  slots: Record<string, string[]>;
  references: readonly ComposerReference[];
  onChange(patch: { channelModeId?: string; referenceSlots?: Record<string, string[]>; audioGenerationParams?: Record<string, unknown> }): void;
}

export interface ChannelVoiceOption {
  id: string;
  name: string;
  paramKey?: string;
}

export const COMPOSER_MODES: Array<{ id: AudioComposerMode; label: string; placeholder: string }> = [
  { id: 'effect', label: '音频生成', placeholder: '描述想生成的声音' },
  { id: 'tts', label: '文本朗读', placeholder: '输入要朗读的文本，或连接文本节点作为输入' },
  { id: 'video_dubbing', label: '视频配音', placeholder: '描述配音风格或情绪，可连接视频与台词节点' },
  { id: 'music', label: '音乐生成', placeholder: '描述音乐曲风、乐器编配与情绪氛围' },
];

const VOICE_PARAM_KEYS = ['voice', 'voice_id', 'voiceId', 'voice_key', 'voiceKey', 'speaker'] as const;
const VOICE_FAV_STORAGE_KEY = 'osc:tts-voice-favorites:v1';

export function extractChannelVoiceParam(channel: AudioChannelState | null): {
  paramKey: string | null;
  currentValue: string;
  options: ChannelVoiceOption[];
} {
  if (!channel) return { paramKey: null, currentValue: '', options: [] };
  const voiceParam = channel.mode.params.find((param) =>
    (VOICE_PARAM_KEYS as readonly string[]).includes(param.key),
  );
  if (!voiceParam) return { paramKey: null, currentValue: '', options: [] };

  const paramKey = voiceParam.key;
  const rawOptions = (voiceParam as { options?: unknown; enum?: unknown }).options
    ?? (voiceParam as { enum?: unknown }).enum;
  const options: ChannelVoiceOption[] = [];
  const seen = new Set<string>();

  if (Array.isArray(rawOptions)) {
    for (const item of rawOptions) {
      if (typeof item === 'string' && item.trim()) {
        const id = item.trim();
        if (!seen.has(id)) {
          seen.add(id);
          options.push({ id, name: id, paramKey });
        }
      } else if (item && typeof item === 'object') {
        const rec = item as { value?: unknown; id?: unknown; label?: unknown; name?: unknown };
        const id = String(rec.value ?? rec.id ?? '').trim();
        const name = String(rec.label ?? rec.name ?? id).trim();
        if (id && !seen.has(id)) {
          seen.add(id);
          options.push({ id, name: name || id, paramKey });
        }
      }
    }
  }

  if (options.length === 0 && typeof voiceParam.default === 'string' && voiceParam.default.trim()) {
    const defId = voiceParam.default.trim();
    options.push({ id: defId, name: defId, paramKey });
  }

  const rawCurrent = channel.params[paramKey] ?? voiceParam.default ?? '';
  const currentValue = typeof rawCurrent === 'string' ? rawCurrent.trim() : '';

  return { paramKey, currentValue, options };
}

export function AudioComposerModeSwitch({ value, onChange }: {
  value: AudioComposerMode;
  onChange(next: AudioComposerMode): void;
}) {
  const [open, setOpen] = useState(false);
  const current = COMPOSER_MODES.find((m) => m.id === value) ?? COMPOSER_MODES[0];

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid="audio-mode-dropdown-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        className="composer-chip shrink-0 whitespace-nowrap"
        onClick={() => setOpen((o) => !o)}
      >
        <AudioLines className="size-3.5 text-white/85" />
        <span>{current.label}</span>
        <ChevronDown className="size-3 opacity-70" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="音频生成模式"
          className="nodrag nopan absolute bottom-9 left-0 z-50 w-[148px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-xs text-white shadow-2xl"
        >
          {COMPOSER_MODES.map((mode) => {
            const active = mode.id === value;
            return (
              <button
                key={mode.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors ${
                  active ? 'bg-white/10 font-medium text-white' : 'text-white/80 hover:bg-white/[0.06] hover:text-white'
                }`}
                onClick={() => {
                  onChange(mode.id);
                  setOpen(false);
                }}
              >
                <span>{mode.label}</span>
                {active ? <Check className="size-3.5 text-white" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function TtsVoiceLibraryModal({
  open,
  value,
  voices = [],
  speechRate,
  favorites,
  onClose,
  onPick,
  onSpeechRateChange,
  onToggleFavorite,
}: {
  open: boolean;
  value?: string | null;
  voices?: readonly ChannelVoiceOption[];
  speechRate: number;
  favorites: ReadonlySet<string>;
  onClose(): void;
  onPick(voiceId: string): void;
  onSpeechRateChange(next: number): void;
  onToggleFavorite(voiceId: string): void;
}) {
  const [keyword, setKeyword] = useState('');
  const [customVoiceId, setCustomVoiceId] = useState(value ?? '');
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  useEffect(() => {
    setCustomVoiceId(value ?? '');
  }, [value, open]);

  const filtered = useMemo(() => voices.filter((item) => {
    if (favoritesOnly && !favorites.has(item.id)) return false;
    if (keyword.trim()) {
      const q = keyword.trim().toLowerCase();
      if (!item.name.toLowerCase().includes(q) && !item.id.toLowerCase().includes(q)) return false;
    }
    return true;
  }), [favorites, favoritesOnly, keyword, voices]);

  return (
    <UiModal
      isOpen={open}
      title="TTS 音色库"
      onClose={onClose}
      widthClassName="w-[min(94vw,720px)]"
      footer={<UiButton variant="primary" onClick={onClose}>完成</UiButton>}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="ui-input flex-1"
            placeholder="搜索当前渠道声明音色"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <button
            type="button"
            className="composer-chip"
            data-active={favoritesOnly || undefined}
            onClick={() => setFavoritesOnly((v) => !v)}
          >
            仅看收藏
          </button>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-black/15 p-2.5 text-xs">
          <span className="shrink-0 text-text-muted">渠道音色 ID</span>
          <input
            aria-label="自定义渠道音色 ID"
            className="ui-input flex-1"
            placeholder="输入渠道支持的 voice / speaker 标识（如 alloy、BV001_streaming）"
            value={customVoiceId}
            onChange={(e) => setCustomVoiceId(e.target.value)}
          />
          <UiButton
            size="sm"
            variant="secondary"
            disabled={!customVoiceId.trim()}
            onClick={() => onPick(customVoiceId.trim())}
          >
            应用 ID
          </UiButton>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span>语速 {speechRate.toFixed(2)}x</span>
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.05}
            value={speechRate}
            onChange={(event) => onSpeechRateChange(Number(event.target.value))}
            className="min-w-[180px]"
            aria-label="语速"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-lg border border-border/50 p-4 text-center text-xs text-text-muted">
            {voices.length === 0
              ? '当前所选音频渠道未声明固定枚举音色列表，可在上方直接输入该渠道支持的音色 ID，或连接参考音频节点进行克隆配音。'
              : '没有匹配的渠道音色选项。'}
          </div>
        ) : (
          <div className="grid max-h-[360px] grid-cols-2 gap-2 overflow-y-auto">
            {filtered.map((voice) => (
              <article
                key={voice.id}
                className={`rounded-lg border p-3 ${value === voice.id ? 'border-primary bg-primary/5' : 'border-border/60'}`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <strong className="truncate text-sm">{voice.name}</strong>
                  <button
                    type="button"
                    className="composer-chip composer-chip--icon"
                    aria-label="收藏"
                    onClick={() => onToggleFavorite(voice.id)}
                  >
                    <Heart className={favorites.has(voice.id) ? 'fill-current text-primary' : ''} />
                  </button>
                </div>
                <p className="font-mono text-[11px] text-text-muted">{voice.id}</p>
                <div className="mt-2 flex justify-end gap-2">
                  <UiButton
                    size="sm"
                    variant={value === voice.id ? 'primary' : 'secondary'}
                    onClick={() => onPick(voice.id)}
                  >
                    使用
                  </UiButton>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </UiModal>
  );
}

export function AudioModelControls({
  selectedModelId,
  channelCatalog,
  channel,
  onPickChannelModel,
  composerMode,
  onComposerModeChange,
  nodeId: _nodeId,
  speechRate,
  onSpeechRateChange,
  voiceId,
  onVoicePick,
  smartMode,
  onSmartModeChange,
  customDurationSec,
  onCustomDurationChange,
}: {
  selectedModelId?: string | null;
  channelCatalog: readonly ChannelAudioModelEntry[];
  channel: AudioChannelState | null;
  onPickChannelModel(entry: ChannelAudioModelEntry): void;
  onPickBuiltinModel?(): void;
  composerMode?: AudioComposerMode;
  onComposerModeChange?(mode: AudioComposerMode): void;
  nodeId?: string;
  speechRate?: number;
  onSpeechRateChange?(next: number): void;
  voiceId?: string | null;
  onVoicePick?(voiceId: string): void;
  smartMode?: 'smart' | 'custom';
  onSmartModeChange?(mode: 'smart' | 'custom'): void;
  customDurationSec?: number;
  onCustomDurationChange?(sec: number): void;
  onOptimizePrompt?(): void;
}) {
  const { t } = useTranslation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [smartMenuOpen, setSmartMenuOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem(VOICE_FAV_STORAGE_KEY);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch { /* ignore */ }
    return new Set();
  });

  const effectiveSmartMode = smartMode ?? 'smart';
  const effectiveDuration = typeof customDurationSec === 'number' && customDurationSec > 0 ? customDurationSec : 5;
  const modes = channel ? declaredChannelModes(channel.entry.modes) : null;
  const hasSettings = Boolean(channel && (modes || channel.mode.params.length || channel.mode.slots.length));
  const activeComposerMode = composerMode ?? 'effect';
  const voiceParamInfo = useMemo(() => extractChannelVoiceParam(channel), [channel]);
  const effectiveVoiceId = voiceParamInfo.currentValue || (voiceId ?? '');
  const activeVoiceName = voiceParamInfo.options.find((v) => v.id === effectiveVoiceId)?.name
    ?? (effectiveVoiceId || null);

  const usableCatalog = channelCatalog.filter((entry) => entry.usable);
  const activeModelLabel = channel?.entry.modelLabel
    ?? (selectedModelId && selectedModelId !== BUILTIN_SEEDAUDIO_MODEL_ID ? selectedModelId : '未配置音频模型');

  const showSmartDuration = activeComposerMode === 'effect' || activeComposerMode === 'music';
  const showVoicePicker = (
    activeComposerMode === 'tts'
    || activeComposerMode === 'video_dubbing'
    || Boolean(voiceParamInfo.paramKey)
  ) && Boolean(onVoicePick || voiceParamInfo.paramKey);

  const handleVoicePick = (nextVoiceId: string) => {
    onVoicePick?.(nextVoiceId);
    if (channel && voiceParamInfo.paramKey) {
      channel.onChange({
        audioGenerationParams: {
          ...channel.params,
          [voiceParamInfo.paramKey]: nextVoiceId,
        },
      });
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {onComposerModeChange ? <AudioComposerModeSwitch value={activeComposerMode} onChange={onComposerModeChange} /> : null}

      <div className="relative shrink-0">
        <button
          type="button"
          data-testid="audio-model-picker-trigger"
          aria-haspopup="menu"
          aria-expanded={modelMenuOpen}
          className="composer-chip shrink-0 whitespace-nowrap"
          onClick={() => setModelMenuOpen((o) => !o)}
        >
          <Gem className="size-3.5 text-[#38bdf8]" />
          <span>{activeModelLabel}</span>
          <ChevronDown className="size-3 opacity-70" />
        </button>
        {modelMenuOpen ? (
          <div
            role="menu"
            aria-label="选择音频生成模型"
            className="nodrag nopan absolute bottom-9 left-0 z-50 w-[220px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-xs text-white shadow-2xl"
          >
            {usableCatalog.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-white/55">
                暂未配置可用音频渠道，请前往设置添加
              </div>
            ) : (
              usableCatalog.map((entry) => {
                const active = channel?.entry.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left ${
                      active ? 'bg-white/10 font-medium text-white' : 'text-white/80 hover:bg-white/[0.06]'
                    }`}
                    onClick={() => {
                      onPickChannelModel(entry);
                      setModelMenuOpen(false);
                    }}
                  >
                    <span className="truncate">{entry.modelLabel}</span>
                    {active ? <Check className="size-3.5 shrink-0 text-white" /> : null}
                  </button>
                );
              })
            )}
          </div>
        ) : null}
      </div>

      {showSmartDuration ? (
        <div className="relative shrink-0">
          <button
            type="button"
            data-testid="audio-smart-custom-toggle"
            aria-label="智能与自定义参数切换"
            className="composer-chip shrink-0 whitespace-nowrap"
            onClick={() => setSmartMenuOpen((o) => !o)}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{effectiveSmartMode === 'smart' ? '智能' : `${effectiveDuration}s`}</span>
          </button>
          {smartMenuOpen ? (
            <div
              role="dialog"
              aria-label="音频时长模式设置"
              className="nodrag nopan absolute bottom-9 left-0 z-50 w-[216px] rounded-xl border border-white/15 bg-[#202126] p-2.5 text-xs text-white shadow-2xl"
            >
              <div className="mb-2 flex rounded-lg bg-black/40 p-0.5">
                <button
                  type="button"
                  className={`flex-1 rounded-md py-1 text-center transition-colors ${
                    effectiveSmartMode === 'smart' ? 'bg-white/15 font-medium text-white' : 'text-white/65 hover:text-white'
                  }`}
                  onClick={() => onSmartModeChange?.('smart')}
                >
                  智能时长
                </button>
                <button
                  type="button"
                  className={`flex-1 rounded-md py-1 text-center transition-colors ${
                    effectiveSmartMode === 'custom' ? 'bg-white/15 font-medium text-white' : 'text-white/65 hover:text-white'
                  }`}
                  onClick={() => onSmartModeChange?.('custom')}
                >
                  自定义
                </button>
              </div>
              {effectiveSmartMode === 'custom' ? (
                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-[#a0a0a6]">
                    <span>生成时长</span>
                    <span className="font-mono text-white">{effectiveDuration}s</span>
                  </div>
                  <input
                    type="range"
                    aria-label="自定义音频时长"
                    min={2}
                    max={30}
                    step={1}
                    value={effectiveDuration}
                    onChange={(e) => onCustomDurationChange?.(Number(e.target.value))}
                    className="w-full accent-[#00c1cd]"
                  />
                </div>
              ) : (
                <p className="m-0 text-[11px] leading-4 text-[#8e8e93]">
                  根据输入文本或画面节奏自动匹配最佳音频时长
                </p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {showVoicePicker ? (
        <button
          type="button"
          data-testid="audio-open-voice-library"
          className="composer-chip shrink-0 whitespace-nowrap"
          onClick={() => setVoiceOpen(true)}
        >
          <UserRound className="size-3.5 text-[#00c1cd]" />
          <span>{activeVoiceName ? `音色 · ${activeVoiceName}` : '选择音色'}</span>
        </button>
      ) : null}

      {channel && hasSettings ? (
        <button
          ref={triggerRef}
          type="button"
          className="composer-chip shrink-0 whitespace-nowrap"
          aria-haspopup="dialog"
          aria-expanded={Boolean(anchor)}
          onClick={() => {
            if (triggerRef.current) setAnchor(anchor ? null : anchorAbove(triggerRef.current));
          }}
        >
          <SlidersHorizontal />
          <span>{modes && modes.length > 1 ? channel.mode.mode.label : t('rework.canvas.composer.settings')}</span>
          <ChevronDown />
        </button>
      ) : null}

      {anchor && channel ? (
        <PopoverSurface anchor={anchor} width={modes ? 380 : 320} label={t('rework.canvas.composer.settings')} onClose={() => setAnchor(null)}>
          {modes ? (
            <ChannelModeSections
              modes={modes}
              active={channel.mode}
              slots={channel.slots}
              references={channel.references}
              onModeChange={(mode) => {
                const kept = retainModeState(mode, channel.params, channel.slots);
                channel.onChange({ channelModeId: mode.mode.id, referenceSlots: kept.slots, audioGenerationParams: kept.params });
              }}
              onSlotsChange={(referenceSlots) => channel.onChange({ referenceSlots })}
            />
          ) : null}
          {channel.mode.params.length ? (
            <section className="ui-popover__section">
              <DeclaredParameters params={channel.mode.params} values={channel.params} onChange={(audioGenerationParams) => channel.onChange({ audioGenerationParams })} />
            </section>
          ) : null}
        </PopoverSurface>
      ) : null}

      {showVoicePicker ? (
        <TtsVoiceLibraryModal
          open={voiceOpen}
          value={effectiveVoiceId}
          voices={voiceParamInfo.options}
          speechRate={speechRate ?? 1}
          favorites={favorites}
          onClose={() => setVoiceOpen(false)}
          onPick={(next) => { handleVoicePick(next); setVoiceOpen(false); }}
          onSpeechRateChange={(next) => onSpeechRateChange?.(next)}
          onToggleFavorite={(id) => setFavorites((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id); else next.add(id);
            try { window.localStorage.setItem(VOICE_FAV_STORAGE_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
            return next;
          })}
        />
      ) : null}
    </div>
  );
}

export function optimizeAudioPromptText(prompt: string): string {
  const base = prompt.trim();
  if (!base) return '清晰自然的人声或立体声效，富有空间层次感、呼吸感与细腻情绪感染力。';
  const candidate = base.includes('高保真') ? base : `${base}（高保真空间混音，清晰细节与饱满情绪层次）`;
  return mergeProtectedAtoms(base, candidate);
}
