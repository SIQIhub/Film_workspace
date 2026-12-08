// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as channelService from '@/features/channels/application/channelService';
import { openAIStandardProfile } from '@/features/channels/presets/openai';

import * as bible from '@/features/bible/bibleStore';

const { buildChatModelCatalog, submitCustomChatCompletion } = vi.hoisted(() => ({
  buildChatModelCatalog: vi.fn(), submitCustomChatCompletion: vi.fn(),
}));
vi.mock('@/features/canvas/application/chatModelCatalog', () => ({ buildChatModelCatalog }));
vi.mock('@/features/channels/application/channelCatalog', () => ({ getChannelCatalogProviders: () => [] }));
vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion }));

import { skillsFsDelete, skillsFsSaveFiles } from '@/commands/skillsFs';
import {
  resolveVendorCalibrationMarkdown,
  runNodeAssetExtractSkill,
  runNodeStoryboardScriptSkill,
  runNodeShotVideoPromptsSkill,
  runNodeTextSkill,
} from './nodeSkillRunner';

const USABLE_CHAT_MODEL = {
  id: 'custom:openai:gpt-4.1',
  providerId: 'openai',
  modelId: 'gpt-4.1',
  label: 'GPT-4.1',
  usable: true,
};

const storyboardRow = {
  shotNumber: 1,
  durationSeconds: 6,
  plotDescription: '0s-3s：沈砚推开铁门走入走廊。\n3s-6s：停步抬头望向闪烁监控灯。',
  lightingAndAtmosphere: '中景，冷蓝顶光与地面水渍反光',
  motion: '0s-6s 摄影机缓慢向前跟移推进',
  dialogue: '沈砚：信号就是从这层发出的。',
  audioEffects: '铁门沉重吱呀声，低频电流嗡鸣',
};

function reply(value: unknown) {
  submitCustomChatCompletion.mockResolvedValueOnce({ text: typeof value === 'string' ? value : JSON.stringify(value) });
}

function messages(call = 0) {
  return submitCustomChatCompletion.mock.calls[call][1].messages;
}

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.clearAllMocks();
  buildChatModelCatalog.mockReturnValue([USABLE_CHAT_MODEL]);
});

describe('resolveVendorCalibrationMarkdown', () => {
  it('resolves real bundled vendor markdown stripped of frontmatter for major image/video/audio models', () => {
    for (const model of [
      'doubao-seedance-2.0', 'seedream-4.0', 'kling-v2-omni', 'wan-2.6', 'veo-3', 'gemini-banana',
      'gpt-image-1', 'midjourney-v7', 'seedaudio-tts', 'MiniMax-H3-Image', 'MiniMax-H3',
    ]) {
      const markdown = resolveVendorCalibrationMarkdown(model);
      expect(markdown.length, model).toBeGreaterThan(20);
      expect(markdown.startsWith('---'), model).toBe(false);
    }
    for (const model of ['', null, 'unknown-custom-llm', 'minimax-speech-02']) {
      expect(resolveVendorCalibrationMarkdown(model)).toBe('');
    }
  });
});

