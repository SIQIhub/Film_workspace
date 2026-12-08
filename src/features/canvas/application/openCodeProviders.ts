import type { OpenCodeProviderSyncInput } from '@/commands/opencode';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { listModelModes, modeParamDefaults } from '@/features/channels/application/modelModes';
import { render, resolveChannelEndpoint } from '@/features/channels/domain/template';
import { getChannelCredential } from '@/features/channels/store/channelStore';
import { usesOfficialSolResponses } from '@/features/channels/presets/openai';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { buildChatModelCatalog, type ChatCatalogEntry } from './chatModelCatalog';

function normalizeOpenCodeBaseUrl(baseUrl: string | undefined, chatPath?: string): string | undefined {
  const cleanBase = baseUrl?.trim().replace(/\/+$/, '');
  if (!cleanBase) return undefined;
  if (!chatPath) return cleanBase;
  const match = /^(.*)\/(?:chat\/completions|messages|responses)$/i.exec(chatPath.trim());
  if (!match) return cleanBase;
  const prefix = match[1].replace(/\/+$/, '');
  if (!prefix || cleanBase.endsWith(prefix)) return cleanBase;
  return `${cleanBase}${prefix.startsWith('/') ? prefix : `/${prefix}`}`;
}

function protocolToOpenCodePackage(protocol: ChatCatalogEntry['agentProtocol']): string {
  switch (protocol) {
    case 'anthropic-messages':
      return '@ai-sdk/anthropic';
    case 'openai-responses':
      return '@ai-sdk/openai';
    case 'google-gemini':
      return '@ai-sdk/google';
    case 'openai-chat-completions':
    default:
      return '@ai-sdk/openai-compatible';
  }
}

function nativeOpenCodeBaseUrl(channel: NonNullable<ReturnType<typeof resolveNativeChannelModel>>, protocol: ChatCatalogEntry['agentProtocol']): string | undefined {
  const { profile, model } = channel;
  const mode = model.modes && listModelModes(model).find((entry) => entry.operation === 'chat');
  if (model.modes && !mode) return undefined;
  const op = mode?.operationSpec ?? profile.operations.chat;
  if (!op || op.method !== 'POST' || op.body !== 'json' || op.response.mode !== 'sync') return undefined;
  const path = op.path.trim();
  if (!/^\/(?!\/)/.test(path)) return undefined;
  if (protocol === 'google-gemini') {
    return /\/models\/\{\{model\}\}:/.test(path) ? normalizeOpenCodeBaseUrl(profile.baseUrl) : undefined;
  }
  const suffix = protocol === 'anthropic-messages' ? '/messages'
    : protocol === 'openai-responses' ? '/responses' : '/chat/completions';
  if (!path.endsWith(suffix) || /[{}?#]/.test(path)) return undefined;
  const base = new URL(profile.baseUrl);
  const endpoint = resolveChannelEndpoint(base, path, 'base');
  if (endpoint.origin !== base.origin || endpoint.username || endpoint.password || !endpoint.pathname.endsWith(suffix)) return undefined;
  return `${endpoint.origin}${endpoint.pathname.slice(0, -suffix.length)}`;
}

function sanitizeSyncHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const clean = Object.fromEntries(
    Object.entries(headers).filter(([, v]) => typeof v === 'string' && v.trim().length > 0),
  );
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function buildOpenCodeProviderSyncCatalog(selectedModel: ChatCatalogEntry): {
  providers: OpenCodeProviderSyncInput[];
  selectedProviderId: string;
  defaultModel: string;
} {
  const usableEntries = buildChatModelCatalog(getChannelCatalogProviders()).filter((entry) => entry.usable && entry.id !== selectedModel.id);
  const customProviders = useCustomProvidersStore.getState().providers;
  const byProviderId = new Map<string, OpenCodeProviderSyncInput>();
  let selectedProviderId = selectedModel.providerId;

  for (const entry of [selectedModel, ...usableEntries]) {
    const nativeChannel = resolveNativeChannelModel(entry.id);
    const customProvider = customProviders.find((item) => item.id === entry.providerId);
    const syncId = nativeChannel?.profile.id ?? entry.providerId;
    if (entry.id === selectedModel.id) {
      selectedProviderId = syncId;
    }
    const pkg = protocolToOpenCodePackage(entry.agentProtocol);
    const baseUrl = nativeChannel
      ? nativeOpenCodeBaseUrl(nativeChannel, entry.agentProtocol)
      : normalizeOpenCodeBaseUrl(customProvider?.baseUrl, customProvider?.endpointPath);
    if (nativeChannel && !baseUrl) continue;

    let bucket = byProviderId.get(syncId);
    // The selected model owns this provider route for the turn. Siblings with different
    // endpoints or protocols get their own route when selected, never this model's route.
    if (nativeChannel && bucket && (bucket.baseUrl !== baseUrl || bucket.package !== pkg)) continue;
    if (!bucket) {
      const apiKey = (nativeChannel ? getChannelCredential(nativeChannel.profile.id) : null)
        || customProvider?.apiKey
        || undefined;
      const headers = sanitizeSyncHeaders(nativeChannel?.profile.headers ?? customProvider?.extraHeaders);
      bucket = {
        id: syncId,
        name: nativeChannel?.profile.name ?? entry.providerLabel,
        package: pkg,
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(headers ? { headers } : {}),
        models: [],
      };
      byProviderId.set(syncId, bucket);
    }

    if (!bucket.models.some((item) => item.id === entry.modelId)) {
      let reasoningEffort: unknown;
      if (entry.agentProtocol === 'openai-chat-completions' || entry.agentProtocol === 'openai-responses') {
        const mode = nativeChannel && listModelModes(nativeChannel.model).find(item => item.operation === 'chat');
        const template = mode?.operationSpec?.template ?? nativeChannel?.profile.operations.chat?.template;
        const body = template && typeof template === 'object' && !Array.isArray(template) ? template : undefined;
        const reasoning = body?.reasoning;
        const field = entry.agentProtocol === 'openai-chat-completions' ? body?.reasoning_effort
          : reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning) ? reasoning.effort : undefined;
        if (field !== undefined) reasoningEffort = render(field, { param: mode ? modeParamDefaults(mode) : {} });
        else if (nativeChannel && usesOfficialSolResponses(nativeChannel.profile, entry.modelId)) reasoningEffort = mode?.params.find(param => param.key === 'reasoning_effort')?.default;
        if (!nativeChannel) {
          const defaults = customProvider?.extraParams?.defaultRequestParams;
          if (defaults && typeof defaults === 'object' && 'reasoning_effort' in defaults) reasoningEffort = defaults.reasoning_effort;
        }
      }
      bucket.models.push({
        id: entry.modelId,
        modelId: entry.modelId,
        name: entry.modelLabel,
        ...(typeof reasoningEffort === 'string' && reasoningEffort.trim() ? { reasoningEffort: reasoningEffort.trim() } : {}),
      });
    }
  }

  if (!byProviderId.get(selectedProviderId)?.models.some(item => item.id === selectedModel.modelId)) {
    throw new Error('所选文字渠道的 OpenCode 请求地址不可用');
  }

  return {
    providers: Array.from(byProviderId.values()),
    selectedProviderId,
    defaultModel: `${selectedProviderId}/${selectedModel.modelId}`,
  };
}

export function canUseOpenCodeProvider(model: ChatCatalogEntry): boolean {
  const channel = resolveNativeChannelModel(model.id);
  return !channel || Boolean(nativeOpenCodeBaseUrl(channel, model.agentProtocol));
}
