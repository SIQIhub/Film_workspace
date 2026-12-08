import { resolveTextNodePresets } from './prompts/productionPrompts';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { isTauri } from '@tauri-apps/api/core';
import { z } from 'zod';
import { create } from 'zustand';
import { acquireOpenCodeTurn, opencodeEnsureStarted, opencodeGenerateText } from '@/commands/opencode';
import { skillsFsReadInstructions } from '@/commands/skillsFs';
import { getVendorCard, stripVendorFrontmatter } from '@/features/prompting/vendorCards/vendorCardStore';
import { listBibleEntries, upsertBibleEntry } from '@/features/bible/bibleStore';
import { buildOpenCodeProviderSyncCatalog } from './openCodeProviders';
import { buildChatModelCatalog, type ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import { readMotionGraphicHtml } from './motionGraphicVideo';

export type NodeTextPresetId = 'content-parse' | 'style-extract' | 'spoken-script' | 'drama-script';

export function normalizeNodeTextPreset(id: unknown): NodeTextPresetId | undefined {
  switch (id) {
    case 'content-analysis':
    case 'content-parse': return 'content-parse';
    case 'style':
    case 'style-extract': return 'style-extract';
    case 'spoken-script': return 'spoken-script';
    case 'script-generation':
    case 'drama-script': return 'drama-script';
    default: return undefined;
  }
}

export const noNodeSkillSelection: readonly string[] = [];
export const useNodeSkillSelections = create<Partial<Record<string, readonly string[]>>>(() => ({}));

export function takeNodeSkillIds(nodeId: string): readonly string[] {
  const { [nodeId]: selectedIds, ...pending } = useNodeSkillSelections.getState();
  if (selectedIds) useNodeSkillSelections.setState(pending, true);
  return selectedIds ?? noNodeSkillSelection;
}

async function loadSkillInstructionBundle(
  skillIds: readonly string[] | undefined,
  defaultId: string,
  references: readonly string[] = [],
): Promise<string> {
  if (!skillIds?.length) return skillsFsReadInstructions(defaultId, true, references);
  const instructions = await Promise.all([...new Set(skillIds)].map((id) => skillsFsReadInstructions(id)));
  return instructions.join('\n\n');
}

export function resolveVendorCalibrationMarkdown(modelHint?: string | null): string {
  const markdown = modelHint ? getVendorCard(modelHint)?.markdown : undefined;
  return markdown ? stripVendorFrontmatter(markdown) : '';
}

function selectUsableChatModel(preferredModelId?: string | null) {
  const catalog = buildChatModelCatalog(getChannelCatalogProviders());
  if (preferredModelId) {
    const exact = catalog.find((m) => (m.id === preferredModelId || m.modelId === preferredModelId) && m.usable);
    return exact ?? null;
  }
  return catalog.find((m) => m.usable) ?? null;
}

export function buildManagedNodeTextPrompt(system: string, task: string): string {
  return `【系统与专业技能执行规范】\n${system}\n\n【当前创作任务】\n${task}`;
}

export async function generateManagedNodeText(entry: ChatCatalogEntry, prompt: string, assertCurrent?: () => void, owner?: string): Promise<string> {
  const sync = buildOpenCodeProviderSyncCatalog(entry);
  const provider = sync.providers.find(p => p.id === sync.selectedProviderId)!;
  const parentTurnId = owner && (await import('../agent/application/canvasAgentController')).getOpenCodeToolTurn(owner, provider, entry.modelId);
  const release = parentTurnId ? undefined : await acquireOpenCodeTurn();
  try {
    assertCurrent?.();
    if (!parentTurnId) await opencodeEnsureStarted(sync);
    assertCurrent?.();
    const { text } = await opencodeGenerateText({ prompt, model: { providerId: sync.selectedProviderId, id: entry.modelId }, parentTurnId });
    if (!text.trim()) throw new Error('本次未生成新内容');
    return text;
  } finally {
    release?.();
  }
}

async function runStatelessSkillModelCall(input: {
  systemInstruction: string;
  userPrompt: string;
  modelId?: string | null;
}): Promise<string> {
  const entry = selectUsableChatModel(input.modelId);
  if (!entry) {
    throw new Error('请先在「设置 → 我的配置」中配置并启用至少一个可用的文本/对话大模型');
  }

  if (isTauri()) {
    return (await generateManagedNodeText(entry, buildManagedNodeTextPrompt(input.systemInstruction, input.userPrompt))).trim();
  }

  const res = await submitCustomChatCompletion(entry.id, {
    messages: [
      { role: 'system', content: input.systemInstruction },
      { role: 'user', content: input.userPrompt },
    ],
  });
  return res.text.trim();
}

function extractJsonCandidate(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('模型未返回有效的结构化 JSON 数据');
  }
}

