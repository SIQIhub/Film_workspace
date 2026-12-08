import { useId, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Button, Popover } from "antd";
import { Settings2 } from "lucide-react";
import { usePopoverAnchorAlign } from "./use-popover-anchor-align";

export type CanvasSettingsPlacement = "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
const SETTINGS_POPOVER_VIEWPORT_GAP = 12;
const SETTINGS_HOST_TOKENS = ["--canvas-node-bg", "--canvas-node-menu-bg", "--canvas-node-field-bg", "--canvas-node-field-border", "--canvas-node-border", "--text-rgb", "--text-muted-rgb", "--text-subtle-rgb", "--raised-rgb", "--elevated-rgb", "--font-ui", "--line", "--line-strong", "--hover", "--press", "--shadow-pop"];
type SettingsPopoverProps = {
    label: string;
    summary: string;
    children: ReactNode;
    placement?: CanvasSettingsPlacement;
    buttonClassName?: string;
    width?: number;
    onOpenChange?: (open: boolean) => void;
    getPopupContainer?: (trigger: HTMLElement) => HTMLElement;
    autoAdjustOverflow?: boolean;
};

export function CanvasSettingsPopover({ label, summary, children, placement = "topLeft", buttonClassName, width = 356, onOpenChange, getPopupContainer, autoAdjustOverflow = true }: SettingsPopoverProps) {
    const [open, setOpen] = useState(false);
    const popoverRef = usePopoverAnchorAlign(open);
    const id = useId();
    const [hostTokens, setHostTokens] = useState<CSSProperties>({});
    useLayoutEffect(() => {
        const anchor = popoverRef.current?.nativeElement;
        if (!open || !anchor) return;
        // Portals leave .canvas-root; retain the exact tokens used by the node's existing shell.
        const computed = getComputedStyle(anchor);
        const inheritedTokens = Object.fromEntries(SETTINGS_HOST_TOKENS.map((name) => [name, computed.getPropertyValue(name).trim()]).filter(([, value]) => value));
        const composer = anchor.closest(".node-composer");
        if (composer) inheritedTokens["--font-ui"] = getComputedStyle(composer).fontFamily;
        setHostTokens(inheritedTokens as CSSProperties);
    }, [open, popoverRef]);
    const change = (next: boolean) => {
        setOpen(next);
        onOpenChange?.(next);
    };
    return (
        <Popover
            ref={popoverRef}
            open={open}
            onOpenChange={change}
            trigger="click"
            placement={placement}
            getPopupContainer={getPopupContainer}
            autoAdjustOverflow={autoAdjustOverflow}
            // 无箭头时不保留 placement 的负间距，避免原生 shift 后仍有边缘越界。
            align={autoAdjustOverflow ? { offset: [0, 0], overflow: { shiftX: true, shiftY: true } } : undefined}
            arrow={false}
            destroyOnHidden
            // shift 只会把浮层推到视口边缘；外层上下留 12px 透明内边距作为与视口、触发按钮的间距，内边距不接收指针。
            styles={{ root: { ...hostTokens, zIndex: "var(--z-dialog-popover)", paddingBlock: SETTINGS_POPOVER_VIEWPORT_GAP, pointerEvents: "none", fontFamily: "var(--font-ui)" }, container: { background: "var(--canvas-node-menu-bg)", color: "rgb(var(--text-rgb))", border: "1px solid var(--canvas-node-border)", borderRadius: "var(--r-lg)", boxShadow: "var(--shadow-pop)", padding: 12, pointerEvents: "auto" } }}
            content={
                <section
                    id={id}
                    aria-label={label}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    className="canvas-image-settings-popover overflow-y-auto overscroll-contain"
                    // 100px 已覆盖外层上下间距与容器内边距（共 48px），整体始终落在视口内。
                    style={{ width: `min(${width}px, calc(100vw - 48px))`, maxHeight: "min(560px, calc(100dvh - 100px))" }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Escape") change(false);
                    }}
                >
                    {children}
                </section>
            }
        >
            <Button
                type="text"
                size="small"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                aria-label={`${label}：${summary}`}
                title={`${label} · ${summary}`}
                className={`canvas-generation-settings-trigger ${buttonClassName || "canvas-node-composer-settings-trigger !h-8 !max-w-[180px] !justify-start !rounded-full !px-2"}`}
                style={{ fontFamily: "var(--font-ui)" }}
                icon={<Settings2 className="size-3.5" />}
            >
                <span className="truncate">{summary}</span>
            </Button>
        </Popover>
    );
}
