import type { AgentTurnMediaInput } from '@/features/canvas/agent/domain/agentModel';

type HomeAgentHandoff = { text: string; media: AgentTurnMediaInput[] };
let pendingMessage: HomeAgentHandoff | null = null;

export function queueHomeAgentMessage(text: string, media: AgentTurnMediaInput[]): void {
  pendingMessage = { text, media };
}

/** Take-once: a remount (including StrictMode's double effect) never resends the same message. */
export function takeHomeAgentMessage(): HomeAgentHandoff | null {
  const message = pendingMessage;
  pendingMessage = null;
  return message;
}
