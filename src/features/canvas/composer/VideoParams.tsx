import { useState } from 'react';
import { ChevronDown, SlidersHorizontal, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { PopoverSurface, anchorAbove, type MenuAnchor } from '@/components/ui';
import type { DreaminaTransitionSegment } from '@/features/canvas/application/dreaminaCapabilities';
import type { VideoInputSchema } from '@/features/canvas/application/videoInputSchema';
import type { VideoCatalogEntry, VideoModelConfigValue } from '@/features/canvas/application/videoModelCatalog';
import { retainModeState, type ResolvedMode } from '@/features/channels/application/modelModes';
import { RATIO_PARAM_KEYS, SIZE_PARAM_KEYS } from '@/features/channels/domain/profile';
import { DeclaredParameters } from '@/features/channels/ui/DeclaredParameters';
import { DreaminaMultiframeEditor } from '@/features/canvas/ui/DreaminaMultiframeEditor';
import { ModelPickerChip } from './ModelPicker';
import { VideoProfileControls } from '../siqi/video/video-settings-panel';
import { canvasThemes, useActiveTheme } from '../siqi/siqi-theme';
import { ChannelModeSections, ChoiceTiles, declaredChannelModes } from './ChannelModeSections';
import type { ComposerReference } from './useNodeReferences';
import type { ParamSpec } from '@/features/channels/domain/profile';

/** Channel mode state stored on the node (top-level `channelModeId` / `referenceSlots`). */
export interface VideoChannelModeState {
  modeId?: string;
  slots: Record<string, string[]>;
  /** Upstream references the user can assign to slots. */
  references: readonly ComposerReference[];
  /** `config` patches the node's model config (mode switches move chip values / extra params to what the mode declares). */
  onChange(patch: { channelModeId?: string; referenceSlots?: Record<string, string[]>; config?: Partial<VideoModelConfigValue> }): void;
}

/** Canvas chips already cover duration / size / ratio; the declared panel shows the rest. */
const CHIP_FIELD_KEYS = {
  duration: ['seconds', 'duration'],
  resolution: SIZE_PARAM_KEYS,
  aspectRatio: RATIO_PARAM_KEYS,
} as const satisfies Record<string, readonly string[]>;
type ChipField = keyof typeof CHIP_FIELD_KEYS;
const CHIP_FIELDS = Object.keys(CHIP_FIELD_KEYS) as ChipField[];
const CHIP_PARAM_KEYS = new Set<string>(CHIP_FIELDS.flatMap((field) => CHIP_FIELD_KEYS[field]));

interface ChipChoices {
  /** Scalar wire values, as stored in the node config. */
  options: string[];
  labels: Map<string, string>;
  fallback: string | undefined;
}

/** What one declared mode allows for a chip field; null when the mode does not declare it (nothing is sent). */
function modeChipChoices(mode: ResolvedMode, field: ChipField): ChipChoices | null {
  const keys: readonly string[] = CHIP_FIELD_KEYS[field];
  const param = mode.params.find((entry) => keys.includes(entry.key));
  if (!param) return null;
  const scalar = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);
  const labels = new Map<string, string>();
  const options = (param.options ?? []).flatMap((option) => {
    const value = scalar(option.value);
    if (value === undefined) return [];
    labels.set(value, option.label);
    return [value];
  });
  const declaredDefault = scalar(param.default);
  if (!options.length && declaredDefault !== undefined) options.push(declaredDefault);
  return { options, labels, fallback: declaredDefault !== undefined && options.includes(declaredDefault) ? declaredDefault : options[0] };
}

/** Keeps chip values the mode still allows; everything else moves to that mode's declared default. */
export { coerceVideoConfigToMode } from '../application/videoModelSelection';
import { coerceVideoConfigToMode } from '../application/videoModelSelection';

export function videoOutputToggleParams(params: readonly ParamSpec[]) {
  const find = (keys: string[]) => params.find(param => keys.includes(param.key) && param.type === 'boolean' && param.display !== 'hidden');
  return { audio: find(['generate_audio', 'generateAudio', 'videoGenerateAudio', 'audio']), watermark: find(['watermark', 'aigc_watermark', 'videoWatermark']) };
}

