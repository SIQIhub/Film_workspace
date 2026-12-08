import { describe, expect, it } from 'vitest';
import { stageAgentTools } from './stageAgentTools';

describe('stageAgentTools lifecycle fixes', () => {
  it('accepts empty stage_query arguments via optional nodeId', () => {
    const tool = stageAgentTools.find((item) => item.name === 'stage_query');
    expect(tool).toBeTruthy();
    const parsed = tool!.schema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const data = parsed.data as { nodeId?: string | null };
      expect(data.nodeId ?? null).toBeNull();
    }
  });

  it('marks stage_capture as read risk so preview frames do not require approval', () => {
    const tool = stageAgentTools.find((item) => item.name === 'stage_capture');
    expect(tool).toBeTruthy();
    expect(tool!.risk).toBe('read');
  });

  it('allows optional workspace on stage_open', () => {
    const tool = stageAgentTools.find((item) => item.name === 'stage_open');
    expect(tool).toBeTruthy();
    const parsed = tool!.schema.safeParse({ nodeId: 'stage-1' });
    expect(parsed.success).toBe(true);
  });
});
