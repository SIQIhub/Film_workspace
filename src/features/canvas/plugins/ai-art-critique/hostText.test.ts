import { expect, it, vi } from 'vitest';
vi.mock('@/features/channels/application/channelService', () => ({ resolveNativeChannelModel: vi.fn(), submitChannelChat: vi.fn() }));
import { decodeToolResponse } from './hostText';
it.each([
  { choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'report', arguments: '{"ok":true}' } }] } }] },
  { output: [{ type: 'function_call', name: 'report', arguments: '{"ok":true}' }] },
  { content: [{ type: 'tool_use', name: 'report', input: { ok: true } }] },
  { candidates: [{ content: { parts: [{ functionCall: { name: 'report', args: { ok: true } } }] } }] },
])('preserves structured response across supported protocols', raw => {
  expect(decodeToolResponse(raw).toolCalls[0].function).toEqual({ name: 'report', arguments: '{"ok":true}' });
});
