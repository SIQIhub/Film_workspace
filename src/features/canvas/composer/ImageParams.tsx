import { useRef, useState } from 'react';
import { Camera, Copy } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { PopoverSurface, Tooltip, UiInput, anchorAbove, type MenuAnchor } from '@/components/ui';
import type { CatalogEntry } from '@/features/canvas/application/modelCatalog';
import type { ModelConfigValue } from '@/features/canvas/ui/ModelConfigPicker';
import { ModelPickerChip, type ModelOption } from './ModelPicker';
import { NativeImageControls } from './NativeImageControls';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import type { ParamSpec } from '@/features/channels/domain/profile';
import { SiqiImageSettings, type ImageBatchSetting } from '../siqi/SiqiImageSettings';
import type { NativeImageModeDraftControl } from './useNativeImageMode';

const COUNT_CHOICES = [1, 2, 3, 4] as const;
export const MAX_GENERATION_COUNT = 10;

export function formatRatioLabel(ratio: string, autoLabel: string): string {
  return ratio === 'auto' ? autoLabel : ratio;
}

/** Keep the current ratio when the new model supports it; otherwise its first ratio. */
export function pickRatio(entry: CatalogEntry, current: string | undefined): string {
  return current && entry.supportedRatios.includes(current) ? current : entry.supportedRatios[0] ?? 'auto';
}

export function toModelOptions(catalog: readonly CatalogEntry[]): ModelOption[] {
  return catalog.map((entry) => ({
    id: entry.id,
    group: entry.providerLabel,
    label: entry.modelLabel,
    usable: entry.usable,
    hint: entry.notReadyReason,
  }));
}

/** Model selection and copied SIQI settings share the host's existing parameter state. */
export function ImageModelControls({ catalog, value, onChange, nodeId, iconOnly = false, batch, modeDraft }: {
  catalog: readonly CatalogEntry[];
  value: ModelConfigValue | null;
  onChange(next: ModelConfigValue): void;
  nodeId?: string;
  iconOnly?: boolean;
  batch?: ImageBatchSetting;
  modeDraft?: NativeImageModeDraftControl;
}) {
  const entry = catalog.find(candidate => candidate.id === value?.entryId);
  const native = value && resolveNativeChannelModel(value.entryId);
  return <>
    <ModelPickerChip iconOnly={iconOnly} options={toModelOptions(catalog)} value={value?.entryId ?? null} onChange={id => {
      const picked = catalog.find(candidate => candidate.id === id);
      if (picked) onChange({ entryId: id, ratio: pickRatio(picked, value?.ratio), extraParams: picked.id === value?.entryId ? value.extraParams : {} });
    }} />
    {native && nodeId && value ? <NativeImageControls iconOnly={iconOnly} batch={batch} nodeId={nodeId} value={value} onChange={onChange} modeDraft={modeDraft} /> : entry && value ?
      <ImageCatalogSettings entry={entry} value={value} onChange={onChange} batch={batch} /> : null}
  </>;
}

export function ImageCatalogSettings({ entry, value, onChange, batch }: {
  entry: CatalogEntry; value: ModelConfigValue; onChange(next: ModelConfigValue): void; batch?: ImageBatchSetting;
}) {
  const { t } = useTranslation();
  const extra = value.extraParams ?? {};
  const ratio = value.ratio ?? 'auto';
  const options = (items: string[]) => items.map(item => ({ label: formatRatioLabel(item, t('modelParams.autoAspectRatio')), value: item }));
  const params: ParamSpec[] = [
    { key: 'ratio', label: t('rework.canvas.composer.ratio'), type: 'enum', options: options(entry.supportedRatios) },
    ...(entry.supportedResolutions?.length ? [{ key: 'resolutionType', label: t('rework.canvas.composer.resolution'), type: 'enum' as const, options: options(entry.supportedResolutions) }] : []),
    ...(entry.supportedModelVersions?.length ? [{ key: 'modelVersion', label: t('rework.canvas.composer.version'), type: 'enum' as const, options: options(entry.supportedModelVersions) }] : []),
    ...(entry.supportsWebSearch ? [{ key: 'webSearch', label: t('rework.canvas.composer.webSearch'), type: 'boolean' as const }] : []),
    { key: 'seed', label: t('rework.canvas.composer.seed'), type: 'number', group: 'advanced' },
    { key: 'negativePrompt', label: t('rework.canvas.composer.negativePrompt'), type: 'text', group: 'advanced', description: t('rework.canvas.composer.advancedHint') },
  ];
  return <SiqiImageSettings batch={batch} params={params} values={{ ...extra, ratio }}
    summary={[formatRatioLabel(ratio, t('modelParams.autoAspectRatio')), extra.resolutionType].filter(Boolean).join(' · ')}
    onChange={(next, key) => {
      if (key === 'ratio') { onChange({ ...value, ratio: String(next.ratio ?? entry.supportedRatios[0] ?? 'auto') }); return; }
      const extraParams = { ...extra };
      if (next[key] === undefined || next[key] === '') delete extraParams[key];
      else extraParams[key] = next[key];
      onChange({ ...value, extraParams });
    }} />;
}

/** "×N": how many results one press produces. */
export function CountChip({ value, choices, onChange }: { value: number; choices?: readonly number[]; onChange(next: number): void }) {
  const { t } = useTranslation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="composer-chip"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        title={t('rework.canvas.composer.count')}
        onClick={() => setAnchor(anchor ? null : anchorAbove(triggerRef.current!))}
      >
        <Copy />
        <span className="composer-chip__text">×{value}</span>
      </button>
      {anchor ? (
        <PopoverSurface anchor={anchor} width={196} label={t('rework.canvas.composer.count')} onClose={() => setAnchor(null)}>
          <div className="ui-popover__title">{t('rework.canvas.composer.count')}</div>
          <div className="ui-tiles">
            {(choices ?? COUNT_CHOICES).map((count) => (
              <button
                key={count}
                type="button"
                className="ui-tile"
                aria-pressed={count === value}
                onClick={() => {
                  onChange(count);
                  setAnchor(null);
                }}
              >
                {count}
              </button>
            ))}
          </div>
          {!choices && <UiInput
            className="mt-2"
            type="number"
            min={1}
            max={MAX_GENERATION_COUNT}
            value={value}
            aria-label={t('rework.canvas.composer.customCount')}
            onChange={(event) => {
              const next = Math.round(Number(event.target.value));
              if (Number.isFinite(next)) onChange(Math.min(MAX_GENERATION_COUNT, Math.max(1, next)));
            }}
          />}
        </PopoverSurface>
      ) : null}
    </>
  );
}

/** Opens the cinematography panel; highlighted while a camera setup is applied. */
export function CameraChip({ active, onClick }: { active: boolean; onClick(): void }) {
  const { t } = useTranslation();
  const label = t('cameraControl.title');
  return (
    <Tooltip label={label} side="top">
      <button type="button" className="composer-chip" aria-label={label} data-active={active || undefined} onClick={onClick}>
        <Camera aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
