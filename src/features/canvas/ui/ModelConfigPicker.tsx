import { memo, useCallback, useEffect, useMemo, useRef, useState, type WheelEvent } from 'react';
import { ChevronDown, Check } from 'lucide-react';

import { UiButton } from '@/components/ui';
import {
  useImageModelCatalog,
  type CatalogEntry,
} from '@/features/canvas/application/modelCatalog';
import { useSettingsStore } from '@/stores/settingsStore';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { automaticImageParameters, resolveImageMode } from '@/features/channels/application/imageModeSelection';
import { RATIO_PARAM_KEYS, SIZE_PARAM_KEYS } from '@/features/channels/domain/profile';
import { editToolImageParameters } from '../application/generation/channelParameters';
import { readGenerationConfiguration } from '../domain/generationConfiguration';
import { expressionInputForNode } from '../application/imageEmotionEdit';
import { ImageCatalogSettings } from '../composer/ImageParams';
import { NativeImageSettings } from '../composer/NativeImageControls';

export interface ModelConfigValue {
  entryId: string;
  ratio: string;
  extraParams?: Record<string, unknown>;
}

interface ModelConfigPickerProps {
  /** Unique key per panel — used to persist last-used config under
   *  `settingsStore.lastModelConfigByPanel[panelKey]`. */
  panelKey: string;
  editAnchorId?: string;
  referenceCount?: number;
  className?: string;
  /** Compact chip-row layout (for inline use in panels) vs stacked form. */
  compact?: boolean;
  /** Optional panel-specific preferred ratio, e.g. panorama uses 2:1/4:1. */
  preferredRatio?: string | null;
  value?: ModelConfigValue;
  onChange?: (value: ModelConfigValue) => void;
}

/**
 * Reusable model/provider/ratio picker that reads the unified image-model
 * catalog (built-in + custom + Dreamina) and persists the user's last choice
 * per panel to `settingsStore`.
 *
 * It does NOT directly drive generation — panels read the persisted value on
 * submit and route through their existing gateway. Custom-provider / Dreamina
 * entries are selectable but show a subdued "not ready" label until the
 * submission adapter lands.
 */
function resolvePreferredRatio(
  supportedRatios: string[],
  preferredRatio?: string | null,
  currentRatio?: string,
  options: { preferAutoFallback?: boolean } = {}
): string {
  const ratios = supportedRatios.map((ratio) => ratio.trim()).filter(Boolean);
  if (preferredRatio && ratios.includes(preferredRatio)) return preferredRatio;
  if (options.preferAutoFallback && ratios.includes('auto')) return 'auto';
  if (currentRatio && ratios.includes(currentRatio)) return currentRatio;
  return ratios[0] ?? 'auto';
}

function stopPickerWheel(event: WheelEvent<HTMLElement>) {
  event.stopPropagation();
}

