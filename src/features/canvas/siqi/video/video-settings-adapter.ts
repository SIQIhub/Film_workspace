export type VideoCapabilityConfig = { resolutions: string[]; ratios: string[]; duration: { selection: 'range' | 'options'; min?: number; max?: number; step?: number; default: number; options: number[] }; generateAudio: { supported: boolean; default: boolean }; watermark: { supported: boolean; default: boolean } };
export const VIDEO_DURATION_MIN = 1;
export const boolConfig = (value: string | undefined, fallback: boolean) => value === undefined ? fallback : value === 'true';
export const formatVideoResolutionLabel = (value: string) => value === 'auto' ? '自动' : value.toUpperCase();
export const isVideoResolutionMatch = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
export const videoDurationOptions = (profile: VideoCapabilityConfig) => profile.duration.options;
export function preserveVideoSettings(profile: VideoCapabilityConfig, values: { seconds?: string; resolution?: string; ratio?: string }) {
  return { seconds: values.seconds || String(profile.duration.default), resolution: values.resolution || profile.resolutions[0] || '', ratio: values.ratio || profile.ratios[0] || '' };
}
export function videoDimensionsForRatioAndResolution(ratio: string, resolution: string) {
  const size = /^(\d+)x(\d+)$/i.exec(resolution);
  if (size) return { width: Number(size[1]), height: Number(size[2]) };
  const shortEdge = Number(/^(\d+)p$/i.exec(resolution)?.[1]);
  const pair = /^(\d+):(\d+)$/.exec(ratio);
  if (!shortEdge || !pair) return undefined;
  const x = Number(pair[1]); const y = Number(pair[2]);
  return { width: Math.round(shortEdge * x / Math.min(x, y)), height: Math.round(shortEdge * y / Math.min(x, y)) };
}
