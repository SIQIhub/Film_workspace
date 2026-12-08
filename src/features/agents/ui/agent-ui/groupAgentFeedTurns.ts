import type { AgentFeedItem } from '@/features/canvas/agent/ui/agentPanelStore';

type ToolGroupItem = {
  id: string;
  kind: 'tool-group';
  tools: Array<Extract<AgentFeedItem, { kind: 'tool' }>>;
};

type FlatItem = AgentFeedItem | ToolGroupItem;

export type AgentFeedTurnGroup = {
  id: string;
  kind: 'turn';
  user?: Extract<AgentFeedItem, { kind: 'message' }>;
  reasoning: Array<Extract<AgentFeedItem, { kind: 'reasoning' }>>;
  skills: Array<Extract<AgentFeedItem, { kind: 'skill' }>>;
  body: FlatItem[];
  statuses: Array<Extract<AgentFeedItem, { kind: 'status' }>>;
  assistant?: Extract<AgentFeedItem, { kind: 'message' }>;
};

export type AgentFeedDisplayEntry =
  | AgentFeedTurnGroup
  | { id: string; kind: 'item'; item: FlatItem };

function isTurnScoped(item: FlatItem): boolean {
  if (item.kind === 'tool-group') return true;
  return item.kind === 'message'
    || item.kind === 'reasoning'
    || item.kind === 'skill'
    || item.kind === 'tool'
    || item.kind === 'status';
}

/**
 * Collapse a flat agent feed into JY-style turn cards:
 * user → reasoning/skills/tools → assistant → turn status, leaving plans/approvals as standalone items.
 * Late-arriving `skill` and `status` items pushed right after a streamed `assistant` message
 * remain attached to that turn rather than spawning an orphan card.
 */
export function groupAgentFeedIntoTurns(items: readonly FlatItem[]): AgentFeedDisplayEntry[] {
  const output: AgentFeedDisplayEntry[] = [];
  let turn: AgentFeedTurnGroup | null = null;
  const currentTurn = (): AgentFeedTurnGroup | null => turn;

  const flush = () => {
    if (!turn) return;
    if (
      turn.user
      || turn.assistant
      || turn.reasoning.length
      || turn.skills.length
      || turn.body.length
      || turn.statuses.length
    ) {
      output.push(turn);
    }
    turn = null;
  };

  const ensureTurn = (seedId: string) => {
    if (!turn) {
      turn = {
        id: `turn:${seedId}`,
        kind: 'turn',
        reasoning: [],
        skills: [],
        body: [],
        statuses: [],
      };
    }
    return turn;
  };

  for (const item of items) {
    if (item.kind === 'message' && item.role === 'user') {
      flush();
      const next = ensureTurn(item.id);
      next.user = item;
      continue;
    }

    if (item.kind === 'message' && item.role === 'assistant') {
      if (currentTurn()?.assistant) flush();
      const next = ensureTurn(item.id);
      next.assistant = item;
      continue;
    }

    if (!isTurnScoped(item)) {
      flush();
      output.push({ id: item.id, kind: 'item', item });
      continue;
    }

    // Post-answer skill receipts and turn status updates stay on the current turn;
    // new reasoning or tool work after an answer starts a continuation turn.
    if (currentTurn()?.assistant && item.kind !== 'skill' && item.kind !== 'status') {
      flush();
    }

    const next = ensureTurn(item.id);
    if (item.kind === 'reasoning') next.reasoning.push(item);
    else if (item.kind === 'skill') next.skills.push(item);
    else if (item.kind === 'status') next.statuses.push(item);
    else next.body.push(item);
  }

  flush();
  return output;
}
