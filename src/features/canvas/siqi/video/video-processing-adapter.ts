import { useMemo, useSyncExternalStore } from 'react';
import type { ChannelProfileV2, ModelSpec } from '@/features/channels/domain/profile';
import { credentialConfigured, subscribeChannelCredentials, useChannelStore, type ChannelRecord } from '@/features/channels/store/channelStore';
import { listModelModes } from '@/features/channels/application/modelModes';
import type { CanvasNodeData } from './video-media-adapter';
export { videoEnhanceProfile, videoEnhanceSourceError, videoEnhanceResolutionShortEdge } from './video-enhance-source';
export type { VideoEnhanceParams, VideoEnhanceBitrateLevel } from './video-enhance-source';
export interface VideoProcessingEntry { id: string; profile: ChannelProfileV2; model: ModelSpec; usable: boolean }
export type AiConfig = { model?: string; processingModels?: VideoProcessingEntry[] };
export type VideoProcessingConfig = NonNullable<ModelSpec['processing']>;
export type VideoDepthParams = { model: string };
export type LogicalModelQuote = { billingMode?: string };
export const DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS = 180;
export const MEDIAKIT_DEPTH_MAX_SOURCE_SECONDS = 600;
export function buildVideoProcessingCatalog(channels: readonly ChannelRecord[]): VideoProcessingEntry[] {
  return channels.filter(row => row.origin === 'native').flatMap(({ profile }) => profile.models.flatMap(model => {
    if (!model.processing || !listModelModes(model).some(mode => mode.operation === 'video.generate')) return [];
    return [{ id: JSON.stringify([profile.id, model.id]), profile, model,
      usable: profile.auth.type === 'none' || credentialConfigured(profile.id) }];
  }));
}
export function useVideoProcessingConfig(): AiConfig {
  const channels = useChannelStore(state => state.channels);
  const availability = () => channels.map(row => credentialConfigured(row.profile.id) ? '1' : '0').join('');
  const credentials = useSyncExternalStore(subscribeChannelCredentials, availability, availability);
  return useMemo(() => ({ processingModels: buildVideoProcessingCatalog(channels) }), [channels, credentials]);
}
export function listVideoProcessingModels(config: AiConfig, operation: string): string[] {
  return (config.processingModels ?? []).filter(row => row.usable && row.model.processing?.operation === operation).map(row => row.id);
}
export function modelCapabilityConfigFor(config: AiConfig, model: string): { video?: { resolutions?: string[]; defaultResolution?: string; processing?: VideoProcessingConfig } } {
  const entry = config.processingModels?.find(row => row.id === model);
  if (!entry) return {};
  const resolution = entry.model.params.find(param => param.key === 'resolution');
  return { video: { resolutions: resolution?.options?.flatMap(option => typeof option.value === 'string' ? [option.value] : []),
    defaultResolution: typeof resolution?.default === 'string' ? resolution.default : undefined, processing: entry.model.processing } };
}
export function modelDisplayName(config: AiConfig, model: string) {
  const entry = config.processingModels?.find(row => row.id === model);
  return entry ? `${entry.profile.name} · ${entry.model.label || entry.model.id}` : model;
}
// The host uses users' own provider accounts; SIQI's platform credit quotation is not applicable.
export function videoEnhanceQuoteRequest(_config: AiConfig, _params: unknown, _duration?: number): undefined { return undefined; }
export function videoDepthQuoteRequest(_config: AiConfig, _params: unknown, _duration?: number): undefined { return undefined; }
export function modelQuoteDescription(_quote: LogicalModelQuote): string { return ''; }
export async function quoteModel(_request: unknown, _signal?: AbortSignal): Promise<{ quote: LogicalModelQuote }> { throw new Error('当前渠道使用供应商账户结算'); }
export function videoDepthSourceError(node: CanvasNodeData, maxSeconds: number): string {
  if (!node.metadata?.content && !node.metadata?.storageKey) return '视频原件不可用';
  if ((node.metadata?.durationMs || 0) > maxSeconds * 1000) return `源视频超过 ${maxSeconds} 秒上限`;
  return '';
}