export const ModelConfigPicker = memo(({
  panelKey,
  editAnchorId,
  referenceCount = 1,
  className,
  compact = true,
  preferredRatio,
  value,
  onChange,
}: ModelConfigPickerProps) => {
  const catalog = useImageModelCatalog();
  const persisted = useSettingsStore(
    (s) => (s.lastModelConfigByPanel ?? {})[panelKey]
  );
  const setPanelModelConfig = useSettingsStore((s) => s.setPanelModelConfig);

  const firstUsable = catalog.find((e) => e.usable);
  const current: ModelConfigValue = value ?? (onChange ? undefined : persisted) ?? (firstUsable
    ? {
      entryId: firstUsable.id,
      ratio: resolvePreferredRatio(firstUsable.supportedRatios, preferredRatio, undefined, {
        preferAutoFallback: Boolean(preferredRatio),
      }),
    }
    : { entryId: catalog[0]?.id ?? '', ratio: 'auto' });

  const currentEntry = useMemo(() => catalog.find((e) => e.id === current.entryId), [catalog, current.entryId]);
  const lastPreferredRatioRef = useRef<string | null>(preferredRatio ?? null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [providerOpen, setProviderOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);

  const byProvider = useMemo(() => {
    const map = new Map<string, CatalogEntry[]>();
    for (const entry of catalog) {
      const bucket = map.get(entry.providerLabel) ?? [];
      bucket.push(entry);
      map.set(entry.providerLabel, bucket);
    }
    return map;
  }, [catalog]);

  const modelsForCurrentProvider = useMemo(
    () => (currentEntry ? (byProvider.get(currentEntry.providerLabel) ?? []) : []),
    [byProvider, currentEntry]
  );

  const closeAll = useCallback(() => {
    setProviderOpen(false);
    setModelOpen(false);
  }, []);

  const commitConfig = useCallback((next: ModelConfigValue) => {
    if (onChange) {
      onChange(next);
      return;
    }
    setPanelModelConfig(panelKey, next);
  }, [onChange, panelKey, setPanelModelConfig]);

  useEffect(() => {
    if (onChange || value || persisted || !firstUsable) return;
    setPanelModelConfig(panelKey, {
      entryId: firstUsable.id,
      ratio: resolvePreferredRatio(firstUsable.supportedRatios, preferredRatio, undefined, {
        preferAutoFallback: Boolean(preferredRatio),
      }),
    });
  }, [firstUsable, onChange, panelKey, persisted, preferredRatio, setPanelModelConfig, value]);

  useEffect(() => {
    const nextPreferredRatio = preferredRatio ?? null;
    const preferredRatioChanged = lastPreferredRatioRef.current !== nextPreferredRatio;
    lastPreferredRatioRef.current = nextPreferredRatio;
    if (!currentEntry || !preferredRatio) return;
    const currentRatioSupported = currentEntry.supportedRatios.includes(current.ratio);
    if (!preferredRatioChanged && currentRatioSupported) return;
    const nextRatio = resolvePreferredRatio(
      currentEntry.supportedRatios,
      preferredRatio,
      currentRatioSupported ? current.ratio : undefined,
      { preferAutoFallback: preferredRatioChanged || !currentRatioSupported }
    );
    if (current.ratio === nextRatio) return;
    commitConfig({
      entryId: current.entryId,
      ratio: nextRatio,
      extraParams: current.extraParams,
    });
  }, [commitConfig, current.entryId, current.extraParams, current.ratio, currentEntry, preferredRatio]);

  useEffect(() => {
    if (!providerOpen && !modelOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as globalThis.Node)) return;
      closeAll();
    };
    document.addEventListener('mousedown', handleOutside, true);
    return () => document.removeEventListener('mousedown', handleOutside, true);
  }, [closeAll, modelOpen, providerOpen]);

  const handlePickProvider = useCallback((label: string) => {
    const firstInProvider = byProvider.get(label)?.[0];
    if (firstInProvider) {
      commitConfig({
        entryId: firstInProvider.id,
        ratio: resolvePreferredRatio(firstInProvider.supportedRatios, preferredRatio, undefined, {
          preferAutoFallback: Boolean(preferredRatio),
        }),
        extraParams: current.extraParams,
      });
    }
    setProviderOpen(false);
  }, [byProvider, commitConfig, current.extraParams, preferredRatio]);

  const handlePickModel = useCallback((entry: CatalogEntry) => {
    const ratio = resolvePreferredRatio(entry.supportedRatios, preferredRatio, current.ratio, {
      preferAutoFallback: Boolean(preferredRatio),
    });
    commitConfig({ entryId: entry.id, ratio, extraParams: current.extraParams });
    setModelOpen(false);
  }, [commitConfig, current.ratio, current.extraParams, preferredRatio]);

  if (catalog.length === 0) {
    return (
      <span className={`text-[11px] text-text-subtle ${className ?? ''}`}>
        暂无可用模型 — 请先在设置中添加服务商
      </span>
    );
  }

  const chipCls =
    'h-6 min-w-0 max-w-[110px] shrink gap-1 overflow-hidden whitespace-nowrap rounded-md px-2 py-1 text-[11px]';
  const menuCls = 'ui-scrollbar nowheel absolute bottom-full z-1200 mb-1 overflow-y-auto rounded-md border border-(--canvas-node-field-border) bg-(--canvas-node-menu-bg) p-1 shadow-2xl';

  return (
    <div
      ref={rootRef}
      className={`flex min-w-0 items-center gap-1.5 ${compact ? 'flex-nowrap' : 'flex-col items-stretch'} ${className ?? ''}`}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="relative min-w-0 max-w-[110px]">
        <UiButton variant="secondary" type="button" className={chipCls} onClick={() => { setProviderOpen((v) => !v); setModelOpen(false); }} title={currentEntry?.providerLabel ?? '选择服务商'}>
          <span className="min-w-0 truncate">{currentEntry?.providerLabel ?? '选择服务商'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </UiButton>
        {providerOpen && (
          <div className={`${menuCls} left-0 max-h-[220px] min-w-[140px]`} onWheelCapture={stopPickerWheel}>
            {Array.from(byProvider.keys()).map((label) => (
              <UiButton variant="ghost"
                key={label}
                type="button"
                onClick={() => handlePickProvider(label)}
                className="h-auto w-full justify-start gap-1.5 rounded-sm px-2 py-1 text-left text-[11px]"
                title={label}
              >
                {currentEntry?.providerLabel === label && <Check className="h-3 w-3 shrink-0 text-accent" />}
                <span className="min-w-0 truncate">{label}</span>
              </UiButton>
            ))}
          </div>
        )}
      </div>

      <div className="relative min-w-0 max-w-[120px]">
        <UiButton variant="secondary" type="button" className={chipCls} onClick={() => { setModelOpen((v) => !v); setProviderOpen(false); }} title={currentEntry?.modelLabel ?? '选择模型'}>
          <span className="min-w-0 truncate">{currentEntry?.modelLabel ?? '选择模型'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </UiButton>
        {modelOpen && (
          <div className={`${menuCls} left-0 max-h-[260px] min-w-[220px] max-w-[280px]`} onWheelCapture={stopPickerWheel}>
            {modelsForCurrentProvider.map((entry) => (
              <UiButton variant="ghost"
                key={entry.id}
                type="button"
                onClick={() => handlePickModel(entry)}
                className={`h-auto w-full justify-between gap-2 rounded-sm px-2 py-1 text-left text-[11px] ${entry.usable ? 'text-text-dark' : 'text-text-subtle'}`}
                title={entry.modelLabel}
              >
                <span className="min-w-0 flex-1 truncate">{entry.modelLabel}</span>
                {!entry.usable && entry.notReadyReason && (
                  <span className="shrink-0 text-[9px] text-warning">接入中</span>
                )}
                {entry.id === current.entryId && <Check className="h-3 w-3 shrink-0 text-accent" />}
              </UiButton>
            ))}
          </div>
        )}
      </div>

      {currentEntry && <ToolImageSettings entry={currentEntry} value={current} onChange={commitConfig}
        editAnchorId={editAnchorId} referenceCount={referenceCount} editTool={panelKey === 'edit'} />}
    </div>
  );
});

ModelConfigPicker.displayName = 'ModelConfigPicker';

function ToolImageSettings({ entry, value, onChange, editAnchorId, referenceCount, editTool }: {
  entry: CatalogEntry; value: ModelConfigValue; onChange(next: ModelConfigValue): void;
  editAnchorId?: string; referenceCount: number; editTool: boolean;
}) {
  const native = resolveNativeChannelModel(entry.id);
  if (!native) return <ImageCatalogSettings entry={entry} value={value} onChange={onChange} />;
  try {
    const modeId = editAnchorId ? expressionInputForNode(editAnchorId, value).inputs.modeId : undefined;
    const mode = resolveImageMode(native.model, referenceCount, modeId);
    const specs = mode.params.filter(param => param.sizeDisplay || RATIO_PARAM_KEYS.includes(param.key) || SIZE_PARAM_KEYS.includes(param.key)
      || ['area', 'imageResolution', 'modelVersion', 'webSearch', 'seed', 'negativePrompt'].includes(param.key));
    const params = editTool ? editToolImageParameters(mode, readGenerationConfiguration({ modelConfig: value }))
      : automaticImageParameters(mode, value.extraParams);
    return <NativeImageSettings specs={specs} params={params} value={value} onChange={onChange} />;
  } catch (cause) {
    return <span className="text-xs text-text-muted" role="status">{cause instanceof Error ? cause.message : String(cause)}</span>;
  }
}
