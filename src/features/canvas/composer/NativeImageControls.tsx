import { useState } from 'react';
import { ChevronDown, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PopoverSurface, anchorAbove, type MenuAnchor } from '@/components/ui';
import type { ParamSpec } from '@/features/channels/domain/profile';
import { retainModeState } from '@/features/channels/application/modelModes';
import { SiqiImageSettings, type ImageBatchSetting } from '../siqi/SiqiImageSettings';
import { useCanvasStore } from '@/stores/canvasStore';
import type { ModelConfigValue } from '@/features/canvas/ui/ModelConfigPicker';
import { ChannelModeSections } from './ChannelModeSections';
import { useNativeImageMode, type NativeImageModeDraftControl } from './useNativeImageMode';

export function NativeImageControls({ nodeId, value, onChange, iconOnly = false, batch, modeDraft }: { nodeId: string; value: ModelConfigValue; onChange(value: ModelConfigValue): void; iconOnly?: boolean; batch?: ImageBatchSetting; modeDraft?: NativeImageModeDraftControl }) {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore(state => state.updateNodeData);
  const resolved = useNativeImageMode(nodeId, value, modeDraft?.value);
  const update = (patch: Parameters<NativeImageModeDraftControl['onChange']>[0]) => {
    if (modeDraft) modeDraft.onChange(patch);
    else updateNodeData(nodeId, { ...patch });
  };
  const [panel, setPanel] = useState<MenuAnchor | null>(null);
  if (!resolved) return null;
  const { native, requested, slots, count, active, modes, params, references, error } = resolved;
  const auto = requested === undefined;
  const modeLabel = native.model.modes ? active.mode.label : count && native.model.operations.includes('image.edit') ? t('ui.channels.autoImage.edit') : t('ui.channels.autoImage.generate');
  const label = error ? t('ui.channels.autoImage.choose') : `${auto ? `${t('ui.channels.autoImage.auto')} · ` : ''}${modeLabel}`;
  const choose = (id: string | undefined) => {
    if (id !== undefined && id === requested) { setPanel(null); return; }
    // A manual mode keeps its explicit reference choices; switching to auto reads current graph inputs.
    const next = id === undefined ? undefined : modes.find(mode => mode.mode.id === id);
    const kept = next ? retainModeState(next, value.extraParams ?? {}, slots ?? {}) : undefined;
    update({ channelModeId: id, referenceSlots: id !== undefined && requested !== undefined && slots !== undefined ? kept?.slots : undefined,
      modelConfig: { ...value, extraParams: kept ? kept.params : value.extraParams } });
    setPanel(null);
  };
  return <>
    <button type="button" className={`composer-chip${iconOnly ? ' composer-chip--icon' : ''}`} aria-label={label} aria-haspopup="dialog" aria-expanded={Boolean(panel)} onClick={event => setPanel(panel ? null : anchorAbove(event.currentTarget))} title={error || (iconOnly ? label : t('ui.channels.autoImage.hint'))}><Layers />{!iconOnly && <><span className="composer-chip__text">{label}</span><ChevronDown /></>}</button>
    <NativeImageSettings batch={batch} specs={active.params} params={params} value={value} onChange={onChange} />
    {panel && <PopoverSurface anchor={panel} width={96} className="image-mode-menu" label={t('channelModes.mode')} onClose={() => setPanel(null)}>
        <button type="button" className="ui-menu__item" onClick={() => choose(undefined)}>{t('ui.channels.autoImage.auto')}</button>
        {native.model.modes && modes.map(mode => <button type="button" className="ui-menu__item" key={mode.mode.id} onClick={() => choose(mode.mode.id)}>{mode.mode.label}</button>)}
        {!auto && <ChannelModeSections modes={[active]} active={active} slots={slots ?? {}} references={references.all} onModeChange={mode => choose(mode.mode.id)} onSlotsChange={referenceSlots => update({ referenceSlots })} />}
        {error && <p role="alert" className="mt-2 text-xs text-warning">{error}</p>}
    </PopoverSurface>}
  </>;
}

export function NativeImageSettings({ specs, params, value, onChange, batch }: {
  specs: ParamSpec[]; params: Record<string, unknown>; value: ModelConfigValue; onChange(next: ModelConfigValue): void; batch?: ImageBatchSetting;
}) {
  return <SiqiImageSettings batch={batch} params={specs} values={params} explicitValues={value.extraParams ?? {}} onChange={(next, changedKey) => {
    const extraParams = { ...value.extraParams };
    for (const spec of specs) {
      if (spec.key !== changedKey && Object.is(next[spec.key], params[spec.key])) continue;
      if (next[spec.key] === undefined) delete extraParams[spec.key];
      else extraParams[spec.key] = next[spec.key];
    }
    onChange({ ...value, extraParams });
  }} />;
}
