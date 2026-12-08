import { resolveNativeChannelModel, submitChannelChat } from '@/features/channels/application/channelService';
import { adaptChannelChatPayload } from '@/features/channels/runtime/channelChatPayload';

export interface AiConfig { textModel: string; model?: string }
export interface ResponseFunctionTool { type: 'function'; function: { name: string; description: string; strict?: boolean; parameters: Record<string, unknown> } }
export interface ResponseInputMessage { role: 'system' | 'user' | 'assistant'; content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: string } }> }
export interface ToolResponseResult { content: string; toolCalls: Array<{ id?: string; type?: 'function'; function: { name: string; arguments: string } }> }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** Host protocol adapters return their original response; preserve structured calls from all four protocols. */
export function decodeToolResponse(raw: unknown, text = ''): ToolResponseResult {
  const root = object(raw);
  const message = object(object(array(root.choices)[0]).message);
  const calls: ToolResponseResult['toolCalls'] = [];
  const add = (name: unknown, args: unknown, id?: unknown) => {
    if (typeof name !== 'string' || !name.trim()) return;
    calls.push({ ...(typeof id === 'string' ? { id } : {}), type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) } });
  };
  for (const item of array(message.tool_calls)) { const call = object(item); const fn = object(call.function); add(fn.name, fn.arguments, call.id); }
  for (const item of array(root.output)) { const call = object(item); if (call.type === 'function_call') add(call.name, call.arguments, call.call_id); }
  for (const item of array(root.content)) { const call = object(item); if (call.type === 'tool_use') add(call.name, call.input, call.id); }
  for (const candidate of array(root.candidates)) for (const part of array(object(object(candidate).content).parts)) { const fn = object(object(part).functionCall); add(fn.name, fn.args); }
  return { content: text || (typeof message.content === 'string' ? message.content : ''), toolCalls: calls };
}
export async function requestToolResponse(config: AiConfig, messages: ResponseInputMessage[], tools: ResponseFunctionTool[], choice: { type: 'function'; name: string }, _unused?: unknown, options?: { signal?: AbortSignal }): Promise<ToolResponseResult> {
  const native = resolveNativeChannelModel(config.model || config.textModel);
  if (!native) throw new Error('所选文本/视觉模型渠道不可用');
  const payload = adaptChannelChatPayload(native.profile, { model: native.model.id, messages, tools, tool_choice: { type: 'function', function: { name: choice.name } } }, native.model.id);
  const result = await submitChannelChat(native.profile, native.model.id, payload, options?.signal);
  return decodeToolResponse(result.raw, result.text);
}