async function runValidatedJsonSkill<T>(input: {
  systemInstruction: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  modelId?: string | null;
  onRepair?: () => Promise<void>;
}): Promise<T> {
  const systemInstruction = `${input.systemInstruction}\n仅返回符合以下契约的 JSON 对象：${JSON.stringify(z.toJSONSchema(input.schema))}`;
  const request = (userPrompt: string) => runStatelessSkillModelCall({ systemInstruction, userPrompt, modelId: input.modelId });
  const parse = (text: string) => input.schema.parse(extractJsonCandidate(text));
  const firstText = await request(input.userPrompt);
  if (!firstText.trim()) throw new Error('模型未生成新内容');
  try {
    return parse(firstText);
  } catch {
    await input.onRepair?.();
    return parse(await request(`${input.userPrompt}\n\n【一次格式修正要求】请严格输出符合契约的 JSON 对象，不附带解释：\n${firstText.slice(0, 2000)}`));
  }
}

export async function prepareNodeTextSkill(presetId?: NodeTextPresetId | null, skillIds?: readonly string[]) {
  const preset = presetId ? resolveTextNodePresets(useMaterialLibraryStore.getState().entries).find(entry => entry.id === presetId) : null;
  if (presetId && !preset) throw new Error('所选文本预设已停用或移除，请重新选择');
  const defaultSkill = presetId === 'style-extract' ? 'mokeaigc-v25' : presetId === 'spoken-script' ? 'audio-gen' : 'aigc-text-to-singlefilm-v3';
  const references = presetId === 'drama-script' ? ['references/script-review.md'] : [];
  return {
    systemInstruction: await loadSkillInstructionBundle(presetId === 'drama-script' ? undefined : skillIds, defaultSkill, references),
    taskHeader: preset?.prompt ?? (skillIds?.length ? '' : '请忠实响应用户的文本创作、改写或整理指令，保留锁定的核心设定与原文事实，直接输出干净中文正文。'),
  };
}

export async function runNodeTextSkill(input: {
  presetId?: NodeTextPresetId | null;
  userPrompt: string;
  referenceTexts?: string[];
  styleText?: string;
  modelId?: string | null;
  passthroughVerbatim?: boolean;
  skillIds?: readonly string[];
}): Promise<string> {
  if (input.passthroughVerbatim && input.userPrompt.trim()) {
    return input.userPrompt;
  }
  const { systemInstruction, taskHeader } = await prepareNodeTextSkill(input.presetId, input.skillIds);
  const refsBlock = (input.referenceTexts ?? []).filter((t) => t.trim()).join('\n\n---\n\n');
  const userMessage = [
    taskHeader,
    input.styleText?.trim() ? `【画风节点设定】\n${input.styleText.trim()}` : '',
    refsBlock ? `【上游参考内容】\n${refsBlock}` : '',
    `【用户要求】\n${input.userPrompt.trim()}`,
  ].filter(Boolean).join('\n\n');

  return runStatelessSkillModelCall({
    systemInstruction,
    userPrompt: userMessage,
    modelId: input.modelId,
  });
}

