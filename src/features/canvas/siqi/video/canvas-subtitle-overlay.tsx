import {
    resolveFaceSafeSubtitlePlacement,
    type SubtitleHighlight,
    type SubtitleStyle,
} from "./subtitle-types";
import { SubtitleHighlightedText } from "./canvas-subtitle-text";

type CanvasSubtitleOverlayProps = {
    text: string;
    highlight?: SubtitleHighlight;
    style: SubtitleStyle;
    avoidFaces?: Parameters<typeof resolveFaceSafeSubtitlePlacement>[1];
};

/**
 * 画布视频节点上的实时字幕叠加层：支持按字幕样式与 UltraFace 人脸检测框动态避让定位。
 * 纯展示层（pointer-events-none），不拦截画布拖拽与播放器控件。
 */
export function CanvasSubtitleOverlay({ text, highlight, style, avoidFaces }: CanvasSubtitleOverlayProps) {
    const placement = resolveFaceSafeSubtitlePlacement(
        style.position,
        avoidFaces,
        style.faceSafePlacement !== false,
    );
    return (
        <div
            data-subtitle-placement={placement.resolvedBand}
            className="pointer-events-none absolute inset-x-0 z-10 flex justify-center"
            style={{ ...placement.css, paddingLeft: "4%", paddingRight: "4%" }}
        >
            <span
                className="max-w-full whitespace-pre-wrap text-center"
                style={{
                    fontSize: style.fontSize,
                    lineHeight: 1.4,
                    color: style.color,
                    textShadow: "0 1px 3px rgba(0, 0, 0, 0.9)",
                }}
            >
                <SubtitleHighlightedText text={text} highlight={highlight} style={style} />
            </span>
        </div>
    );
}
