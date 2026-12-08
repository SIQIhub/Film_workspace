import { describe, expect, it } from 'vitest';
import { groupAgentFeedIntoTurns } from './groupAgentFeedTurns';
import type { AgentFeedItem } from '@/features/canvas/agent/ui/agentPanelStore';

describe('groupAgentFeedIntoTurns', () => {
  it('groups user, reasoning, tools, and assistant into one turn', () => {
    const feed: AgentFeedItem[] = [
      { id: 'u1', kind: 'message', role: 'user', text: '解释一下', createdAt: 1 },
      { id: 'r1', kind: 'reasoning', summary: 'reading image', detail: 'detail', createdAt: 2 },
      {
        id: 't1',
        kind: 'tool',
        toolName: 'canvas_query',
        status: 'succeeded',
        createdAt: 3,
      },
      { id: 'a1', kind: 'message', role: 'assistant', text: '这是一张赛博武侠图', createdAt: 4 },
    ];
    const grouped = groupAgentFeedIntoTurns(feed);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      kind: 'turn',
      user: { id: 'u1' },
      assistant: { id: 'a1' },
    });
    if (grouped[0].kind === 'turn') {
      expect(grouped[0].reasoning).toHaveLength(1);
      expect(grouped[0].body).toHaveLength(1);
    }
  });

  it('keeps plan items outside turns', () => {
    const feed: AgentFeedItem[] = [
      { id: 'u1', kind: 'message', role: 'user', text: 'hi', createdAt: 1 },
      {
        id: 'p1',
        kind: 'plan',
        plan: {
          id: 'plan',
          originalMessage: 'hi',
          revision: 1,
          status: 'pending',
          steps: [],
          createdAt: 2,
        },
        createdAt: 2,
      },
      { id: 'a1', kind: 'message', role: 'assistant', text: 'ok', createdAt: 3 },
    ];
    const grouped = groupAgentFeedIntoTurns(feed);
    expect(grouped.map((entry) => entry.kind)).toEqual(['turn', 'item', 'turn']);
  });

  it('attaches post-stream skill and status items to the active turn instead of spawning an orphan card', () => {
    const feed: AgentFeedItem[] = [
      { id: 'u1', kind: 'message', role: 'user', text: '生成分镜', createdAt: 1 },
      { id: 's1', kind: 'status', status: 'completed', text: '已完成', runId: 'run-1', createdAt: 2 },
      { id: 'r1', kind: 'reasoning', summary: 'thinking', detail: 'full reasoning', createdAt: 3 },
      { id: 't1', kind: 'tool', toolName: 'canvas_command', status: 'succeeded', createdAt: 4 },
      { id: 'a1', kind: 'message', role: 'assistant', text: '分镜已就绪', createdAt: 5 },
      {
        id: 'sk1',
        kind: 'skill',
        skillIds: ['storyboard-planning'],
        reason: '匹配分镜',
        estimatedTokens: 120,
        toolCount: 1,
        mode: 'local-router',
        deferredToolCount: 0,
        createdAt: 6,
      },
    ];
    const grouped = groupAgentFeedIntoTurns(feed);
    expect(grouped).toHaveLength(1);
    if (grouped[0].kind === 'turn') {
      expect(grouped[0].skills).toHaveLength(1);
      expect(grouped[0].statuses).toHaveLength(1);
      expect(grouped[0].body).toHaveLength(1);
      expect(grouped[0].assistant?.text).toBe('分镜已就绪');
    }
  });
});