describe('runNodeTextSkill', () => {
  it('stops each production stage before routing a model when its bundled instructions are unavailable', async () => {
    vi.stubGlobal('isTauri', true);
    const ipc = vi.fn((command: string) => { throw new Error(command); });
    mockIPC(ipc);
    try {
      const stages = [
        () => runNodeTextSkill({ presetId: 'drama-script', userPrompt: '月台' }),
        () => runNodeStoryboardScriptSkill({ sourceText: '月台' }),
        () => runNodeAssetExtractSkill({ scriptText: '月台' }),
        () => runNodeShotVideoPromptsSkill({ shotsInput: [storyboardRow], availableAssetNames: [] }),
      ];
      for (const stage of stages) await expect(stage()).rejects.toThrow('skills_fs_read_file');
      expect(new Set(ipc.mock.calls.map(([command]) => command))).toEqual(new Set(['skills_fs_read_file']));
      expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      clearMocks();
    }
  });

  it('reads only the manual selection and rejects missing instructions without starting the model', async () => {
    const defaultId = 'aigc-text-to-singlefilm-v3';
    const manualId = 'node-manual-skill';
    await skillsFsSaveFiles(manualId, [
      { op: 'write', path: 'SKILL.md', content: '采用手选技能的剧本规则。[参考](references/format.md)' },
      { op: 'write', path: 'references/format.md', content: '用户安装的参考规则。' },
    ]);
    await skillsFsSaveFiles(defaultId, [{ op: 'write', path: 'SKILL.md', content: '用户修改过的同名规则。' }]);
    submitCustomChatCompletion.mockResolvedValue({ text: '完成' });
    const input = { userPrompt: '请写剧本' };
    try {
      await runNodeTextSkill({ ...input, skillIds: [manualId] });
      const manual = messages()[0].content;
      expect(manual).toContain('用户安装的参考规则。');
      expect(manual).not.toContain('references/script-review.md');
      await expect(runNodeTextSkill({ ...input, skillIds: ['node-missing-skill'] })).rejects.toThrow('node-missing-skill');
      expect(submitCustomChatCompletion).toHaveBeenCalledTimes(1);
      await runNodeTextSkill({ ...input, presetId: 'drama-script', skillIds: [manualId] });
      const instructions = messages(1)[0].content;
      expect(instructions).toContain('参考规范 (references/script-review.md)');
      expect(instructions).not.toContain('用户修改过的同名规则。');
      expect(instructions).not.toContain('用户安装的参考规则。');
    } finally {
      await Promise.all([skillsFsDelete(manualId), skillsFsDelete(defaultId)]);
    }
  });

  it('uses the desktop skill and model bridge, preserving provider failures without direct resubmission', async () => {
    vi.stubGlobal('isTauri', true);
    let generatedRequests = 0;
    const providerFailure = 'OpenCode 502 ECONNREFUSED';
    mockIPC((cmd, args) => {
      if (cmd === 'skills_fs_read_file' && args && 'builtinOnly' in args && args.builtinOnly) return { content: args.relativePath };
      if (cmd === 'opencode_ensure_started') return {};
      if (cmd === 'opencode_generate_text') {
        generatedRequests++;
        expect(args).toMatchObject({ model: { providerId: 'openai', id: 'gpt-4.1' }, prompt: expect.stringContaining('references/script-review.md') });
        throw new Error(providerFailure);
      }
      throw new Error(cmd);
    });
    const input = { presetId: 'drama-script', userPrompt: '夜航' } as const;
    try {
      await expect(runNodeTextSkill(input)).rejects.toThrow(providerFailure);
      const profile = openAIStandardProfile;
      const model = { ...profile.models[0], modes: [] };
      vi.spyOn(channelService, 'resolveNativeChannelModel').mockReturnValue({ profile, model });
      await expect(runNodeTextSkill(input)).rejects.toThrow('OpenCode 请求地址不可用');
      expect(generatedRequests).toBe(1);
      expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      clearMocks();
    }
  });

  it('enforces STEP1 passthroughVerbatim red-line without calling any LLM', async () => {
    buildChatModelCatalog.mockReturnValue([]);
    const rawScript = '第1集《雨夜追凶》\n\n【场次1】夜·内·档案室\n林默：这份卷宗绝不能外泄！';

    const output = await runNodeTextSkill({
      presetId: 'drama-script',
      userPrompt: rawScript,
      passthroughVerbatim: true,
    });

    expect(output).toBe(rawScript);
    expect(submitCustomChatCompletion).not.toHaveBeenCalled();
  });

  it('loads real disk skill instructions and reference markdown for drama-script and style-extract presets', async () => {
    reply('  第1集《暗流》\n【角色列表与服化道设定】\n- 沈砚：黑色风衣  ');

    const dramaResult = await runNodeTextSkill({
      presetId: 'drama-script',
      userPrompt: '写一段赛博侦探开场戏',
      styleText: '冷峻蓝青霓虹写实电影质感',
      referenceTexts: ['世界观背景：2088年新海市'],
    });

    expect(dramaResult).toBe('第1集《暗流》\n【角色列表与服化道设定】\n- 沈砚：黑色风衣');
    expect(submitCustomChatCompletion).toHaveBeenCalledTimes(1);

    const [calledModelId, payload] = submitCustomChatCompletion.mock.calls[0];
    expect(calledModelId).toBe(USABLE_CHAT_MODEL.id);
    expect(payload.messages[0].role).toBe('system');
    expect(payload.messages[0].content).toContain('参考规范 (references/script-review.md)');
    expect(payload.messages[1].content).toContain('【画风节点设定】\n冷峻蓝青霓虹写实电影质感');
    expect(payload.messages[1].content).toContain('【上游参考内容】\n世界观背景：2088年新海市');

    reply('高反差胶片写实风格，35mm定焦镜头，冷暖双色温动机布光。');
    const styleResult = await runNodeTextSkill({
      presetId: 'style-extract',
      userPrompt: '提取废土电影视觉风格',
    });
    expect(styleResult).toContain('高反差胶片写实风格');
  });

  it('throws a clear error when no usable chat model is configured', async () => {
    buildChatModelCatalog.mockReturnValue([]);

    await expect(
      runNodeTextSkill({
        presetId: 'spoken-script',
        userPrompt: '生成30秒知识口播',
      }),
    ).rejects.toThrow(/设置 → 我的配置/);
  });
});

describe('runNodeStoryboardScriptSkill', () => {
  it('parses valid 7-column storyboard JSON and repairs malformed first pass', async () => {
    reply({ title: '缺行分镜', rows: [] });
    reply({ title: '第一集分镜表', visualStyle: '电影级冷调写实', musicStyle: '低沉弦乐悬疑铺底', aspectRatio: '16:9', rows: [storyboardRow] });

    const result = await runNodeStoryboardScriptSkill({
      sourceText: '沈砚推开铁门进入地下走廊，发现闪烁监控。',
      visualStyle: '电影级冷调写实',
      aspectRatio: '16:9',
      targetDurationSec: 60,
    });

    expect(submitCustomChatCompletion).toHaveBeenCalledTimes(2);
    for (const [, payload] of submitCustomChatCompletion.mock.calls) expect(payload).not.toHaveProperty('temperature');
    expect(result.title).toBe('第一集分镜表');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.shotNumber).toBe(1);
    expect(result.rows[0]?.dialogue).toContain('沈砚');
    expect(messages()[0].content).toContain('参考规范 (references/storyboard-review.md)');
  });
});