export const storyboardScriptOutputSchema = z.object({
  title: z.string().trim().min(1).default('分镜脚本'),
  visualStyle: z.string().default(''),
  musicStyle: z.string().default(''),
  aspectRatio: z.string().default('16:9'),
  rows: z.array(
    z.object({
      shotNumber: z.coerce.number().int().min(1),
      durationSeconds: z.coerce.number().min(1).max(30).default(6),
      plotDescription: z.string().trim().min(1),
      lightingAndAtmosphere: z.string().default(''),
      motion: z.string().default(''),
      dialogue: z.string().default(''),
      audioEffects: z.string().default(''),
    }),
  ).min(1),
});

export type StoryboardScriptOutput = z.infer<typeof storyboardScriptOutputSchema>;

export async function runNodeStoryboardScriptSkill(input: {
  sourceText: string;
  userPrompt?: string;
  visualStyle?: string;
  aspectRatio?: string;
  targetDurationSec?: number;
  modelId?: string | null;
  onRepair?: () => Promise<void>;
}): Promise<StoryboardScriptOutput> {
  const skillGuide = await skillsFsReadInstructions('aigc-text-to-singlefilm-v3', true, ['references/storyboard-review.md']);
  const systemInstruction = [
    skillGuide,
    '',
    '【结构化输出协议】严禁夹带 {{role:xxx}} 或 @[node:xxx] 等内部标签：',
  ].join('\n');

  const userMessage = [
    input.visualStyle?.trim() ? `已锁定画面风格：${input.visualStyle.trim()}` : '',
    input.aspectRatio?.trim() ? `已锁定画幅比例：${input.aspectRatio.trim()}` : '默认画幅比例：16:9',
    input.targetDurationSec ? `目标成片总时长：约 ${input.targetDurationSec} 秒（误差控制在 ±20 秒以内）` : '',
    input.sourceText.trim() ? `【上游剧本/角色/参考内容】\n${input.sourceText.trim()}` : '',
    input.userPrompt?.trim() ? `【本次创作/修订指令】\n${input.userPrompt.trim()}` : '请将上述内容拆解为连贯完整的 7 列分镜脚本。',
  ].filter(Boolean).join('\n\n');

  return runValidatedJsonSkill({
    systemInstruction,
    userPrompt: userMessage,
    schema: storyboardScriptOutputSchema,
    modelId: input.modelId,
    onRepair: input.onRepair,
  });
}

export const extractedAssetsOutputSchema = z.object({
  characters: z.array(
    z.object({
      name: z.string().trim().min(1).max(32),
      stateLabel: z.string().default('默认造型'),
      voiceOnly: z.boolean().default(false),
      description: z.string().trim().min(1).max(160),
      imagePrompt: z.string().default(''),
      voiceTimbrePrompt: z.string().default(''),
      sampleDialogue: z.string().default(''),
    }),
  ).default([]),
  scenes: z.array(
    z.object({
      name: z.string().trim().min(1).max(32),
      prompt: z.string().trim().min(1),
    }),
  ).default([]),
  props: z.array(
    z.object({
      name: z.string().trim().min(1).max(32),
      prompt: z.string().trim().min(1),
    }),
  ).default([]),
});

export type ExtractedAssetsOutput = z.infer<typeof extractedAssetsOutputSchema>;