export const DREAMINA_MULTIFRAME_ENTRY_ID = 'dreamina:multi-frame-video';

export { pickVideoModelConfig } from '../application/videoModelSelection';
import { pickVideoModelConfig } from '../application/videoModelSelection';

/** Only channel models that declare their own modes get the mode / slot UI. */
function channelModes(entry: VideoCatalogEntry | undefined): readonly ResolvedMode[] | null {
  return entry?.channelModelRef ? declaredChannelModes(entry.modes) : null;
}

function activeChannelMode(entry: VideoCatalogEntry | undefined, modeId: string | undefined): ResolvedMode | null {
  const modes = channelModes(entry);
  return modes ? modes.find((mode) => mode.mode.id === modeId) ?? modes[0] : null;
}

function videoDurationLabel(choices: ChipChoices | null, duration: string, workflow: string): string {
  return choices?.labels.get(duration) ?? (duration === 'workflow' ? workflow : `${duration}s`);
}

/** Node-header duration text: the declared option label (e.g. "智能选择") when the active mode names it. */
export function describeVideoDuration(entry: VideoCatalogEntry | undefined, modeId: string | undefined, duration: string, workflow: string): string {
  const mode = activeChannelMode(entry, modeId);
  return videoDurationLabel(mode ? modeChipChoices(mode, 'duration') : null, duration, workflow);
}

function isAgnesKeyframes(extra: Record<string, unknown> | undefined): boolean {
  const raw = extra?.agnesVideoMode ?? extra?.videoMode ?? extra?.mode;
  return typeof raw === 'string' && raw.toLowerCase() === 'keyframes';
}

function describeInputs(schema: VideoInputSchema): string {
  const parts: string[] = [];
  if (schema.images.enabled && schema.images.max > 0) {
    parts.push(`图 ${schema.images.min}-${schema.images.max}${schema.images.requireImageHost ? ' (URL)' : ''}`);
  }
  if (schema.video.enabled) parts.push(`视频 ${schema.video.min}-${schema.video.max}`);
  if (schema.audio.enabled) parts.push(`音频 ${schema.audio.min}-${schema.audio.max}`);
  return parts.join(' · ');
}

/**
 * Reference mode, model and output settings for the video generator.
 */
