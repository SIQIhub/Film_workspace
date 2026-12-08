import type { AgentInputItem } from '../domain/agentModel';
import type { AgentExecutionReceipt } from './agentApproval';
import { redactSensitiveValue } from './agentRedaction';

type ToolCall = Extract<AgentInputItem, { type: 'function_call' }>;

/** Close only an abandoned run. Preserve real outputs; never execute or imply success for a missing result. */
export function completeInterruptedAgentHistory(
  history: readonly AgentInputItem[],
  receiptFor: (call: ToolCall) => AgentExecutionReceipt | undefined = () => undefined,
): AgentInputItem[] {
  const items: AgentInputItem[] = [];
  let pending = new Map<string, ToolCall>();
  let receiving = false;
  const close = () => {
    for (const call of pending.values()) {
      const receipt = receiptFor(call);
      const output = receipt ? {
        receiptId: receipt.id, receiptStatus: receipt.status, result: receipt.output,
        recovery: receipt.safeRecovery, errorCode: receipt.errorCode,
        notice: 'Recovered from the existing execution receipt. Do not repeat completed or accepted work. Query the original job when the outcome is uncertain.',
      } : {
        ok: false, code: 'interrupted_without_result', outcome: 'unconfirmed',
        error: 'The previous run stopped without recording this tool result. Inspect current state before proceeding. Do not assume it succeeded or repeat a paid submission.',
      };
      items.push({ type: 'function_call_result', callId: call.callId, name: call.name, namespace: call.namespace, status: 'completed',
        output: JSON.stringify(redactSensitiveValue(output)) });
    }
    pending = new Map(); receiving = false;
  };
  for (const item of history) {
    if (item.type === 'function_call') {
      if (receiving || pending.has(item.callId)) close();
      pending.set(item.callId, item); items.push(item);
    } else if (item.type === 'function_call_result') {
      // A legacy orphan output cannot be sent as a provider tool message without its call.
      if (!pending.has(item.callId)) continue;
      pending.delete(item.callId); receiving = true; items.push(item);
    } else {
      if (pending.size) close();
      receiving = false; items.push(item);
    }
  }
  close();
  return items;
}
