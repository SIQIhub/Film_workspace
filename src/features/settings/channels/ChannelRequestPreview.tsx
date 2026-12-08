import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from 'lucide-react';
import { PopoverSurface, anchorBelow, type MenuAnchor, UiCheckbox, UiInput, UiSelect } from "@/components/ui";
import type {
  ChannelProfileV2,
} from "@/features/channels/domain/profile";
import { previewChannel } from "@/features/channels/application/channelService";
import { listModelModes, modeParamDefaults } from "@/features/channels/application/modelModes";
import type { JobRef } from "@/features/channels/runtime/types";

const SAMPLE_MIME = { image: "image/png", video: "video/mp4", audio: "audio/mpeg" } as const;

type Props = { profile: ChannelProfileV2 };
export function ChannelRequestPreview({ profile }: Props) {
  const { t } = useTranslation();
  const [modelId, setModelId] = useState("");
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [panel, setPanel] = useState<(MenuAnchor & { width: number }) | null>(null);
  const [prompt, setPrompt] = useState("A quiet cinematic scene");
  const model =
    profile.models.find((item) => item.id === modelId) ?? profile.models[0];
  const choices = model?.modes?.length
    ? listModelModes(model).map(mode => ({ id: mode.mode.id, label: `${mode.mode.label} · ${mode.operation}`, operation: mode.operation, mode }))
    : (model?.operations ?? []).map(operation => ({ id: operation, label: operation, operation, mode: null }));
  const enabled = choices.filter(choice => !model || !selected[model.id] || selected[model.id].includes(choice.id));
  const select = (ids: string[]) => { if (model) setSelected(current => ({ ...current, [model.id]: ids })); };
  const previews = enabled.map(({ id, label, operation, mode }) => {
    if (!model) return { id, label, content: t("rework.channels.missingModel") };
    const slots = mode?.slots ?? (operation === 'image.generate' ? [] : listModelModes(model)[0]?.slots ?? []);
    const refs: JobRef[] = slots.flatMap((slot) => Array.from({ length: Math.max(slot.min ?? 0, slot.max > 0 ? 1 : 0) }, (_, index) => ({
        kind: slot.kind,
        slot: slot.key,
        assetId: `sample-${slot.key}-${index + 1}`,
        path: `https://example.com/sample-${slot.key}-${index + 1}.${slot.kind === "image" ? "png" : slot.kind === "video" ? "mp4" : "mp3"}`,
        mime: SAMPLE_MIME[slot.kind],
      })));
    try {
      return { id, label, content: JSON.stringify(
        previewChannel(profile, {
          jobId: "preview",
          channelId: profile.id,
          modelId: model.id,
          ...(mode ? { modeId: mode.mode.id } : {}),
          operation,
          prompt,
          params: mode ? modeParamDefaults(mode) : {},
          refs,
          count: 1,
        }),
        null,
        2,
      ) };
    } catch (cause) {
      return { id, label, content: cause instanceof Error ? cause.message : String(cause) };
    }
  });
  return (
    <aside className="min-w-0 self-start rounded-[var(--r-lg)] border border-[var(--line)] bg-surface p-4 xl:sticky xl:top-0">
      <h3 className="mb-4 text-xs font-semibold text-text-dark">
        {t("rework.channels.review")}
      </h3>
      <div className="mb-3 grid gap-2">
        <UiSelect
          aria-label={t("rework.model")}
          value={model?.id ?? ""}
          onChange={(event) => setModelId(event.target.value)}
          className="text-xs"
        >
          {profile.models.map((item, index) => (
            <option key={index} value={item.id}>
              {item.id}
            </option>
          ))}
        </UiSelect>
        <button type="button" className="ui-input ui-select text-xs" aria-haspopup="dialog" aria-expanded={Boolean(panel)}
          onClick={event => setPanel(panel ? null : { ...anchorBelow(event.currentTarget), width: event.currentTarget.getBoundingClientRect().width })}>
          <span className="min-w-0 flex-1 truncate text-left">{t('rework.channels.operation')} · {enabled.length}/{choices.length}</span>
          <ChevronDown className="ui-select__chevron" data-open={Boolean(panel) || undefined} />
        </button>
        {panel && <PopoverSurface anchor={panel} width={panel.width} label={t('rework.channels.operation')} onClose={() => setPanel(null)}>
          <div role="group" aria-label={t('rework.channels.operation')} className="space-y-2 p-2">
            <label className="flex items-center gap-2 border-b border-line pb-2 text-xs">
              <UiCheckbox aria-label={t('ui.channels.setup.selectAll')} checked={choices.length > 0 && enabled.length === choices.length}
                onCheckedChange={checked => select(checked ? choices.map(choice => choice.id) : [])} />{t('ui.channels.setup.selectAll')}
            </label>
            {choices.map(choice => <label key={choice.id} className="flex items-center gap-2 text-xs">
              <UiCheckbox aria-label={choice.label} checked={enabled.some(entry => entry.id === choice.id)}
                onCheckedChange={checked => select(checked ? [...enabled.map(entry => entry.id), choice.id] : enabled.filter(entry => entry.id !== choice.id).map(entry => entry.id))} />{choice.label}
            </label>)}
          </div>
        </PopoverSurface>}
        <UiInput
          aria-label={t("rework.channels.samplePrompt")}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
      </div>
      <div className="ui-scrollbar max-h-[520px] space-y-4 overflow-auto">
        {previews.map(preview => <section key={preview.id} aria-label={preview.label}>
          <h4 className="mb-2 text-xs font-medium">{preview.label}</h4>
          <pre className="whitespace-pre-wrap break-all text-[11px] leading-6 text-text-muted">{preview.content}</pre>
        </section>)}
      </div>
      {!!profile.notes?.length && (
        <details className="mt-4 border-t border-[var(--line)] pt-3">
          <summary className="cursor-pointer text-xs text-text-muted">
            {t("rework.channels.evidence")}
          </summary>
          <ul className="mt-2 space-y-2 text-[11px] leading-5 text-text-muted">
            {profile.notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}
