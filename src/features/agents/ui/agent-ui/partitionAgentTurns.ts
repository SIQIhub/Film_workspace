import type { CanvasAgentSessionMessage } from '@/features/canvas/agent/application/canvasAgentController';

export interface AgentTurnSlice {
  user?: CanvasAgentSessionMessage;
  assistant?: CanvasAgentSessionMessage;
}

export function sliceMessagesIntoTurns(messages: readonly CanvasAgentSessionMessage[]): AgentTurnSlice[] {
  const turns: AgentTurnSlice[] = [];
  let current: AgentTurnSlice = {};
  for (const message of messages) {
    if (message.role === 'user') {
      if (current.user || current.assistant) turns.push(current);
      current = { user: message };
      continue;
    }
    current.assistant = message;
    turns.push(current);
    current = {};
  }
  if (current.user || current.assistant) turns.push(current);
  return turns;
}

/** When the panel splits the last assistant out for tool/reasoning placement, merge that user with the active block. */
export function partitionThreadForWorkbench(input: {
  leadingMessages: readonly CanvasAgentSessionMessage[];
  trailingAssistant?: CanvasAgentSessionMessage;
}): { completedTurns: AgentTurnSlice[]; activeTurn?: AgentTurnSlice } {
  const turns = sliceMessagesIntoTurns(input.leadingMessages);
  if (!input.trailingAssistant) {
    return { completedTurns: turns };
  }
  const last = turns[turns.length - 1];
  if (last?.user && !last.assistant) {
    return { completedTurns: turns.slice(0, -1), activeTurn: { user: last.user, assistant: input.trailingAssistant } };
  }
  return { completedTurns: turns, activeTurn: { assistant: input.trailingAssistant } };
}