export async function runNodeAssetExtractSkill(input: {
  projectId?: string | null;
  scriptText: string;
  visualStyle?: string;
  imageModelId?: string | null;
  modelId?: string | null;
  syncToBible?: boolean;
}): Promise<ExtractedAssetsOutput> {
  const skillGuide = await skillsFsReadInstructions('aigc-film-assets', true, [
    'references/role.md',
    'references/scene.md',
    'references/prop.md',
  ]);
  const vendorCard = resolveVendorCalibrationMarkdown(input.imageModelId);

  let existingBibleHint = '';
  if (input.projectId) {
    try {
      const existing = await listBibleEntries(undefined, input.projectId);
      if (existing.length > 0) {
        existingBibleHint = `【当前项目设定圣经已有条目（同名主体请保持外貌与空间设定一致）】\n${existing
          .slice(0, 24)
          .map((e) => `- [${e.kind}] ${e.title}: ${e.body.slice(0, 100)}`)
          .join('\n')}`;
      }
    } catch {
      // non-fatal
    }
  }

  const systemInstruction = [
    skillGuide,
    vendorCard ? `\n【当前资产生图模型校准规范】\n${vendorCard}` : '',
    '',
    '使用原文真实的人物姓名和空间名称。',
  ].filter(Boolean).join('\n');

  const userMessage = [
    input.visualStyle?.trim() ? `【统一画面风格锚点】\n${input.visualStyle.trim()}` : '',
    existingBibleHint,
    `【分镜脚本与剧情全文】\n${input.scriptText.trim()}`,
  ].filter(Boolean).join('\n\n');

  const extracted = await runValidatedJsonSkill({
    systemInstruction,
    userPrompt: userMessage,
    schema: extractedAssetsOutputSchema,
    modelId: input.modelId,
  });

  if (input.projectId && input.syncToBible !== false) {
    try {
      for (const ch of extracted.characters) {
        if (ch.voiceOnly) continue;
        await upsertBibleEntry({
          projectId: input.projectId,
          kind: 'character',
          title: ch.name,
          body: `${ch.description}\n\n四视图提示词：${ch.imagePrompt}\n音色设定：${ch.voiceTimbrePrompt}`,
          tags: ['资产整理', ch.stateLabel].filter(Boolean),
        });
      }
      for (const sc of extracted.scenes) {
        await upsertBibleEntry({
          projectId: input.projectId,
          kind: 'scene',
          title: sc.name,
          body: sc.prompt,
          tags: ['资产整理', '无人空镜'],
        });
      }
      for (const pr of extracted.props) {
        await upsertBibleEntry({
          projectId: input.projectId,
          kind: 'prop',
          title: pr.name,
          body: pr.prompt,
          tags: ['资产整理', '关键道具'],
        });
      }
    } catch {
      // Bible persistence is best-effort in headless environments
    }
  }

  return extracted;
}

export const shotVideoPromptsOutputSchema = z.object({
  shots: z.array(
    z.object({
      shotNumber: z.coerce.number().int().min(1),
      durationSeconds: z.coerce.number().min(1).max(30).default(5),
      usedAssets: z.array(z.string().trim()).default([]),
      videoPrompt: z.string().trim().min(1),
    }),
  ).min(1),
});

export type ShotVideoPromptsOutput = z.infer<typeof shotVideoPromptsOutputSchema>;

