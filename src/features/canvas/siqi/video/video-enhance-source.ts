import { modelCapabilityConfigFor, DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS, type VideoProcessingConfig, type AiConfig } from "./video-processing-adapter";
import type { CanvasNodeData } from "./video-media-adapter";
export type VideoEnhanceBitrateLevel = "low" | "medium" | "high";

export type VideoEnhanceParams = {
    model: string;
    resolution: string;
    /** 仅 fpsPolicy=user_select 时有值；保持原帧率时不发送。 */
    fps?: number;
    bitrateLevel?: VideoEnhanceBitrateLevel;
    bitrate?: number;
};

export function videoEnhanceProfile(config: AiConfig, model: string) {
    const video = modelCapabilityConfigFor(config, model).video;
    const processing: VideoProcessingConfig = video?.processing || { operation: 'enhance', fpsPolicy: "keep_source", maxSourceSeconds: DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS };
    return {
        resolutions: video?.resolutions?.length ? video.resolutions : ["720p", "1080p", "2k", "4k"],
        defaultResolution: video?.defaultResolution || "1080p",
        processing,
        maxSourceSeconds: processing.maxSourceSeconds || DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS,
    };
}

/** 目标分辨率档对应的短边像素，用于置灰低于源视频的档位。 */
export function videoEnhanceResolutionShortEdge(resolution: string) {
    const value = resolution.trim().toLowerCase();
    if (value === "2k") return 1440;
    if (value === "4k") return 2160;
    const numeric = Number.parseInt(value, 10);
    return Number.isFinite(numeric) ? numeric : 0;
}

/** MediaKit 视频画质增强工具输入规格：短边 [360,1080]、长边 [360,1920]、时长不超过后台上限。 */
export function videoEnhanceSourceError(node: CanvasNodeData, maxSourceSeconds: number) {
    const metadata = node.metadata;
    if (!metadata?.storageKey && !metadata?.content) return "视频节点为空，无法画质增强";
    const durationMs = metadata.durationMs || 0;
    if (durationMs > maxSourceSeconds * 1000) return `源视频时长超过 ${maxSourceSeconds} 秒上限，请先截取片段后再增强`;
    const width = metadata.naturalWidth || 0;
    const height = metadata.naturalHeight || 0;
    if (width > 0 && height > 0) {
        const short = Math.min(width, height);
        const long = Math.max(width, height);
        if (short < 360 || short > 1080 || long > 1920) return `源视频分辨率 ${width}×${height} 不受支持：短边需在 360–1080、长边不超过 1920`;
    }
    return "";
}

