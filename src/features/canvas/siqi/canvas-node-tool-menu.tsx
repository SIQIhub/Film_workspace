import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { MenuProps } from "antd";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { CanvasAnchoredDropdown as Dropdown } from "./canvas-anchored-dropdown";
import { CanvasToolMenuOption, CanvasToolMenuSurface } from "./canvas-tool-menu";
import { CanvasGridSplitPicker } from "./canvas-grid-split-picker";
import type { ImageSplitParams } from "./canvas-image-data";
import type { NodeToolbarGroup } from "./canvas-image-toolbar-tools";

export type ToolbarTool = {
    section?: string;
    description?: string;
    id: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    group: NodeToolbarGroup;
    order: number;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

const firstEnabledMenuItem = '[role^="menuitem"]:not([aria-disabled="true"])';

export function NodeDockMenuButton({
    menuId,
    label,
    icon,
    tools,
    openMenuId,
    onOpenChange,
    mediaMenu,
    placement = "top",
    iconOnly = false,
    split,
}: {
    menuId: string;
    label: string;
    icon: ReactNode;
    tools: ToolbarTool[];
    openMenuId: string | null;
    onOpenChange: (menuId: string, open: boolean) => void;
    mediaMenu: boolean;
    placement?: "top" | "topRight";
    iconOnly?: boolean;
    split?: { onSplit: (params: ImageSplitParams) => void };
}) {
    const open = openMenuId === menuId;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const keyboardOpen = useRef(false);
    const [splitPanelOpen, setSplitPanelOpen] = useState(false);
    useEffect(() => {
        if (!open) {
            setSplitPanelOpen(false);
            return;
        }
        const frame = requestAnimationFrame(() => {
            if (keyboardOpen.current) menuRef.current?.querySelector<HTMLElement>(firstEnabledMenuItem)?.focus();
            else triggerRef.current?.focus();
            keyboardOpen.current = false;
        });
        return () => cancelAnimationFrame(frame);
    }, [open]);
    useLayoutEffect(() => {
        if (!open || !splitPanelOpen) return;
        const menu = menuRef.current;
        const picker = menu?.querySelector<HTMLElement>(".canvas-grid-split-picker");
        if (!menu || !picker) return;
        let frame = 0;
        const placePicker = () => {
            frame = 0;
            const anchor = menu.getBoundingClientRect();
            const width = picker.offsetWidth;
            const height = picker.offsetHeight;
            const gap = 4;
            const inset = 12;
            const preferredLeft = anchor.right + gap + width <= window.innerWidth - inset ? anchor.right + gap : anchor.left - width - gap;
            const left = Math.max(inset, Math.min(preferredLeft, window.innerWidth - width - inset));
            const top = Math.max(inset, Math.min(anchor.top, window.innerHeight - height - inset));
            picker.style.left = `${left - anchor.left}px`;
            picker.style.top = `${top - anchor.top}px`;
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(placePicker);
        };
        const resizeObserver = new ResizeObserver(schedule);
        resizeObserver.observe(menu);
        resizeObserver.observe(picker);
        const popup = menu.closest(".ant-dropdown");
        const positionObserver = new MutationObserver(schedule);
        if (popup) positionObserver.observe(popup, { attributes: true, attributeFilter: ["style"] });
        window.addEventListener("resize", schedule);
        window.addEventListener("scroll", schedule, true);
        placePicker();
        picker.querySelector("button")?.focus({ preventScroll: true });
        return () => {
            if (frame) cancelAnimationFrame(frame);
            resizeObserver.disconnect();
            positionObserver.disconnect();
            window.removeEventListener("resize", schedule);
            window.removeEventListener("scroll", schedule, true);
        };
    }, [open, splitPanelOpen]);
    const sections = new Map<string, ToolbarTool[]>();
    for (const tool of tools) {
        const section = tool.danger ? "危险操作" : tool.section || "常用操作";
        const group = sections.get(section);
        if (group) group.push(tool);
        else sections.set(section, [tool]);
    }
    const spreadGroup = sections.size === 1 && tools.length > 1;
    const columns = spreadGroup || sections.size === 4 ? 2 : Math.min(sections.size, 3);
    const items: MenuProps["items"] = [...sections]
        .sort(([left], [right]) => Number(left === "危险操作") - Number(right === "危险操作"))
        .map(([section, entries]) => ({
            type: "group",
            key: section,
            label: section,
            children: entries.map((tool) => {
                const isSplit = Boolean(split && tool.id === "split");
                return {
                    key: tool.id,
                    icon: mediaMenu ? undefined : tool.icon,
                    role: tool.active === undefined ? "menuitem" : "menuitemcheckbox",
                    "aria-checked": tool.active,
                    "aria-description": tool.description,
                    title: tool.description,
                    "aria-haspopup": isSplit ? "dialog" : undefined,
                    "aria-expanded": isSplit ? splitPanelOpen : undefined,
                    label: mediaMenu ? (
                        <CanvasToolMenuOption icon={tool.icon} label={tool.label} checked={tool.active} endIcon={isSplit ? <ChevronRight aria-hidden className="canvas-grid-split-chevron" /> : undefined} />
                    ) : (
                        <div className="canvas-node-toolbar-menu-label" title={tool.description ? `${tool.label}：${tool.description}` : tool.label}>
                            <span className="canvas-node-toolbar-menu-name">
                                {tool.label}
                                {tool.active ? <Check className="size-3.5 shrink-0" /> : null}
                            </span>
                            {tool.description ? <div className="canvas-node-toolbar-menu-description">{tool.description}</div> : null}
                        </div>
                    ),
                    disabled: tool.disabled,
                    danger: tool.danger,
                    onClick: (info) => {
                        if (isSplit) {
                            info.domEvent.preventDefault();
                            info.domEvent.stopPropagation();
                            setSplitPanelOpen((current) => !current);
                            return;
                        }
                        onOpenChange(menuId, false);
                        tool.onClick();
                    },
                };
            }),
        }));
    return (
        <Dropdown
            open={open}
            trigger={["click"]}
            placement={placement}
            autoAdjustOverflow
            // rc-trigger preserves the placement offset while shifting. Use measured
            // padding for the gap so either flipped placement stays inside the viewport.
            align={{ offset: [0, 0], overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true } }}
            styles={{ root: { paddingBlock: 12 } }}
            onOpenChange={(nextOpen, info) => {
                if (info.source === "trigger") onOpenChange(menuId, nextOpen);
            }}
            menu={{ items, "aria-label": label }}
            autoFocus
            popupRender={(menu) => (
                <div
                    ref={menuRef}
                    className={`canvas-node-toolbar-menu${mediaMenu ? "" : " canvas-node-toolbar-menu-actions"}${split ? " canvas-node-toolbar-menu-split" : ""}`}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDownCapture={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            if (splitPanelOpen) {
                                setSplitPanelOpen(false);
                                menuRef.current?.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.focus({ preventScroll: true });
                                return;
                            }
                            triggerRef.current?.focus();
                            onOpenChange(menuId, false);
                        }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    {mediaMenu ? (
                        <CanvasToolMenuSurface columns={columns} spreadGroup={spreadGroup}>
                            {menu}
                        </CanvasToolMenuSurface>
                    ) : (
                        <div className="canvas-node-toolbar-menu-stack">{menu}</div>
                    )}
                    {splitPanelOpen && split ? (
                        <CanvasGridSplitPicker
                            onPick={(params) => {
                                setSplitPanelOpen(false);
                                onOpenChange(menuId, false);
                                split.onSplit(params);
                            }}
                        />
                    ) : null}
                </div>
            )}
        >
            <button
                ref={triggerRef}
                type="button"
                className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center rounded-[var(--dock-item-radius)] outline-none ${iconOnly ? "w-8 gap-2 px-0" : "gap-1 pl-2 pr-2"}`}
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="menu"
                title={label}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                        event.preventDefault();
                        if (open) menuRef.current?.querySelector<HTMLElement>(firstEnabledMenuItem)?.focus();
                        else {
                            keyboardOpen.current = true;
                            onOpenChange(menuId, true);
                        }
                    }
                    if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenChange(menuId, false);
                    }
                }}
            >
                <span className="grid size-3.5 shrink-0 place-items-center">{icon}</span>
                {!iconOnly ? (
                    <>
                        <span className="ml-0.5 inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{label}</span>
                        <ChevronDown className="canvas-node-toolbar-chevron size-3 shrink-0" aria-hidden />
                    </>
                ) : null}
            </button>
        </Dropdown>
    );
}
