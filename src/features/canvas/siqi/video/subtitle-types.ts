import type { CSSProperties } from "react";
import type { DetectedFaceBox } from "@/commands/faceDetect";

export type SrtEntry = {
    index: number;
    startMs: number;
    endMs: number;
    text: string;
};

export type SubtitleHighlight = {
    entryIndex: number;
    start: number;
    end: number;
    highlightText: string;
    sourceText: string;
};

export type SubtitlePosition = "top" | "bottom" | "center";
export type SubtitleHighlightAnimation = "pop" | "wipe" | "none";

export type SubtitleStyle = {
    fontSize: number;
    color: string;
    position: SubtitlePosition;
    highlightEnabled: boolean;
    highlightBackgroundColor: string;
    highlightTextColor: string;
    highlightPaddingX: number;
    highlightPaddingY: number;
    highlightRadius: number;
    highlightAnimation: SubtitleHighlightAnimation;
    /** 单条字幕最多字符数，超过则自动切分。默认 35，范围 20~60 */
    maxCharsPerEntry: number;
    /** 是否启用自动切分。默认 true */
    autoResegment: boolean;
    /** 是否启用 UltraFace 人脸安全区自动避让。默认 true */
    faceSafePlacement?: boolean;
};

export function createDefaultSubtitleStyle(): SubtitleStyle {
    return {
        fontSize: 18,
        color: "#ffffff",
        position: "bottom",
        highlightEnabled: true,
        highlightBackgroundColor: "#111111",
        highlightTextColor: "#ffd54a",
        highlightPaddingX: 6,
        highlightPaddingY: 2,
        highlightRadius: 4,
        highlightAnimation: "pop",
        maxCharsPerEntry: 35,
        autoResegment: true,
        faceSafePlacement: true,
    };
}

export function resolveFaceSafeSubtitlePlacement(
    position: SubtitlePosition,
    avoidFaces?: readonly Pick<DetectedFaceBox, "normY" | "normH">[],
    faceSafePlacement = true,
): { css: CSSProperties; resolvedBand: "top" | "center" | "bottom" | "bottom-low" } {
    if (position === "top") {
        return { css: { top: "6%" }, resolvedBand: "top" };
    }
    if (position === "center") {
        return { css: { top: "50%", transform: "translateY(-50%)" }, resolvedBand: "center" };
    }

    if (faceSafePlacement && avoidFaces && avoidFaces.length > 0) {
        const invadingBottoms = avoidFaces
            .map((face) => face.normY + face.normH)
            .filter((bottomEdge) => Number.isFinite(bottomEdge) && bottomEdge > 0.76);
        if (invadingBottoms.length > 0) {
            const maxBottom = Math.max(...invadingBottoms);
            if (maxBottom <= 0.90) {
                return { css: { bottom: "2%" }, resolvedBand: "bottom-low" };
            }
            return { css: { top: "6%" }, resolvedBand: "top" };
        }
    }

    return { css: { bottom: "8%" }, resolvedBand: "bottom" };
}
