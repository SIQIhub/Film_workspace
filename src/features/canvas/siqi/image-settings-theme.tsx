import { ConfigProvider } from "antd";
import type { ReactNode } from "react";
import type { CanvasTheme } from "./siqi-theme";

// Keep SIQI's controls and inherit the current canvas shell's semantic palette.
export function ImageSettingsTheme({ children }: { theme: CanvasTheme; children: ReactNode }) {
    return (
        <ConfigProvider
            theme={{
                token: { fontFamily: "var(--font-ui)", fontSize: 13, colorBgContainer: "var(--canvas-node-field-bg)", colorBgElevated: "var(--canvas-node-menu-bg)", colorBorder: "var(--line-strong)", colorText: "rgb(var(--text-rgb))", colorTextPlaceholder: "rgb(var(--text-subtle-rgb))", colorTextDescription: "rgb(var(--text-muted-rgb))" },
                components: {
                    Button: { defaultBg: "var(--canvas-node-field-bg)", defaultBorderColor: "var(--line-strong)", defaultColor: "rgb(var(--text-rgb))" },
                    Input: { activeBg: "var(--canvas-node-field-bg)", hoverBg: "var(--canvas-node-field-bg)", activeBorderColor: "rgb(var(--text-rgb) / .35)", hoverBorderColor: "var(--line-strong)", activeShadow: "none" },
                    InputNumber: { activeBg: "var(--canvas-node-field-bg)", activeBorderColor: "rgb(var(--text-rgb) / .35)", hoverBorderColor: "var(--line-strong)", activeShadow: "none" },
                    Select: { optionSelectedBg: "var(--press)", optionActiveBg: "var(--hover)", optionSelectedColor: "rgb(var(--text-rgb))" },
                },
            }}
        >
            {children}
        </ConfigProvider>
    );
}
