// Migrated from SIQI canvas/nodes/media-conversion-node.tsx; the host owns execution and media.
import { Check, CheckCircle2, ChevronDown, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CanvasTheme } from '../shared/theme';
import { mediaConversionOperationLabel, MEDIA_CONVERSION_OPERATION_LABELS, type MediaConversionOperation, type MediaConversionNodeState } from './contracts';
const OPERATIONS = Object.keys(MEDIA_CONVERSION_OPERATION_LABELS) as MediaConversionOperation[];
export function PreviewToggle({ theme, pressed, label, onClick }: { theme: CanvasTheme; pressed: boolean; label: string; onClick: () => void }) {
    return <button type="button" aria-pressed={pressed} className="h-7 flex-1 rounded-[var(--r-sm)] px-2 text-[var(--fs-micro)] font-medium outline-none transition focus-visible:ring-2" style={{ background: pressed ? theme.accent.primary : "color-mix(in oklch, var(--foreground-muted) 10%, transparent)", color: pressed ? theme.accent.onPrimary : "var(--foreground-muted)", outlineColor: theme.accent.primary }} onClick={(event) => { event.stopPropagation(); onClick(); }} onMouseDown={(event) => event.stopPropagation()}>{label}</button>;
}

const OPERATION_MENU_GAP = 8;
const OPERATION_MENU_MARGIN = 8;
const OPERATION_MENU_ITEM_HEIGHT = 44;

export function OperationPicker({ theme, nodeId, value, disabled, onSelect }: { theme: CanvasTheme; nodeId: string; value: MediaConversionOperation; disabled: boolean; onSelect: (operation: MediaConversionOperation) => void }) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
    const selectedLabel = mediaConversionOperationLabel(value);

    const updatePosition = () => {
        const rect = triggerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const menuWidth = Math.max(280, Math.round(rect.width));
        const menuHeight = Math.min(300, OPERATIONS.length * OPERATION_MENU_ITEM_HEIGHT + 40);
        const spaceBelow = window.innerHeight - rect.bottom - OPERATION_MENU_MARGIN;
        const spaceAbove = rect.top - OPERATION_MENU_MARGIN;
        const openAbove = spaceBelow < menuHeight + OPERATION_MENU_GAP || spaceAbove >= spaceBelow;
        const maxLeft = Math.max(OPERATION_MENU_MARGIN, window.innerWidth - menuWidth - OPERATION_MENU_MARGIN);
        const maxTop = Math.max(OPERATION_MENU_MARGIN, window.innerHeight - menuHeight - OPERATION_MENU_MARGIN);
        const left = Math.min(Math.max(OPERATION_MENU_MARGIN, rect.left), maxLeft);
        const top = openAbove
            ? Math.max(OPERATION_MENU_MARGIN, rect.top - menuHeight - OPERATION_MENU_GAP)
            : Math.min(Math.max(OPERATION_MENU_MARGIN, rect.bottom + OPERATION_MENU_GAP), maxTop);
        setPosition({ left, top, width: menuWidth, maxHeight: menuHeight });
    };

    useLayoutEffect(() => {
        if (open) updatePosition();
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
            setOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        const reposition = () => updatePosition();
        document.addEventListener("pointerdown", close, true);
        document.addEventListener("keydown", closeOnEscape, true);
        window.addEventListener("resize", reposition);
        window.addEventListener("scroll", reposition, true);
        return () => {
            document.removeEventListener("pointerdown", close, true);
            document.removeEventListener("keydown", closeOnEscape, true);
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
        };
    }, [open]);

    const menuStyle: CSSProperties | undefined = position
        ? {
              left: position.left,
              top: position.top,
              width: position.width,
              maxHeight: position.maxHeight,
              background: theme.node.panel,
              borderColor: theme.node.edge,
              color: theme.node.text,
              boxShadow: "var(--shadow-pop)",
          }
        : undefined;

    const menu = open && position && typeof document !== "undefined"
        ? createPortal(
              <>
                  <div
                      className="canvas-plugin-surface fixed inset-0 z-[calc(var(--z-toast)-1)]"
                      aria-hidden="true"
                      onMouseDown={(event) => { event.stopPropagation(); setOpen(false); }}
                      onPointerDown={(event) => event.stopPropagation()}
                  />
                  <div
                      ref={menuRef}
                      id={`${nodeId}-operation-menu`}
                      role="listbox"
                      aria-label="转换方式"
                      data-canvas-no-zoom
                      className="canvas-plugin-surface fixed z-[var(--z-toast)] overflow-hidden rounded-[var(--r-lg)] border"
                      style={menuStyle}
                      onMouseDown={(event) => event.stopPropagation()}
                      onPointerDown={(event) => event.stopPropagation()}
                      onWheel={(event) => event.stopPropagation()}
                  >
                      <div className="border-b px-3 py-2 text-[var(--fs-micro)] font-semibold" style={{ borderColor: theme.node.edge, color: theme.node.muted }}>
                          选择转换方式
                      </div>
                      <div className="thin-scrollbar overflow-y-auto p-1" style={{ maxHeight: Math.max(0, position.maxHeight - 36) }}>
                          {OPERATIONS.map((operation) => {
                              const selected = operation === value;
                              return (
                                  <button
                                      key={operation}
                                      type="button"
                                      role="option"
                                      aria-selected={selected}
                                      className="flex w-full min-w-0 items-center gap-2 rounded-[var(--r-md)] px-2 py-2 text-left transition"
                                      style={{ background: selected ? theme.toolbar.itemHover : "transparent", color: selected ? theme.toolbar.activeText : theme.node.text }}
                                      onMouseEnter={(event) => {
                                          event.currentTarget.style.background = theme.toolbar.itemHover;
                                      }}
                                      onMouseLeave={(event) => {
                                          event.currentTarget.style.background = selected ? theme.toolbar.itemHover : "transparent";
                                      }}
                                      onClick={() => {
                                          onSelect(operation);
                                          setOpen(false);
                                      }}
                                  >
                                      <span className="min-w-0 flex-1">
                                          <span className="block text-[var(--fs-tiny)] font-semibold leading-5">{mediaConversionOperationLabel(operation)}</span>
                                          
                                      </span>
                                      {selected ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                                  </button>
                              );
                          })}
                      </div>
                  </div>
              </>,
              document.body,
          )
        : null;

    return (
        <div className={`relative ${open ? "z-[var(--z-toast)]" : ""}`}>
            <div className="mb-2 px-0.5 text-[var(--fs-micro)] font-medium" style={{ color: theme.node.muted }}>转换方式</div>
            <button
                ref={triggerRef}
                id={`${nodeId}-operation`}
                type="button"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? `${nodeId}-operation-menu` : undefined}
                disabled={disabled}
                data-canvas-no-zoom
                className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-[var(--r-md)] border px-2 text-left outline-none transition hover:brightness-[1.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                    borderColor: open ? theme.accent.primary : theme.node.edge,
                    background: open ? theme.toolbar.itemHover : theme.node.fill,
                    color: theme.node.text,
                    outlineColor: theme.accent.primary,
                    boxShadow: open ? `0 0 0 1px color-mix(in oklch, ${theme.accent.primary} 35%, transparent)` : undefined,
                }}
                onClick={() => { if (!disabled) setOpen((current) => !current); }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <span className="min-w-0 flex-1 truncate text-[var(--fs-tiny)] font-semibold">{selectedLabel}</span>
                <span
                    className="grid size-7 shrink-0 place-items-center rounded-[var(--r-sm)] border"
                    style={{
                        borderColor: open ? theme.accent.primary : theme.node.edge,
                        background: theme.node.panel,
                        color: open ? theme.accent.primary : theme.node.muted,
                    }}
                    aria-hidden="true"
                >
                    <ChevronDown className={`size-3.5 transition ${open ? "rotate-180" : ""}`} />
                </span>
            </button>
            {menu}
        </div>
    );
}

