// Migrated from SIQI Design web/src/components/canvas/canvas-preset-picker.tsx; host imports/data only.
import { useEffect, useMemo, useState } from "react";
import { Input, Popover } from "antd";
import { LayoutTemplate, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { PROMPT_TEMPLATE_DEFINITIONS } from "@/features/canvas/application/promptTemplates";
import { builtInMaterials } from "@/features/library/materials/builtInMaterials";
import { materialPromptPort } from "@/features/library/materials/materialPromptPort";
import { matchesMaterialScope, type MaterialEntry } from "@/features/library/materials/materials";
import { useMaterialLibraryStore } from "@/features/library/materials/materialStore";
import { canvasThemes, useActiveTheme } from "../siqi-theme";
import { usePopoverAnchorAlign } from "../use-popover-anchor-align";
import type { CanvasPromptPreset } from "./video-presets";

type CanvasGenerationMode = "video" | "image" | "audio" | "text";

export type { CanvasPromptPreset };

function matchesGenerationMode(entry: MaterialEntry, mode: CanvasGenerationMode): boolean {
    if (mode === "image" || mode === "video" || mode === "text") {
        return matchesMaterialScope(entry, mode);
    }
    return entry.tags.some((tag) => tag === "audio" || tag === "音频");
}

export function CanvasPresetPicker({
    mode,
    open,
    onOpenChange,
    onSelect,
    compact = false,
    dense = false,
    appearance = "default",
}: {
    mode: CanvasGenerationMode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSelect: (preset: CanvasPromptPreset) => void;
    compact?: boolean;
    dense?: boolean;
    appearance?: "default" | "quiet";
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useActiveTheme()];
    const [internalOpen, setInternalOpen] = useState(false);
    const [query, setQuery] = useState("");
    const actualOpen = open ?? internalOpen;
    const popoverRef = usePopoverAnchorAlign(actualOpen);

    const storeEntries = useMaterialLibraryStore((s) => s.entries);
    const revision = useMaterialLibraryStore((s) => s.revision);
    const initialized = useMaterialLibraryStore((s) => s.initialized);
    const metadata = useMaterialLibraryStore((s) => s.metadata);

    useEffect(() => {
        if (actualOpen && !initialized) {
            void useMaterialLibraryStore.getState().initialize().catch(() => {});
        }
    }, [actualOpen, initialized]);

    const setOpen = (next: boolean) => {
        if (!next) setQuery("");
        setInternalOpen(next);
        onOpenChange?.(next);
    };

    const presets = useMemo(() => {
        const baseEntries = initialized || storeEntries.length > 0 ? storeEntries : builtInMaterials();
        const seenIds = new Set(baseEntries.map((item) => item.id));
        const portExtras = materialPromptPort
            .entries()
            .filter((item) => !seenIds.has(item.id) && metadata[item.id]?.enabled !== false)
            .map((item) => ({ ...item, ...metadata[item.id] }));

        const materialPresets = [...baseEntries, ...portExtras]
            .filter((entry) => entry.enabled && entry.kind === "preset" && matchesGenerationMode(entry, mode))
            .map((entry): CanvasPromptPreset => {
                const source = entry.source;
                const templateId = source.type === "promptTemplate" ? source.id : undefined;
                const templateDef = templateId
                    ? PROMPT_TEMPLATE_DEFINITIONS.find((def) => def.id === templateId)
                    : undefined;
                const resolvedName =
                    templateDef && entry.name === templateId ? t(templateDef.titleKey) : entry.name;
                const resolvedDesc =
                    entry.description ?? (templateDef ? t(templateDef.descriptionKey) : "");
                const modes = (entry.scopes ?? []).filter(
                    (scope): scope is Extract<typeof scope, CanvasGenerationMode> =>
                        scope === "image" || scope === "video" || scope === "text",
                );
                return {
                    id: entry.id,
                    name: resolvedName,
                    description: resolvedDesc,
                    prompt: entry.prompt,
                    modes: modes.length > 0 ? modes : [mode],
                    source: "builtin",
                };
            });

        const normalized = query.trim().toLowerCase();
        return materialPresets.filter(
            (preset) =>
                !normalized ||
                `${preset.name} ${preset.description} ${preset.prompt}`.toLowerCase().includes(normalized),
        );
    }, [initialized, metadata, mode, query, revision, storeEntries, t]);

    const content = (
        <div
            data-canvas-no-zoom
            className="canvas-preset-picker-menu w-[var(--panel-width-compact)] max-w-[calc(100vw-24px)]"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <Input
                className="canvas-preset-picker-search"
                variant="borderless"
                autoFocus
                allowClear
                size="small"
                prefix={<Search className="size-3.5" />}
                placeholder="搜索预设或已加入技能"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
            />
            <div className="thin-scrollbar mt-1 max-h-72 space-y-0.5 overflow-y-auto">
                {presets.length ? (
                    presets.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            aria-label={preset.name}
                            className="canvas-preset-picker-option"
                            onClick={() => {
                                onSelect(preset);
                                setOpen(false);
                            }}
                        >
                            <span
                                className="canvas-preset-picker-option-icon"
                                style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}
                            >
                                <LayoutTemplate className="size-3.5" />
                            </span>
                            <span className="min-w-0 flex-1 text-left">
                                <span
                                    className="flex items-center gap-2 text-xs font-semibold"
                                    style={{ color: theme.node.text }}
                                >
                                    <span className="truncate">{preset.name}</span>
                                </span>
                                {preset.description ? (
                                    <span
                                        className="block truncate text-[11px]"
                                        style={{ color: theme.node.muted }}
                                    >
                                        {preset.description}
                                    </span>
                                ) : null}
                            </span>
                        </button>
                    ))
                ) : (
                    <div className="py-8 text-center text-xs" style={{ color: theme.node.muted }}>
                        没有匹配的预设
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <Popover
            ref={popoverRef}
            open={actualOpen}
            onOpenChange={setOpen}
            trigger="click"
            placement="topLeft"
            arrow={false}
            content={content}
            classNames={{
                root: "canvas-preset-picker-popover",
                container: "canvas-composer-popover-surface",
                content: "canvas-composer-popover-content",
            }}
        >
            <button
                type="button"
                className={`canvas-preset-picker-trigger ${appearance === "quiet" ? "canvas-node-composer-header-action" : ""} inline-flex shrink-0 items-center justify-center gap-1 rounded-lg transition focus-visible:outline-none ${compact ? "size-6" : dense ? "h-6 px-2" : "h-7 px-2"}`}
                style={
                    appearance === "quiet"
                        ? undefined
                        : { background: theme.accent.primarySoft, color: theme.accent.primary }
                }
                title={appearance === "quiet" ? "提示词模板" : "打开提示词预设"}
                aria-label={appearance === "quiet" ? "提示词模板" : "打开提示词预设"}
                aria-expanded={actualOpen}
            >
                {appearance === "quiet" ? (
                    <LayoutTemplate className="size-3" />
                ) : (
                    <LayoutTemplate className={dense ? "size-3" : "size-3.5"} />
                )}
                {compact ? null : (
                    <span className="text-[var(--fs-tiny)] font-medium">
                        {appearance === "quiet" ? "提示词模板" : "预设"}
                    </span>
                )}
            </button>
        </Popover>
    );
}