export function VideoModelControls({
  catalog,
  value,
  imageCount,
  onChange,
  channel,
}: {
  catalog: readonly VideoCatalogEntry[];
  /** Resolved config (stored value, or the first usable model). */
  value: VideoModelConfigValue | undefined;
  /** Image references connected and accepted by the model. */
  imageCount: number;
  onChange(next: VideoModelConfigValue): void;
  channel?: VideoChannelModeState;
}) {
  const { t } = useTranslation();
  const [popover, setPopover] = useState<{ kind: 'reference' | 'settings'; anchor: MenuAnchor } | null>(null);
  const entry = catalog.find((candidate) => candidate.id === value?.entryId);
  const workflow = t('node.aiVideo.workflow');
  const extra = value?.extraParams ?? {};
  const isAgnes = entry?.providerId === 'agnes';
  const multiframe = entry?.id === DREAMINA_MULTIFRAME_ENTRY_ID && imageCount >= 3;
  const modes = channelModes(entry);
  const activeMode = activeChannelMode(entry, channel?.modeId);
  const imageModes = entry?.inputSchema.imageModes ?? [];
  const imageMode = imageModes.find((mode) => mode === extra.imageMode) ?? imageModes[0];
  const hasAgnesMode = isAgnes && imageCount > 1;
  const agnesMode = isAgnesKeyframes(extra) ? 'keyframes' : 'multi';
  const agnesModeLabel = (mode: string) => t(mode === 'keyframes' ? 'node.aiVideo.agnesModeKeyframes' : 'node.aiVideo.agnesModeMulti');
  const referenceModeLabel = activeMode && channel && ((modes?.length ?? 0) > 1 || activeMode.slots.length > 0)
    ? activeMode.mode.label
    : imageModes.length > 1
      ? t(`videoInputModes.${imageMode}`)
      : hasAgnesMode
        ? agnesModeLabel(agnesMode)
        : undefined;
  const toggles = videoOutputToggleParams(activeMode?.params ?? entry?.modes?.[0]?.params ?? []);
  const declaredParams = activeMode?.params.filter((param) => !CHIP_PARAM_KEYS.has(param.key) && param !== toggles.audio && param !== toggles.watermark) ?? [];
  // Mode channels: undefined → not a mode model (catalog lists), null → this mode does not declare the field.
  const chipChoices = (field: ChipField) => (activeMode ? modeChipChoices(activeMode, field) : undefined);
  const durationChoices = chipChoices('duration');
  const durationParam = activeMode?.params.find(param => ['seconds', 'duration'].includes(param.key));
  const resolutionChoices = chipChoices('resolution');
  const ratioChoices = chipChoices('aspectRatio');
  const durationLabel = (option: string) => videoDurationLabel(durationChoices ?? null, option, workflow);
  const resolutionLabel = (option: string) => resolutionChoices?.labels.get(option) ?? (option === 'workflow' ? workflow : option);
  const ratioLabel = (option: string) => ratioChoices?.labels.get(option) ?? option;

  const patch = (next: Partial<VideoModelConfigValue>) => {
    if (value) onChange({ ...value, ...next });
  };
  const patchExtra = (mutate: (next: Record<string, unknown>) => void) => {
    const next = { ...extra };
    mutate(next);
    patch({ extraParams: next });
  };

  const summary = !value
    ? ''
    : multiframe
      ? t('node.aiVideo.multiframeSummary', { count: imageCount - 1, resolution: value.resolution })
      : [
        ratioChoices !== null && value.aspectRatio ? ratioLabel(value.aspectRatio) : '',
        resolutionChoices !== null ? resolutionLabel(value.resolution) : '',
        durationChoices !== null ? durationLabel(value.duration) : '',
      ].filter(Boolean).join(' · ');
  const inputs = entry ? describeInputs(entry.inputSchema) : '';
  const theme = canvasThemes[useActiveTheme()];

  return (
    <>
      {entry && value && referenceModeLabel ? (
        <button
          type="button"
          className="composer-chip composer-chip--icon"
          title={referenceModeLabel}
          aria-haspopup="dialog"
          aria-expanded={popover?.kind === 'reference'}
          aria-label={`${t('videoInputModes.label')} · ${referenceModeLabel}`}
          onClick={(event) => setPopover(popover?.kind === 'reference' ? null : { kind: 'reference', anchor: anchorAbove(event.currentTarget) })}
        >
          <Layers />
        </button>
      ) : null}
      <ModelPickerChip iconOnly
        options={catalog.map((candidate) => ({
          id: candidate.id,
          group: candidate.providerLabel,
          label: candidate.modelLabel,
          usable: candidate.usable,
          hint: candidate.notReadyReason,
        }))}
        value={value?.entryId ?? null}
        onChange={(id) => {
          const picked = catalog.find((candidate) => candidate.id === id);
          if (picked?.usable) onChange(pickVideoModelConfig(picked, value));
        }}
      />
      {entry && value ? (
        <button
          type="button"
          className="composer-chip"
          aria-haspopup="dialog"
          aria-expanded={popover?.kind === 'settings'}
          onClick={(event) => setPopover(popover?.kind === 'settings' ? null : { kind: 'settings', anchor: anchorAbove(event.currentTarget) })}
        >
          <SlidersHorizontal />
          <span className="composer-chip__text">{summary || t('rework.canvas.composer.settings')}</span>
          <ChevronDown />
        </button>
      ) : null}
      {popover && entry && value ? (
        <PopoverSurface
          anchor={popover.anchor}
          width={multiframe || modes ? 380 : 300}
          label={t(popover.kind === 'reference' ? 'videoInputModes.label' : 'rework.canvas.composer.settings')}
          onClose={() => setPopover(null)}
        >
          {popover.kind === 'reference' ? (
            <>
              {modes && activeMode && channel ? (
                <ChannelModeSections
                  modes={modes}
                  active={activeMode}
                  slots={channel.slots}
                  references={channel.references}
                  onModeChange={(next) => {
                    const kept = retainModeState(next, extra, channel.slots);
                    channel.onChange({ channelModeId: next.mode.id, referenceSlots: kept.slots, config: { ...coerceVideoConfigToMode(value, next), extraParams: kept.params } });
                  }}
                  onSlotsChange={(referenceSlots) => channel.onChange({ referenceSlots })}
                />
              ) : null}
              {imageModes.length > 1 ? (
                <section className="ui-popover__section">
                  <div className="ui-popover__title">{t('videoInputModes.label')}</div>
                  <ChoiceTiles
                    options={imageModes}
                    value={imageMode}
                    label={(mode) => t(`videoInputModes.${mode}`)}
                    onPick={(nextMode) => patchExtra((next) => { next.imageMode = nextMode; })}
                  />
                  
                </section>
              ) : null}
              {hasAgnesMode ? (
                <section className="ui-popover__section">
                  <div className="ui-popover__title">{t('node.aiVideo.agnesMode')}</div>
                  <ChoiceTiles
                    options={['multi', 'keyframes']}
                    value={agnesMode}
                    label={agnesModeLabel}
                    onPick={(mode) => patchExtra((next) => {
                      delete next.videoMode;
                      delete next.mode;
                      if (mode === 'keyframes') next.agnesVideoMode = 'keyframes';
                      else delete next.agnesVideoMode;
                    })}
                  />
                </section>
              ) : null}
            </>
          ) : (
            <>
              <VideoProfileControls theme={theme} showTitle={false} showDuration={!multiframe && durationChoices !== null} className="space-y-3" config={{ vquality: value.resolution, size: value.aspectRatio, videoSeconds: value.duration,
                ...(toggles.audio && typeof extra[toggles.audio.key] === 'boolean' ? { videoGenerateAudio: String(extra[toggles.audio.key]) } : {}),
                ...(toggles.watermark && typeof extra[toggles.watermark.key] === 'boolean' ? { videoWatermark: String(extra[toggles.watermark.key]) } : {}) }}
                profile={{ resolutions: resolutionChoices === null ? [] : resolutionChoices?.options ?? entry.supportedResolutions,
                  ratios: ratioChoices === null ? [] : ratioChoices?.options ?? entry.supportedAspectRatios,
                  duration: { selection: isAgnes || durationParam?.type === 'number' && durationParam.max !== undefined ? 'range' : 'options', min: durationParam?.min ?? (isAgnes ? 1 : undefined), max: durationParam?.max ?? (isAgnes ? 18 : undefined), step: durationParam?.step,
                    default: Number(value.duration) || 5, options: multiframe || durationChoices === null ? [] : (durationChoices?.options ?? entry.supportedDurations).map(Number).filter(Number.isFinite) },
                  generateAudio: { supported: Boolean(toggles.audio), default: toggles.audio?.default === true }, watermark: { supported: Boolean(toggles.watermark), default: toggles.watermark?.default === true } }}
                onConfigChange={(key, next) => {
                  const toggle = key === 'videoGenerateAudio' ? toggles.audio : key === 'videoWatermark' ? toggles.watermark : undefined;
                  if (toggle) patchExtra(params => { params[toggle.key] = next === 'true'; });
                  else if (key === 'vquality') patch({ resolution: next });
                  else if (key === 'size') patch({ aspectRatio: next });
                  else if (key === 'videoSeconds') patch({ duration: next });
                }} />
              {multiframe ? (
                <section className="ui-popover__section">
                  <DreaminaMultiframeEditor
                    imageCount={imageCount}
                    value={extra.dreaminaTransitionSegments ?? extra.transitionSegments}
                    onChange={(segments: DreaminaTransitionSegment[]) => patchExtra((next) => {
                      next.dreaminaTransitionSegments = segments;
                      delete next.transitionSegments;
                    })}
                  />
                </section>
              ) : null}
              {declaredParams.length ? (
                <section className="ui-popover__section">
                  <DeclaredParameters params={declaredParams} values={extra} onChange={(extraParams) => patch({ extraParams })} />
                </section>
              ) : null}
            </>
          )}
          {inputs ? (
            <p className="ui-popover__section text-[11.5px] leading-4 text-text-subtle">
              {t('rework.canvas.composer.acceptsInputs', { inputs })}
            </p>
          ) : null}
        </PopoverSurface>
      ) : null}
    </>
  );
}