export async function runNodeShotVideoPromptsSkill(input: {
  shotsInput: Array<{
    shotNumber: number;
    durationSeconds: number;
    plotDescription: string;
    lightingAndAtmosphere: string;
    motion: string;
    dialogue: string;
    audioEffects: string;
  }>;
  availableAssetNames: string[];
  visualStyle?: string;
  targetVideoModelId?: string | null;
  modelId?: string | null;
}): Promise<ShotVideoPromptsOutput> {
  const shotNumbers = new Set(input.shotsInput.map(shot => shot.shotNumber));
  if (shotNumbers.size !== input.shotsInput.length) throw new Error('分镜脚本中存在重复镜号，请先校正');
  const [skillGuide, singleFilmGuide] = await Promise.all([
    skillsFsReadInstructions('video-gen', true, []),
    skillsFsReadInstructions('aigc-text-to-singlefilm-v3', true, []),
  ]);
  const vendorCard = resolveVendorCalibrationMarkdown(input.targetVideoModelId);

  const systemInstruction = [
    skillGuide,
    singleFilmGuide,
    vendorCard ? `\n【目标视频模型校准卡】\n${vendorCard}` : '',
    '',
    '【结构化输出协议】',
    '1. 仅绑定该镜实际出场的资产名称（usedAssets 中的名称必须严格取自【可用资产列表】），并在 videoPrompt 中用 {{asset:资产精确名称}} 指代对应参考素材。',
    '2. 每条 videoPrompt 开头内联统一的画面风格前缀，按秒分段描述景别、连续动作、运镜与光影，准确保留原台词并标明说话人与音画同步音效，末尾写“无字幕，无水印”。',
    '3. 只输出合法 JSON 对象（镜头条数与输入严格一致）：',
  ].filter(Boolean).join('\n');

  const userMessage = [
    input.visualStyle?.trim() ? `【画面风格设定】\n${input.visualStyle.trim()}` : '',
    `【可用资产列表】\n${JSON.stringify(input.availableAssetNames)}`,
    `【待生成分镜列表】\n${JSON.stringify(input.shotsInput, null, 2)}`,
  ].filter(Boolean).join('\n\n');

  return runValidatedJsonSkill({
    systemInstruction,
    userPrompt: userMessage,
    schema: shotVideoPromptsOutputSchema
      .refine(({ shots }) => {
        const remaining = new Set(shotNumbers);
        return shots.every(shot => remaining.delete(shot.shotNumber)) && remaining.size === 0;
      }, '返回的镜号必须与输入逐一对应')
      .refine(({ shots }) => shots.every(shot => shot.usedAssets.every(name => input.availableAssetNames.includes(name))),
        '分镜只能绑定可用资产列表中的名称'),
    modelId: input.modelId,
  });
}

export async function runNodeMotionGraphicSkill(input: {
  prompt: string;
  referenceTexts?: string[];
  styleLabel: string;
  styleGuidance: string;
  aspectRatio: string;
  durationSec: number;
  existingHtml?: string;
  modelId?: string | null;
  skillIds?: readonly string[];
}): Promise<string> {
  const mgSkill = await loadSkillInstructionBundle(input.skillIds, 'mg-sdk', ['references/styles.md']);
  const systemInstruction = [
    mgSkill,
    '',
    '【HTML5 确定性动效交付契约】',
    '1. 输出一个完整、100% 离线自包含的单文件 HTML5 页面（严禁引用任何外部 CDN 脚本或外网字体图片）。',
    '2. 使用内联 CSS + SVG 或 Canvas 2D 实现 60fps 动效，严格适配 100vw x 100vh，overflow: hidden。',
    '3. 动画必须按归一化进度 progress (0..1) 确定性求值，监听 window.addEventListener("message", e => ...) 支持 {type:"mg:play"}, {type:"mg:pause"}, {type:"mg:seek", progress} 实时控制播放、暂停与任意帧跳转（供预览与逐帧录制导出视频使用）。',
    '4. 只输出 ```html ... ``` 完整 HTML 代码块，不输出额外文字。',
  ].join('\n');

  const refs = (input.referenceTexts ?? []).filter((t) => t.trim()).join('\n\n');
  const userMessage = [
    `目标 MG 风格：${input.styleLabel}（技法规范：${input.styleGuidance}）`,
    `画幅比例：${input.aspectRatio}，目标时长：${input.durationSec}s`,
    input.existingHtml ? `【当前节点既有 HTML 源码基线（请在此基础上执行局部修订）】\n\`\`\`html\n${input.existingHtml.slice(0, 12000)}\n\`\`\`` : '',
    refs ? `【上游参考数据与文案】\n${refs}` : '',
    `【创作要求】\n${input.prompt.trim()}`,
  ].filter(Boolean).join('\n\n');

  const raw = await runStatelessSkillModelCall({
    systemInstruction,
    userPrompt: userMessage,
    modelId: input.modelId,
  });

  const fenced = readMotionGraphicHtml(raw);
  if (!fenced) {
    throw new Error('所选模型未返回可执行的 HTML5 动效页面代码，请重试或切换代码能力更强的模型');
  }
  return fenced;
}
