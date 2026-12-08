import { t } from 'i18next';
import { isTauri } from '@tauri-apps/api/core';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { getChannelCatalogProviders, resolveChannelCatalogModelId } from '@/features/channels/application/channelCatalog';
import { CANVAS_NODE_TYPES } from '../../domain/canvasNodes';
import { buildAiTextUserPrompt, buildOpenAiChatPayload, collectAiTextInputs, computeAiTextInputHash, resolveAiTextResult } from '../aiText/helpers';
import { buildChatModelCatalog, type ChatCatalogEntry } from '../chatModelCatalog';
import { buildCustomChatCompletionRequestDebugPreview, streamCustomChatCompletion, submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import { GenerationInputError } from './types';
import type { AiTextInputPart, AiTextOpenAiChatPayload } from '../aiText/types';
import { generationCanvasMutations, previousGenerationVersions, type GenerationCanvasMutations } from './canvasMutations';
import { buildManagedNodeTextPrompt, generateManagedNodeText, normalizeNodeTextPreset, prepareNodeTextSkill, useNodeSkillSelections } from '../nodeSkillRunner';
import { canUseOpenCodeProvider } from '../openCodeProviders';

export interface TextRequestAssembly {
  entry: ChatCatalogEntry;
  provider: { id: string; label: string } | null;
  model: { id: string; modelId: string; label: string; supportsMultimodal: boolean } | null;
  inputHash: string;
  textPrompt: string;
  inputParts: AiTextInputPart[];
  inputDiagnostics: {
    userPromptIncluded: boolean;
    partCount: number;
    parts: Array<{kind: string; sourceType: string; sourceNodeId: string; label: string; jsonPath: string | null; contentCharacters: number | null}>;
  };
  payload: AiTextOpenAiChatPayload;
  stream: boolean;
  managedPrompt?: string;
  providerRequest: unknown;
}
function isLengthLimitedFinishReason(reason: string | null | undefined): boolean {
  return /length|max[_-]?tokens?|token[_-]?limit|output[_-]?limit|incomplete/i.test(reason ?? '');
}

function buildLengthLimitedWarning(reason: string): string {
  return `模型停止原因为 ${reason}，输出可能因为 token 上限被截断。请提高服务商配置里的 max_tokens/max_completion_tokens，或减少单次输出内容。`;
}
const STREAM_PREVIEW_MAX_LENGTH = 260;
const STREAM_PREVIEW_SEGMENT_LIMIT = 3;
const STREAM_PREVIEW_UPDATE_INTERVAL_MS = 900;

function createStreamPreview(fullText: string): string {
  const normalized = fullText.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '';
  }
  const segments = normalized.match(/[^。！？.!?]+[。！？.!?]?/g) ?? [normalized];
  const sentencePreview = segments.slice(0, STREAM_PREVIEW_SEGMENT_LIMIT).join('').trim();
  const preview = sentencePreview.length >= 40 ? sentencePreview : normalized;
  if (preview.length <= STREAM_PREVIEW_MAX_LENGTH) {
    return preview;
  }
  return `${preview.slice(0, STREAM_PREVIEW_MAX_LENGTH)}...`;
}
export async function assembleTextRequest(
  id: string,
  skillIds = useNodeSkillSelections.getState()[id],
): Promise<TextRequestAssembly> {
    const latestCanvas = useCanvasStore.getState();
    const node = latestCanvas.nodes.find(node => node.id === id);
    if (!node || node.type !== CANVAS_NODE_TYPES.aiText) throw new GenerationInputError('unsupported', 'Not a text generation node');
    const data = node.data;
    const settings = useSettingsStore.getState();
    const chatCatalog = buildChatModelCatalog(getChannelCatalogProviders());
    const modelId = typeof data.model === 'string' ? data.model : '';
    const entry = modelId ? chatCatalog.find(entry => entry.id === resolveChannelCatalogModelId(modelId))
      : chatCatalog.find(entry => entry.providerId === data.providerId) ?? chatCatalog[0];
    if (!entry) throw new GenerationInputError('missing-model', t('node.aiText.noChatModel'));
    if (!entry.usable) throw new GenerationInputError('missing-credentials', entry.notReadyReason ?? t('node.aiText.modelNotReady'));
    const previewParts = collectAiTextInputs(id, latestCanvas.nodes, latestCanvas.edges);
    const effectiveUserPrompt = typeof data.prompt === 'string' ? data.prompt : '';
    const preset = normalizeNodeTextPreset(data.textPresetKind);
    const { systemInstruction, taskHeader } = await prepareNodeTextSkill(preset, skillIds);
    const previewInputHash = computeAiTextInputHash({
      providerId: entry.providerId,
      model: entry.id,
      agentPrompt: preset ?? '',
      userPrompt: effectiveUserPrompt,
      parts: previewParts,
    });
    const userPrompt = [taskHeader, effectiveUserPrompt].filter(Boolean).join('\n\n');
    const previewComposedPrompt = buildAiTextUserPrompt(previewParts, userPrompt);
    const payload = await buildOpenAiChatPayload({
      model: entry.modelId,
      agentPrompt: systemInstruction,
      userPrompt,
      parts: previewParts,
    });
    const content = payload.messages.find((message) => message.role === 'user')?.content;
    const attachedImages = Array.isArray(content) ? content.filter((part) => part.type === 'image_url').length : 0;
    if (attachedImages !== previewParts.filter((part) => part.kind === 'image').length) {
      throw new GenerationInputError('invalid-input', '有参考图片无法读取，请重新选择图片后再生成');
    }
    const desktop = isTauri();
    const managedScript = desktop && preset === 'drama-script';
    if (managedScript && attachedImages) {
      throw new GenerationInputError('unsupported', '剧本预设的 OpenCode 文字接口暂不支持图片参考。可改用文本参考，或在普通文本生成中使用图片。');
    }
    const stream = !managedScript && settings.enableAiTextStreaming && entry.supportsStreaming !== false;
    const managedPrompt = managedScript || (desktop && !stream && !attachedImages && canUseOpenCodeProvider(entry))
      ? buildManagedNodeTextPrompt(systemInstruction, previewComposedPrompt) : undefined;
    return {
      entry,
      provider: { id: entry.providerId, label: entry.providerLabel },
      model: {
        id: entry.id,
        modelId: entry.modelId,
        label: entry.modelLabel,
        supportsMultimodal: entry.supportsMultimodal,
      },
      inputHash: previewInputHash,
      textPrompt: previewComposedPrompt,
      inputParts: previewParts,
      inputDiagnostics: {
        userPromptIncluded: effectiveUserPrompt.trim().length > 0,
        partCount: previewParts.length,
        parts: previewParts.map((part) => ({
          kind: part.kind,
          sourceType: part.sourceType,
          sourceNodeId: part.sourceNodeId,
          label: part.label,
          jsonPath: part.kind === 'text' ? part.jsonPath ?? null : null,
          contentCharacters: part.kind === 'text' ? part.content.length : null,
        })),
      },
      payload,
      stream,
      managedPrompt,
      providerRequest: managedPrompt
        ? { route: 'opencode-stateless', model: entry.modelId, prompt: managedPrompt }
        : buildCustomChatCompletionRequestDebugPreview(entry.id, payload, stream),
    };
}
export async function executeTextRequest(id: string, payloadPreview: TextRequestAssembly, resultNodeIds: string[], agentTurnId?: string, mutations: GenerationCanvasMutations = generationCanvasMutations(agentTurnId)) {
 const { updateNodeData } = mutations;
 mutations.assertCurrent();
 const initialCanvas = useCanvasStore.getState();
 const sourceNode = initialCanvas.nodes.find((node) => node.id === id);
 const nextEntry = payloadPreview.entry;
 const generationStartedAt = Date.now();
 const enableAiTextStreaming = payloadPreview.stream;

 resultNodeIds.push(id);
   updateNodeData(id, {
     providerId: nextEntry.providerId,
     model: nextEntry.id,
     lastError: null,
     generationError: null,
     generationFailure: null,
     isStreaming: enableAiTextStreaming,
     isGenerating: true,
     generationJobState: 'running',
     generationStartedAt,
     generationElapsedMs: null,
     generationFinishReason: null,
     generationWarning: null,
     streamPreview: null,
     streamReceivedCharacters: 0,
   });

      let rawOutput = '';
      let finishReason: string | null = null;
      let responseStatus: number | null = null;
      let requestDebug: unknown = payloadPreview.providerRequest ?? null;
      let rawStreamTail: string | null = null;
      let streamDiagnostics: unknown = null;
      let responseUsage: unknown = null;
      let streamFailureWarning: string | null = null;
      let lastStreamPreviewUpdateAt = 0;
      if (enableAiTextStreaming) try {
          const streamResult = await streamCustomChatCompletion(nextEntry.id, payloadPreview.payload, {
            onTextDelta: (_delta, fullText) => {
              rawOutput = fullText;
              const now = Date.now();
              if (now - lastStreamPreviewUpdateAt < STREAM_PREVIEW_UPDATE_INTERVAL_MS) {
                return;
              }
              lastStreamPreviewUpdateAt = now;
              updateNodeData(id, {
                ...(fullText.trim() ? { content: fullText, rawContent: fullText } : {}),
                streamPreview: createStreamPreview(fullText),
                streamReceivedCharacters: fullText.length,
                isStreaming: true,
                isGenerating: true,
                generationStartedAt,
                generationElapsedMs: null,
              });
            },
          });
          if (streamResult.text.trim()) {
            rawOutput = streamResult.text;
          }
          if (rawOutput.trim()) {
            updateNodeData(id, {
              content: rawOutput, rawContent: rawOutput,
              streamPreview: createStreamPreview(rawOutput),
              streamReceivedCharacters: rawOutput.length,
              isStreaming: true,
              isGenerating: true,
              generationStartedAt,
              generationElapsedMs: null,
            });
          }
          finishReason = streamResult.finishReason ?? null;
          responseStatus = typeof streamResult.status === 'number' ? streamResult.status : null;
          requestDebug = streamResult.requestDebug ?? requestDebug;
          rawStreamTail = streamResult.rawStreamTail ?? null;
          streamDiagnostics = streamResult.streamDiagnostics ?? null;
          responseUsage = streamResult.usage ?? null;
        } catch (streamError) {
          const message = streamError instanceof Error ? streamError.message : String(streamError);
          const diagnosticError = streamError as {
            status?: number;
            requestDebug?: unknown;
            rawStreamTail?: string | null;
            streamDiagnostics?: unknown;
          };
          responseStatus = typeof diagnosticError.status === 'number' ? diagnosticError.status : responseStatus;
          requestDebug = diagnosticError.requestDebug ?? requestDebug;
          rawStreamTail = diagnosticError.rawStreamTail ?? rawStreamTail;
          streamDiagnostics = diagnosticError.streamDiagnostics ?? streamDiagnostics;
          if (rawOutput.trim()) {
            streamFailureWarning = `流式输出中断，已保留已收到的内容。错误：${message}`;
            finishReason = finishReason ?? 'stream_error';

            updateNodeData(id, {
              streamPreview: createStreamPreview(rawOutput),
              streamReceivedCharacters: rawOutput.length,
              isStreaming: false,
              isGenerating: true,
              generationStartedAt,
              generationElapsedMs: null,
            });
          } else throw streamError;
      }

      if (payloadPreview.managedPrompt) {
        rawOutput = await generateManagedNodeText(nextEntry, payloadPreview.managedPrompt, mutations.assertCurrent, agentTurnId);
      } else if (!enableAiTextStreaming) {
        mutations.assertCurrent();
        const result = await submitCustomChatCompletion(nextEntry.id, payloadPreview.payload);
        rawOutput = result.text;
        finishReason = result.finishReason ?? finishReason;
        responseStatus = typeof result.status === 'number' ? result.status : responseStatus;
        requestDebug = result.requestDebug ?? requestDebug;
        responseUsage = result.usage ?? responseUsage;
        streamDiagnostics = result.usage
          ? {
            ...(streamDiagnostics && typeof streamDiagnostics === 'object' ? streamDiagnostics : {}),
            usage: result.usage,
          }
          : streamDiagnostics;
      }
      if (!rawOutput.trim()) throw new Error('本次未生成新内容');
      const resolvedResult = resolveAiTextResult(rawOutput);
      const parsedJson = resolvedResult.kind === 'json' ? resolvedResult.parsedJson ?? null : null;
      const baseParseError = resolvedResult.parseError ?? null;
      const lengthLimited = isLengthLimitedFinishReason(finishReason);
      const generationWarning = lengthLimited && finishReason
        ? buildLengthLimitedWarning(finishReason)
        : null;
      const combinedGenerationWarning = [streamFailureWarning, generationWarning]
        .filter((item): item is string => Boolean(item))
        .join('\n');
      const parseError = parsedJson === null && generationWarning
        ? '模型输出因长度限制截断，JSON 不完整。'
        : baseParseError;
      const generationElapsedMs = Math.max(0, Date.now() - generationStartedAt);
      const payloadDiagnostics = {
        inputDiagnostics: payloadPreview.inputDiagnostics,
        responseDiagnostics: {
          status: responseStatus,
          finishReason,
          usedStreaming: enableAiTextStreaming,
          outputCharacters: rawOutput.length,
          parsedAs: resolvedResult.kind,
          parseError,
          usage: responseUsage,
          rawStreamTail,
          streamDiagnostics,
        },
      };
      const {
        entry: _entry,
        inputDiagnostics: _inputDiagnostics,
        inputParts: _inputParts,
        ...payloadPreviewForStorage
      } = payloadPreview;
      const preparedPayload = {
        ...payloadPreviewForStorage,
        providerRequest: requestDebug,
      };
      const finalContent = resolvedResult.rawContent || rawOutput;
        updateNodeData(id, {
          content: finalContent,
          rawContent: finalContent,
          parsedJson,
          parseError,
          generationFinishReason: finishReason,
          generationWarning: combinedGenerationWarning || null,
          streamPreview: null,
          streamReceivedCharacters: null,
          isStreaming: false,
          isGenerating: false,
          generationStartedAt: null,
          generationElapsedMs,
          providerId: nextEntry.providerId,
          model: nextEntry.id,
          resultNodeId: id,
          generationJobState: 'succeeded',
          lastPreparedPayload: preparedPayload,
          lastPayloadDiagnostics: payloadDiagnostics,
          lastRunInputHash: payloadPreview.inputHash,
          lastOutputType: resolvedResult.kind,
          lastError: null,
          generationError: null,
          ...previousGenerationVersions(sourceNode?.data ?? {}, 'text', generationStartedAt),
        });
}
