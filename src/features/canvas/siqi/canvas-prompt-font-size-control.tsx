import { Type } from "lucide-react";
import { Popover } from "antd";
import { useSiqiTranslation as useTranslation } from "./siqi-i18n";


export function CanvasPromptFontSizeControl({ compact = false, fontSize, setFontSize }: {
    compact?: boolean;
    fontSize: number;
    setFontSize: (size: number) => void;
}) {
    const { t } = useTranslation();
    const slider = (
        <label
            className="flex h-7 shrink-0 items-center gap-2 px-2 text-xs"
            data-canvas-no-drag
            data-canvas-no-zoom
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            title={t("canvasB.promptFontSize.title")}
        >
            <Type className="size-4" aria-hidden="true" />
            <input
                type="range"
                min={10}
                max={20}
                step={1}
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.currentTarget.value))}
                aria-label={t("canvasB.promptFontSize.label")}
                aria-valuetext={t("canvasB.promptFontSize.valueText", { size: fontSize })}
                className="w-20 cursor-ew-resize"
            />
            <span className="w-8 tabular-nums">{fontSize}px</span>
        </label>
    );
    if (!compact) return slider;
    return (
        <Popover trigger="click" arrow={false} placement="topRight" content={slider} getPopupContainer={(trigger) => trigger.closest<HTMLElement>(".ant-modal") ?? document.body} styles={{ root: { zIndex: "var(--z-dialog-popover)" } }}>
            <button type="button" className="canvas-node-composer-header-action is-icon" aria-label={t("canvasB.promptFontSize.label")} title={t("canvasB.promptFontSize.title")}>
                <Type aria-hidden />
            </button>
        </Popover>
    );
}
