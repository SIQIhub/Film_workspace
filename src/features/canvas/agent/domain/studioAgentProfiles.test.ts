import { describe, expect, it } from 'vitest';
import { getBundledAgentMarkdown } from '@/commands/skillsFs';
import {
  buildCreationEditingResultV1,
  buildHubCanvasOrchestratorInstructions,
  buildStudioClipAgentInstructions,
  compileStudioStagePlanV2,
  detectStudioRouteKind,
  getHubSubagentProfile,
  HUB_SUBAGENT_PROFILES,
  parseReplyProtocol,
  STUDIO_EDITING_AGENT_MINIMAL_SP,
} from './studioAgentProfiles';

describe('studioAgentProfiles', () => {
  it('exposes MiniMax V3 dual-core agent + code-agent roster backed by bundled markdown with legacy aliases', () => {
    expect(HUB_SUBAGENT_PROFILES.map((item) => item.id)).toEqual(['agent', 'code-agent']);
    expect(getBundledAgentMarkdown('agent').length).toBeGreaterThan(0);
    expect(getBundledAgentMarkdown('code-agent').length).toBeGreaterThan(0);

    const instructions = buildHubCanvasOrchestratorInstructions();
    expect(instructions).toContain('AssetOrganizer');
    expect(instructions).toContain('<reply>');
    expect(instructions).toContain('code-agent');

    expect(getHubSubagentProfile('v2-director').id).toBe('agent');
    expect(getHubSubagentProfile('v2-script-agent').id).toBe('code-agent');
    expect(getHubSubagentProfile('v2-editing-agent').id).toBe('code-agent');
    expect(getHubSubagentProfile('generic-subagent').id).toBe('code-agent');
  });

  it('routes studio intents and aligns stagePlan v2 workflowIds with agentSkills.ts', () => {
    expect(detectStudioRouteKind('帮我口播粗剪')).toBe('roughcut');
    expect(detectStudioRouteKind('自动 match_bgm 卡点')).toBe('match_bgm');
    expect(detectStudioRouteKind('修正字幕错别字')).toBe('subtitle_effect');

    const bgmPlan = compileStudioStagePlanV2('match_bgm');
    expect(bgmPlan?.version).toBe(2);
    expect(bgmPlan?.stages.map((stage) => stage.id)).toEqual([
      'bgm-structure',
      'bgm-beat-align',
      'bgm-apply',
    ]);
    expect(bgmPlan?.stages[0]?.executor.workflowId).toBe('studio.match_bgm');
    expect(bgmPlan?.stages[1]?.executor.agentRole).toBe('code-agent');

    const subtitlePlan = compileStudioStagePlanV2('subtitle_effect');
    expect(subtitlePlan?.stages[0]?.executor.workflowId).toBe('studio.subtitle_effect');
  });

  it('builds studio clip instructions with minimal SP and stagePlan', () => {
    const text = buildStudioClipAgentInstructions({ userText: '做一遍 roughcut' });
    expect(text).toContain(STUDIO_EDITING_AGENT_MINIMAL_SP.slice(0, 32));
    expect(text).toContain('studio.roughcut');
    expect(text).toContain('creation.editing-result.v1');
  });

  it('parses <reply> anti-inquiry protocol', () => {
    expect(parseReplyProtocol('已完成粗剪。')).toEqual({
      visibleText: '已完成粗剪。',
      isBlockingInquiry: false,
      hadReplyToken: false,
    });
    expect(parseReplyProtocol('希望对哪些素材做什么处理？<reply>')).toEqual({
      visibleText: '希望对哪些素材做什么处理？',
      isBlockingInquiry: true,
      hadReplyToken: true,
    });
    expect(parseReplyProtocol('问一句？<reply>\n额外尾巴')).toMatchObject({
      isBlockingInquiry: false,
      hadReplyToken: true,
    });
  });

  it('builds creation.editing-result.v1 verification receipts', () => {
    const blocked = buildCreationEditingResultV1({
      status: 'completed',
      summary: '',
      requireMutation: true,
      evidence: [],
    });
    expect(blocked.schema).toBe('creation.editing-result.v1');
    expect(blocked.acceptance).toBe('pending');
    expect(blocked.status).toBe('blocked');

    const ok = buildCreationEditingResultV1({
      status: 'completed',
      summary: '已写入',
      revision: 3,
      requireMutation: true,
      evidence: [{ kind: 'draft_applied', noOp: false }],
    });
    expect(ok.acceptance).toBe('met');
    expect(ok.revision).toBe(3);
  });
});
