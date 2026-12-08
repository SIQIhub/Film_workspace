import { useState } from "react";
import "./canvas-node-camera-controls.css";
import { Camera } from "lucide-react";
import { useSiqiTranslation as useTranslation } from "./siqi-i18n";

import { AppModal } from "./app-modal";
import { canvasThemes, useActiveTheme, type CanvasTheme } from "./siqi-theme";
import type { CameraControlOptions } from "./camera-prompt-library";
import { CanvasNodeCameraPanel } from "./canvas-node-camera-dialog";

type CanvasCameraControlPopoverProps = {
    cameraControl?: CameraControlOptions;
    onCameraControlChange: (options: CameraControlOptions) => void;
    theme?: CanvasTheme;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    compact?: boolean;
};

export function CanvasCameraControlPopover({ cameraControl, onCameraControlChange, theme: overrideTheme, compact = false, open: controlledOpen, onOpenChange }: CanvasCameraControlPopoverProps) {
    const { t } = useTranslation();
    const [localOpen, setLocalOpen] = useState(false);
    const activeTheme = useActiveTheme();
    const theme = overrideTheme ?? canvasThemes[activeTheme];
    const open = controlledOpen ?? localOpen;
    const setOpen = (next: boolean) => {
        setLocalOpen(next);
        onOpenChange?.(next);
    };
    const cameraEnabled = cameraControl?.enabled === true;
    return (
        <>
            <button
                type="button"
                className={`canvas-node-composer-camera-tools-trigger inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-[var(--fs-tiny)] transition-colors ${compact ? "is-compact size-8 justify-center" : "h-8"}`}
                style={{
                    background: cameraEnabled ? `${theme.node.activeStroke}66` : theme.node.fill,
                    color: cameraEnabled ? theme.node.panel : theme.node.text,
                }}
                aria-pressed={cameraEnabled}
                aria-label={t("canvasA.camera.label")}
                title={cameraEnabled ? t("canvasA.camera.labelEnabled") : t("canvasA.camera.label")}
                onClick={() => setOpen(true)}
            >
                <Camera className="size-3.5" />
                {!compact ? <span>{t("canvasA.camera.short")}</span> : null}
            </button>
            {open ? (
                <AppModal title={null} closable={false} open centered footer={null} width={780} flush onCancel={() => setOpen(false)}>
                    <CanvasNodeCameraPanel
                        cameraControl={cameraControl}
                        onClose={() => setOpen(false)}
                        onConfirm={(options) => {
                            onCameraControlChange({ ...cameraControl, ...options });
                            setOpen(false);
                        }}
                    />
                </AppModal>
            ) : null}
        </>
    );
}
