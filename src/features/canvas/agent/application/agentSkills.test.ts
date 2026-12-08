import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_AGENT_SKILLS,
  buildSkillContext,
  loadAgentSkillContext,
  resolveAgentToolPolicy,
  routeAgentSkills,
  validateSkillCatalog,
  validateSkillDefinition,
  type SkillDefinitionV1,
} from './agentSkills';
import { resetMemorySkillOverlayForTests, skillsFsImportArchive, skillsFsReadInstructions } from '@/commands/skillsFs';

describe('agent skill router', () => {
  it('validates the twelve shipped skill packages and safe namespaces', () => {
    expect(BUILTIN_AGENT_SKILLS).toHaveLength(12);
    expect(validateSkillCatalog(BUILTIN_AGENT_SKILLS)).toEqual([]);
  });

  it('delegates the motion package for both automatic and manual assistant selection', async () => {
    const motion = await skillsFsReadInstructions('mg-sdk', true, ['references/styles.md']);
    const headings = ['核心技术契约（确定性时间求值与离线自包含）', '15 种官方风格矩阵'];
    for (const heading of headings) expect(motion).toContain(heading);
    for (const explicitSkillIds of [undefined, ['mg-sdk']]) {
      const context = await loadAgentSkillContext({ text: '动画动效', explicitSkillIds });
      expect(context.selections.map(({ skill }) => skill.id)).toEqual(['mg-sdk']);
      expect(context.instructions).toContain('code-agent');
      for (const heading of headings) expect(context.instructions).not.toContain(heading);
    }
    await skillsFsImportArchive({ fileName: 'mg-sdk.md', bytesBase64: Buffer.from(
      '---\nname: mg-sdk\nskillId: mg-sdk\ndescription: Fixture motion package\n---\nPRIVATE-MOTION-BODY',
    ).toString('base64') });
    try {
      const selected = await loadAgentSkillContext({ text: '测试', explicitSkillIds: ['mg-sdk'] });
      expect(selected.selections[0].skill.source).toBe('user');
      expect(selected.instructions).not.toContain('PRIVATE-MOTION-BODY');
      expect((await loadAgentSkillContext({ text: '动画动效' })).selections[0].skill.source).toBe('builtin');
    } finally {
      resetMemorySkillOverlayForTests();
    }
  });

  it('replaces shortened builtin blurbs with the bundled disk SKILL.md when a starter selects the old id', () => {
    const context = buildSkillContext({
      text: '从剧本生成分镜与资产',
      surface: 'canvas',
      explicitSkillIds: ['aigc-text-to-singlefilm-v3'],
    });
    expect(context.selections.map((item) => item.skill.id)).toEqual(['aigc-text-to-singlefilm-v3']);
    expect(context.instructions).toContain('一字不差');
    expect(context.instructions).not.toContain('逐项把剧本节拍映射到 storyboard.table.create');
  });

  it('routes single and cross-domain requests deterministically within the three-skill budget', () => {
    expect(routeAgentSkills({ text: '把这段故事拆成六个分镜镜头' }).map((item) => item.skill.id))
      .toEqual(['aigc-text-to-singlefilm-v3']);
    expect(routeAgentSkills({ text: '用参考图规划分镜并在导演台录制视频' }).map((item) => item.skill.id))
      .toEqual(['aigc-text-to-singlefilm-v3', 'imagegen', 'video-gen']);
    const diagnosis = buildSkillContext({ text: '4K 3:4 生图失败，帮我诊断 Issue 11', errorCode: 'pixel-limit' });
    expect(diagnosis.selections.map(({ skill }) => skill.id)).toEqual(['imagegen']);
    expect(diagnosis.toolNamespaces).toContain('diagnostics');
  });

  it('exposes canvas operations for prompt editing requests without requiring the user to repeat node types', () => {
    for (const text of ['把提示词都改成赛博朋克风格并生成', 'Update all prompts and generate']) {
      const context = buildSkillContext({ text, surface: 'canvas' });
      expect(resolveAgentToolPolicy({ skillContext: context, supportsVision: false, supportsToolSearch: false }).toolKinds).toContain('canvas');
    }
    expect(resolveAgentToolPolicy({
      skillContext: buildSkillContext({ text: '你好', surface: 'canvas' }),
      supportsVision: false,
      supportsToolSearch: false,
    }).toolKinds).toEqual([]);
  });

  it('loads the built-in skills for asset and shot-prompt actions using the canvas wording', async () => {
    const assets = 'aigc-film-assets';
    const film = 'aigc-text-to-singlefilm-v3';
    const cases: Array<[string, string[]]> = [
      ['帮我整理资产', [assets]],
      ['资产整理', [assets]],
      ['从分镜整理资产', [assets, film]],
      ['生成分镜提示词', [film, 'video-gen']],
      ['整理笔记', []],
      ['生成图片提示词', ['imagegen']],
    ];
    for (const [text, expected] of cases) {
      const context = await loadAgentSkillContext({ text });
      expect(context.selections.map(({ skill }) => skill.id), text).toEqual(expected);
      for (const id of expected) expect(context.instructions).toContain(`(${id})`);
    }
    const manual = await loadAgentSkillContext({ text: '整理资产', explicitSkillIds: ['imagegen'] });
    expect(manual.selections.map(({ skill }) => skill.id)).toEqual(['imagegen']);
    for (const text of ['检查资产原图', '质检这组资产']) {
      const review = await loadAgentSkillContext({ text, surface: 'canvas' });
      expect(review.instructions).toContain('references/assets-review.md');
      expect(review.instructions).toContain('关键样本抽检');
    }
  });

  it('keeps unmatched requests minimal and never loads every skill detail', () => {
    const unmatched = buildSkillContext({ text: '你好' });
    expect(unmatched.selections).toEqual([]);
    expect(unmatched.instructions).toContain('澄清');
    expect(unmatched.estimatedTokens).toBe(0);
    expect(resolveAgentToolPolicy({
      skillContext: unmatched,
      supportsVision: true,
      supportsToolSearch: false,
    })).toMatchObject({ mode: 'minimal', toolKinds: [] });

    const selected = buildSkillContext({ text: '帮我诊断 429 错误' });
    const allDetailTokens = BUILTIN_AGENT_SKILLS.reduce((sum, skill) => sum + skill.estimatedTokens, 0);
    expect(selected.selections).toEqual([]);
    expect(selected.toolNamespaces).toContain('diagnostics');
    expect(selected.estimatedTokens).toBeLessThan(allDetailTokens);
    expect(selected.instructions).not.toContain('操作导演台角色');
  });

  it('keeps the prior task tools for short parameter and confirmation continuations only', () => {
    expect(buildSkillContext({
      text: '16比9，2k，神里绫华',
      recentUserText: '帮我生成图片吧',
    }).selections.map((item) => item.skill.id)).toContain('imagegen');
    expect(buildSkillContext({
      text: '继续',
      recentUserText: '帮我生成图片吧\n16比9，2k，神里绫华\n默认',
    }).selections.map((item) => item.skill.id)).toContain('imagegen');
    for (const statusQuestion of [
      '生成吧',
      '你直接帮我提交生成呀',
      '现在直接生成',
      '开始执行吧',
      '帮我提交一下',
      '我已经选好了',
      '模型选好了，继续',
      '你看看现在生成完成了吗',
      '生成好了吗',
      '看看状态',
      '现在进度怎么样',
      '结果出来了吗',
      '图片生成了吗',
    ]) {
      expect(buildSkillContext({
        text: statusQuestion,
        recentUserText: '帮我生成图片吧，16比9，2k，神里绫华',
      }).selections.map((item) => item.skill.id), statusQuestion).toContain('imagegen');
    }
    expect(buildSkillContext({
      text: '你好',
      recentUserText: '帮我生成图片吧',
    }).selections).toEqual([]);
    expect(buildSkillContext({ text: '生成吧' }).selections).toEqual([]);
    expect(buildSkillContext({ text: '你直接帮我提交生成呀', recentUserText: '帮我写份文档' }).selections)
      .not.toContainEqual(expect.objectContaining({ skill: expect.objectContaining({ id: 'imagegen' }) }));
  });

  it('derives equivalent local and tool-search permissions from selected skills', () => {
    const context = buildSkillContext({ text: '检查供应商配置并诊断 endpoint 错误' });
    const local = resolveAgentToolPolicy({ skillContext: context, supportsVision: false, supportsToolSearch: false, protocol: 'openai-responses' });
    const searched = resolveAgentToolPolicy({ skillContext: context, supportsVision: false, supportsToolSearch: true, protocol: 'openai-responses' });
    expect(local.mode).toBe('local-router');
    expect(searched.mode).toBe('tool-search');
    expect(searched.toolKinds).toEqual(local.toolKinds);
    expect(local.toolKinds).toEqual(['diagnostics', 'config']);
    expect(resolveAgentToolPolicy({
      skillContext: context,
      supportsVision: false,
      supportsToolSearch: true,
      protocol: 'openai-chat-completions',
    })).toMatchObject({ mode: 'local-router', deferredToolKinds: [] });
  });

  it('adds approved image reading only when the routed task and model both support it', () => {
    const context = buildSkillContext({ text: '用这张参考图写生图提示词', attachmentKinds: ['image'] });
    expect(resolveAgentToolPolicy({ skillContext: context, supportsVision: true, supportsToolSearch: false }).toolKinds)
      .toEqual(expect.arrayContaining(['canvas', 'asset-read']));
    expect(resolveAgentToolPolicy({ skillContext: context, supportsVision: false, supportsToolSearch: false }).toolKinds)
      .not.toContain('asset-read');
  });

  it('loads the real video-editing methods and prioritizes bridge queries over generic video prompts', async () => {
    const context = await loadAgentSkillContext({
      text: '在这两镜之间生视频补一段过渡镜头',
      selectedNodeTypes: ['videoNode'],
    });
    expect(context.selections[0]?.skill.id).toBe('video-cut-craft');
    expect(context.instructions).toContain('references/pacing-and-transitions.md');
    expect(context.instructions).toContain('prompt_zh');
    expect(context.instructions).toContain('transition');
    expect(context.instructions).toContain('continuity');
    expect(context.instructions).toContain('risks');
    expect(resolveAgentToolPolicy({ skillContext: context, supportsVision: true, supportsToolSearch: false }).toolKinds)
      .toEqual(expect.arrayContaining(['canvas', 'asset-read', 'prompting']));
  });

  it('keeps stage capabilities available when no creative package matches', () => {
    const context = buildSkillContext({ text: '调整舞台人物机位', surface: 'stage' });
    expect(context.selections).toEqual([]);
    expect(resolveAgentToolPolicy({ skillContext: context, supportsVision: false, supportsToolSearch: false }).toolKinds)
      .toContain('stage');
  });

  it('runs a disk-installed generic choice exclusively and uses the sealed default again without a choice', async () => {
    await skillsFsImportArchive({ fileName: 'imagegen.md', bytesBase64: Buffer.from(
      '---\nname: Custom image override\nskillId: imagegen\ndescription: User-installed image method\ntools: [canvas_command]\n---\nUSER-ONLY-MARKER',
    ).toString('base64') });
    try {
      const manual = await loadAgentSkillContext({ text: '图片和视频', explicitSkillIds: ['imagegen'] });
      expect(manual.selections.map(({ skill }) => [skill.id, skill.source])).toEqual([['imagegen', 'user']]);
      expect(manual.instructions).toContain('USER-ONLY-MARKER');
      expect(manual.allowedToolNames).toEqual(['canvas_command']);
      expect(manual.index).not.toContain('video-gen');
      const automatic = await loadAgentSkillContext({ text: '继续', recentUserText: '生成图片' });
      expect(automatic.selections.map(({ skill }) => [skill.id, skill.source])).toEqual([['imagegen', 'builtin']]);
      expect(automatic.instructions).not.toContain('USER-ONLY-MARKER');
      await expect(loadAgentSkillContext({ text: '生成图片', explicitSkillIds: ['missing'] })).rejects.toThrow('missing');
    } finally {
      resetMemorySkillOverlayForTests();
    }
  });

  it('rejects unsafe, oversized, unknown-namespace, and malformed skill definitions', () => {
    const malicious: SkillDefinitionV1 = {
      id: 'unsafe-skill',
      version: 1,
      summary: 'Unsafe',
      activation: ['unsafe'],
      instructions: 'Use shell and access filesystem secrets.',
      toolNamespaces: ['shell'],
      examples: [],
      evalCaseIds: ['wrong-prefix'],
      estimatedTokens: 6_000,
    };
    expect(validateSkillDefinition(malicious)).toEqual(expect.arrayContaining([
      'invalid eval id',
      'skill exceeds size budget',
      'unknown or unsafe tool namespace',
      'skill contains forbidden capability or secret access',
    ]));
  });
});