it.each([
  { numbers: [2] }, { numbers: [2, 2] }, { numbers: [2, 9] }, { numbers: [2, 4], asset: '库外角色' },
])('repairs invalid shot assignments $numbers / $asset and accepts reordered output', async ({ numbers, asset }) => {
  const response = (ids: number[], name?: string) => ({
    shots: ids.map(shotNumber => ({ shotNumber, videoPrompt: `镜头${shotNumber}`, usedAssets: name ? [name] : [] })),
  });
  reply(response(numbers, asset));
  reply(response([4, 2]));
  const result = await runNodeShotVideoPromptsSkill({
    shotsInput: [2, 4].map(shotNumber => ({ ...storyboardRow, shotNumber })),
    availableAssetNames: [],
  });
  expect(result.shots.map(shot => shot.shotNumber)).toEqual([4, 2]);
  expect(submitCustomChatCompletion).toHaveBeenCalledTimes(2);
  const rules = messages()[0].content;
  for (const title of ['多模态视频生成与续接', 'AIGC 单集短剧与漫剧制作']) expect(rules).toContain(title);
});

describe('runNodeAssetExtractSkill', () => {
  it('extracts characters/scenes/props, injects vendor calibration, and syncs visual entries to bibleStore', async () => {
    const projectId = 'proj-asset-test-1';
    await bible.upsertBibleEntry({
      projectId,
      kind: 'character',
      title: '老局长',
      body: '两鬓斑白的老刑警，深蓝制服',
      tags: ['设定'],
    });
    const writeEntry = vi.spyOn(bible, 'upsertBibleEntry');

    reply({
      characters: [
        {
          name: '沈砚',
          stateLabel: '雨夜风衣',
          voiceOnly: false,
          description: '28岁刑侦队长，短黑发，左眉细疤，身着深灰防水风衣',
          imagePrompt: '16:9纯白背景横向四视图角色设定板，头面部特写、正面全身、左侧面全身、背面全身',
          voiceTimbrePrompt: '沉稳冷峻青年男中音',
          sampleDialogue: '现场所有痕迹都不要碰，等鉴证科过来。',
        },
        {
          name: '对讲机接线员',
          stateLabel: '画外音',
          voiceOnly: true,
          description: '总部调度女声，仅对讲机声音出场',
          imagePrompt: '',
          voiceTimbrePrompt: '干脆利落青年女声',
          sampleDialogue: '三号街区巡逻组已就位，请指示。',
        },
      ],
      scenes: [
        {
          name: '旧港地下档案室',
          prompt: '潮湿混凝土地下档案室，成排铁质卷宗柜与冷白灯管，no people, no human figures, no silhouettes, no crowd, no background extras.',
        },
      ],
      props: [
        {
          name: '加密黄铜怀表',
          prompt: '表盘刻有星轨刻度的做旧黄铜怀表，居中纯白背景特写',
        },
      ],
    });

    const extracted = await runNodeAssetExtractSkill({
      projectId,
      scriptText: '沈砚手持加密黄铜怀表走进旧港地下档案室，对讲机传来接线员回报。',
      visualStyle: '冷调悬疑电影写实',
      imageModelId: 'doubao-seedream-4.0',
      syncToBible: true,
    });

    expect(extracted.characters).toHaveLength(2);
    expect(extracted.scenes).toHaveLength(1);
    expect(extracted.props).toHaveLength(1);

    const [system, user] = messages();
    for (const ref of ['role', 'scene', 'prop']) {
      expect(system.content).toContain(`参考规范 (references/${ref}.md)`);
    }
    expect(system.content).toContain('【当前资产生图模型校准规范】');
    expect(user.content).toContain('老局长');

    expect(writeEntry).toHaveBeenCalledTimes(3);
    const titlesAndKinds = (await bible.listBibleEntries(undefined, projectId)).map(e => `${e.kind}:${e.title}`);
    expect(titlesAndKinds).toContain('character:沈砚');
    expect(titlesAndKinds).not.toContain('character:对讲机接线员');
    expect(titlesAndKinds).toContain('scene:旧港地下档案室');
    expect(titlesAndKinds).toContain('prop:加密黄铜怀表');
  });

  it('skips bibleStore sync when syncToBible is false', async () => {
    const writeEntry = vi.spyOn(bible, 'upsertBibleEntry');
    reply({
      characters: [],
      scenes: [{ name: '废弃灯塔', prompt: '海边废弃石砌灯塔空镜 no people, no human figures, no silhouettes, no crowd, no background extras.' }],
      props: [],
    });

    await runNodeAssetExtractSkill({
      projectId: 'proj-no-sync',
      scriptText: '海边废弃灯塔矗立在暴雨中。',
      syncToBible: false,
    });

    expect(writeEntry).not.toHaveBeenCalled();
  });
});
