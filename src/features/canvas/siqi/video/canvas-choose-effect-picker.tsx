// Migrated from SIQI Design web/src/components/canvas/canvas-choose-effect-picker.tsx; host imports/data only.
import { useSiqiTranslation as useTranslation } from "../siqi-i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { CanvasToolPopover } from "../canvas-tool-popover";
import { useInfiniteQuery } from "@tanstack/react-query";
import { LoaderCircle, Wrench, X, XCircle, Aperture } from "lucide-react";

import { useMaterialLibraryStore } from "@/features/library/materials/materialStore";
import { usePromptLibraryStore } from "@/stores/promptLibraryStore";
import { findVideoTool, listTools, type ToolScope, type ToolSummary } from "./video-tools";
import { FEED_TABS, toAbsoluteUrl } from "../canvas-tool-presentation";

const EFFECT_TOOL_PAGE_SIZE = 40;
const SEARCH_DEBOUNCE_MS = 250;

function resolvePreviewUrl(value?: string) {
    const text = (value || "").trim();
    if (/^data:(?:image|video)\//i.test(text)) return text;
    return toAbsoluteUrl(text);
}

export function CanvasChooseEffectPicker({
    open,
    onOpenChange,
    activeToolId,
    activeLabel,
    scope = "public",
    onSelect,
    onClear,
}: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** 当前提示词中 effect 工具标签的 toolId，未选择时为 undefined。 */
    activeToolId?: number | string;
    /** 当前 effect 标签的 label 段，列表未加载或查不到时用于按钮回显。 */
    activeLabel?: string;
    /** 工具范围初始值（public/favorites/custom），弹层内可切换，语义与侧边栏工具面板一致。 */
    scope?: ToolScope;
    onSelect: (toolId: number | string, label: string) => void;
    /** 关闭已选特效：从提示词移除 effect 工具标签。 */
    onClear?: () => void;
}) {
    const { t } = useTranslation();
    const [internalOpen, setInternalOpen] = useState(false);
    const [searchInput, setSearchInput] = useState("");
    const [searchText, setSearchText] = useState("");
    const [scopeTab, setScopeTab] = useState(scope);
    const actualOpen = open ?? internalOpen;
    const setOpen = (next: boolean) => {
        setInternalOpen(next);
        onOpenChange?.(next);
    };

    useEffect(() => {
        const timer = window.setTimeout(() => setSearchText(searchInput.trim()), SEARCH_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [searchInput]);

    const userId = "local-workspace";
    const materialRevision = useMaterialLibraryStore((s) => s.revision);
    const favorites = usePromptLibraryStore((s) => s.favoritePrompts);
    const toolsQuery = useInfiniteQuery({
        queryKey: ["canvas-tools", userId, "effect-picker", scopeTab, searchText, materialRevision, scopeTab === "favorites" ? favorites : null],
        queryFn: ({ signal, pageParam }) => listTools({ page: pageParam, pageSize: EFFECT_TOOL_PAGE_SIZE, scope: scopeTab, type: "effect", search: searchText || undefined }, { signal }),
        initialPageParam: 1,
        getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.page + 1 : undefined),
        enabled: actualOpen,
    });
    const tools = toolsQuery.data?.pages.flatMap((page) => page.tools) ?? [];
    const liveActiveTool = useMemo(() => findVideoTool(activeToolId, "effect"), [activeToolId, materialRevision]);
    const activeTool = tools.find((tool) => tool.id === activeToolId) ?? liveActiveTool;
    const resolvedLabel = activeTool?.label || activeLabel;

    const handleSelect = (tool: ToolSummary) => {
        setOpen(false);
        onSelect(tool.id, tool.label);
    };

    return (
        <CanvasToolPopover
            label={t("canvasA.toolPicker.effect.select")}
            open={actualOpen}
            onOpenChange={setOpen}
            trigger={["click"]}
            autoAdjustOverflow
            scrollContent={false}
            content={
                <div
                    className="canvas-node-toolbar-menu canvas-node-toolbar-menu-style"
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <div className="canvas-node-toolbar-menu-stack max-h-[calc(100dvh-48px)]">
                        <div className="asset-filters shrink-0 border-b border-border/70 px-2 py-2">
                            <div className="asset-filter-row">
                                <div className="col-feed-tabs shrink-0">
                                    {FEED_TABS.map((tab) => (
                                        <button key={tab.id} type="button" className={`col-feed-tab${scopeTab === tab.id ? " on" : ""}`} aria-pressed={scopeTab === tab.id} onClick={() => setScopeTab(tab.id)}>
                                            {tab.label}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    className="asset-search min-w-0 flex-1"
                                    placeholder={t("canvasA.toolPicker.searchPlaceholder")}
                                    value={searchInput}
                                    onChange={(event) => setSearchInput(event.target.value)}
                                    aria-label={t("canvasA.toolPicker.effect.search")}
                                />
                                {searchInput ? (
                                    <button
                                        type="button"
                                        className="grid size-5 shrink-0 place-items-center rounded text-foreground/32 hover:bg-surface-hover hover:text-foreground"
                                        onClick={() => setSearchInput("")}
                                        aria-label={t("canvasA.toolPicker.clearSearch")}
                                    >
                                        <X className="size-3" />
                                    </button>
                                ) : null}
                            </div>
                        </div>
                        <div className="thin-scrollbar relative isolate grid min-h-0 max-h-80 grid-cols-5 gap-2 overflow-y-auto p-2" role="listbox" aria-label={t("canvasA.toolPicker.effect.list")}>
                            {toolsQuery.isPending ? (
                                <div className="col-span-5 grid h-24 place-items-center text-foreground/40">
                                    <LoaderCircle className="size-4 animate-spin" />
                                </div>
                            ) : toolsQuery.isError ? (
                                <div className="col-span-5 grid h-24 place-items-center text-xs text-foreground/40">{t("canvasA.toolPicker.effect.loadFailed")}</div>
                            ) : tools.length === 0 ? (
                                <div className="col-span-5 grid h-24 place-items-center text-xs text-foreground/40">{searchText ? t("canvasA.toolPicker.effect.noMatch") : t("canvasA.toolPicker.effect.empty")}</div>
                            ) : (
                                tools.map((tool) => <EffectToolCard key={tool.id} tool={tool} selected={tool.id === activeToolId} onSelect={handleSelect} />)
                            )}
                        </div>
                        {toolsQuery.hasNextPage && (
                            <button type="button" className="relative z-10 shrink-0 border-t border-border/70 py-1.5 text-xs hover:bg-surface-hover" disabled={toolsQuery.isFetchingNextPage} onClick={() => void toolsQuery.fetchNextPage()}>
                                {t("canvasA.toolPicker.loadMore")}
                            </button>
                        )}
                    </div>
                </div>
            }
        >
            <div
                role="button"
                tabIndex={0}
                className="canvas-node-composer-header-action is-labeled canvas-node-fixed-chip relative overflow-hidden cursor-pointer"
                title={resolvedLabel ? t("canvasA.toolPicker.effect.withLabel", { label: resolvedLabel }) : t("canvasA.toolPicker.effect.select")}
                aria-expanded={actualOpen}
                aria-haspopup="dialog"
                onClick={() => setOpen(true)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <Aperture className="size-3 shrink-0" />
                <span className="truncate">{resolvedLabel || t("canvasA.toolPicker.effect.short")}</span>
                {activeToolId != null && onClear ? (
                    <button
                        type="button"
                        aria-label={t("canvasA.toolPicker.effect.remove")}
                        onClick={(event) => {
                            event.stopPropagation();
                            onClear();
                        }}
                    >
                        <XCircle className="size-3" />
                    </button>
                ) : null}
            </div>
        </CanvasToolPopover>
    );
}

function EffectToolCard({ tool, selected, onSelect }: { tool: ToolSummary; selected: boolean; onSelect: (tool: ToolSummary) => void }) {
    const coverUrl = resolvePreviewUrl(tool.cover);
    const mediaUrl = resolvePreviewUrl(tool.mediaUrl);
    const videoRef = useRef<HTMLVideoElement>(null);
    const [hovered, setHovered] = useState(false);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        if (hovered && mediaUrl) {
            video.currentTime = 0;
            try { void Promise.resolve(video.play()).catch(() => {}); } catch {}
        } else if (!video.paused) {
            try { video.pause(); } catch {}
        }
    }, [hovered, mediaUrl]);

    return (
        <button
            type="button"
            role="option"
            aria-selected={selected}
            title={tool.desc || tool.label}
            className={`group flex flex-col gap-1 rounded-[var(--r-md)] border p-2 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:ring-2 focus-visible:ring-primary/35 focus-visible:outline-none ${selected ? "border-primary/60 ring-1 ring-primary/40" : "border-transparent"}`}
            onClick={() => onSelect(tool)}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-[var(--r-sm)] border border-border/60">
                {mediaUrl ? (
                    <video ref={videoRef} src={mediaUrl} poster={coverUrl || undefined} muted loop playsInline preload="none" className="h-full w-full object-cover" />
                ) : coverUrl ? (
                    <img src={coverUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                ) : (
                    <div className="grid h-full w-full place-items-center text-foreground/30">
                        <Wrench className="size-4" />
                    </div>
                )}
            </div>
            <span className="truncate text-center text-[var(--fs-label)] font-medium leading-4 text-foreground">{tool.label}</span>
        </button>
    );
}