export function StatusBadge({ status }: { status: MediaConversionNodeState["status"] | "stale" }) {
    if (status === "processing") return <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-info)", background: "color-mix(in oklch, var(--status-info) 15%, transparent)" }}><LoaderCircle className="size-3 animate-spin" aria-hidden="true" />处理中</span>;
    if (status === "completed") return <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-success)", background: "color-mix(in oklch, var(--status-success) 15%, transparent)" }}><CheckCircle2 className="size-3" aria-hidden="true" />已完成</span>;
    if (status === "stale") return <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-warning)", background: "color-mix(in oklch, var(--status-warning) 15%, transparent)" }}><RefreshCw className="size-3" aria-hidden="true" />待更新</span>;
    if (status === "error") return <span className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-error)", background: "color-mix(in oklch, var(--status-error) 15%, transparent)" }}><CircleAlert className="size-3" aria-hidden="true" />失败</span>;
    if (status === "unavailable") return <span className="inline-flex shrink-0 items-center rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-warning)", background: "color-mix(in oklch, var(--status-warning) 15%, transparent)" }}>本地不可用</span>;
    if (status === "skipped") return <span className="inline-flex shrink-0 items-center rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--status-warning)", background: "color-mix(in oklch, var(--status-warning) 15%, transparent)" }}>已跳过</span>;
    return <span className="inline-flex shrink-0 items-center rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ color: "var(--foreground-muted)", background: "color-mix(in oklch, var(--foreground-muted) 12%, transparent)" }}>未开始</span>;
}

export function mediaConversionStatusLabel(status: MediaConversionNodeState["status"] | "stale") {
    if (status === "processing") return "正在处理";
    if (status === "completed") return "已完成";
    if (status === "stale") return "输入已变化，结果待更新";
    if (status === "unavailable") return "本地能力不可用";
    if (status === "skipped") return "未检测到人物姿态";
    if (status === "error") return "处理失败";
    return "尚未转换";
}

