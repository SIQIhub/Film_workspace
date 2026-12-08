import { isScalar, isSeq, parseDocument } from 'yaml';
import { requestsAssetVisualReview } from './agentAssetVisualReview';
import { isRegisteredAgentToolName } from '@/features/agents/domain/agentToolNames';
import { listBundledDiskSkillsSync, skillsFsList, skillsFsReadInstructions, type DiskSkillSummary } from '@/commands/skillsFs';
import { listSkillCatalog, type SkillSurface } from '@/features/skills/application/skillCatalog';
import type { AgentScope } from '../domain/agentModel';

export interface SkillExample {
  input: string;
  outcome: string;
}

export interface SkillDefinitionV1 {
  id: string;
  version: 1;
  summary: string;
  activation: string[];
  instructions: string;
  toolNamespaces: string[];
  examples: SkillExample[];
  evalCaseIds: string[];
  estimatedTokens: number;
  source?: 'builtin' | 'user';
  name?: string;
  surface?: SkillSurface;
  /** User-supplied restriction only; it cannot grant namespaces or scope access. */
  tools?: string[];
}

export type AgentToolKind =
  | 'canvas'
  | 'asset-read'
  | 'diagnostics'
  | 'config'
  | 'prompting'
  | 'clip'
  | 'qa'
  | 'kb-read'
  | 'bible'
  | 'stage'
  | 'media';

export interface AgentToolPolicy {
  mode: 'minimal' | 'local-router' | 'tool-search';
  toolKinds: AgentToolKind[];
  deferredToolKinds: AgentToolKind[];
  reason: string;
  allowedToolNames?: string[];
}

export const SAFE_NAMESPACES: Readonly<Record<string, true>> = {
  'asset.read': true,
  'canvas.read': true,
  'canvas.write': true,
  'canvas.navigate': true,
  generation: true,
  diagnostics: true,
  config: true,
  prompting: true,
  director: true,
  qa: true,
  clip: true,
  bible: true,
  'knowledge.read': true,
  'knowledge.write': true,
};

const SHARED_SKILL_RULES = [
  '所有读取、修改、配置写入和外部提交继续受代码层审批、schema、revision 和幂等回执约束。',
  '只引用工具返回的真实 nodeId、assetId、jobId；缺少证据时明确说明未知，不伪造完成状态。',
  '不得请求或回显 API key、Authorization、Cookie、完整媒体数据或本地绝对路径。',
].join('\n');

/** Routing signals are independent of presentation labels and package prose. */
const BUILTIN_ROUTES: Readonly<Record<string, readonly [RegExp, string[]]>> = {
  'aigc-film-assets': [/资产(?:提取|整理|生成|绑定)|整理(?:一下)?资产|批量提取角色|角色(?:卡|四视图)|无人空镜|道具(?:卡|库)|场景(?:卡|库)|asset extraction/i, ['bible', 'knowledge.read']],
  'aigc-text-to-singlefilm-v3': [/剧本|分镜|镜头组|拆成.{0,8}镜头|短剧|漫剧|成片|storyboard|screenplay/i, ['bible', 'qa', 'clip', 'config', 'director', 'diagnostics']],
  'audio-gen': [/配音|音色|配乐|音效|背景音乐|语音生成|朗读|台词录制|text.to.speech|\btts\b/i, ['clip', 'diagnostics']],
  'editing-review': [/质检|审片|验收|连续性|跨镜对照|qa inspect/i, ['qa', 'diagnostics', 'clip', 'config', 'director']],
  'grid-image-generation': [/宫格|5x5|多机位接触印相|contact sheet/i, ['bible', 'diagnostics']],
  imagegen: [/图片|生图|文生图|图生图|生成图|参考图|概念图|海报|插画|图像|重绘|image/i, []],
  'mg-sdk': [/mg\s*(?:动画|动效)|动画动效|数据图表|html5|canvas2d|hud|motion graphic/i, ['diagnostics', 'clip']],
  'mokeaigc-v25': [/世界观|设定圣经|关系图|风格导演|世界设定|色卡|物种|mokeaigc|从灵感/i, ['bible', 'knowledge.read', 'director']],
  'skill-creator': [/技能(?:包|创作|转换|沉淀|审查)|创建技能|写一份技能|skill creator/i, ['knowledge.read']],
  'spoken-video-cut-packaging': [/口播|花字|去水词|去静音|重说|talking head/i, ['clip', 'qa', 'diagnostics']],
  'video-cut-craft': [/剪辑|桥接|过渡|转场|时间线|声画错位|混剪|粗剪|卡点|衔接|字幕修正|clip|timeline|bridge/i, ['clip', 'diagnostics', 'qa']],
  'video-gen': [/视频|分镜提示词|首尾帧|运镜|长镜头|(?:generate|extend).*video/i, []],
};

export interface SkillPickerItem {
  id: string;
  name: string;
  description: string;
  surface: SkillSurface;
  source: 'builtin' | 'user';
  tools?: string[];
}

export function listSkillsForSurface(surface: AgentScope): SkillPickerItem[] {
  return listSkillCatalog().filter((entry) => entry.surfaces.includes('all') || entry.surfaces.includes(surface))
    .map((entry) => ({ id: entry.id, name: entry.name, description: entry.summary, surface, source: entry.source }));
}

const BASE_TOOL_NAMESPACES = ['canvas.read', 'canvas.write', 'canvas.navigate', 'generation', 'prompting'];

function diskSkillDefinition(skill: DiskSkillSummary): SkillDefinitionV1 {
  const markdown = skill.entryContent.replace(/\r\n?/g, '\n').trim();
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(markdown);
  const builtin = skill.isBuiltin && !skill.isOverridden;
  const instructions = skill.skillId === 'mg-sdk'
    ? `将本轮动效目标、约束、素材、交付物和来源委派给 code-agent，由其读取${builtin ? '官方' : '手选用户'}版本的 mg-sdk 并返回结构化回执。`
    : header ? markdown.slice(header[0].length).trim() : markdown;
  const rawTools = !builtin && header && /^tools:/m.test(header[1])
    ? parseDocument(header[1]).get('tools', true) ?? null
    : undefined;
  const tools = rawTools === undefined ? undefined : isSeq(rawTools) ? [...new Set(rawTools.items.flatMap((item) => (
    isScalar(item) && typeof item.value === 'string' && isRegisteredAgentToolName(item.value) ? [item.value] : []
  )))] : [];
  return {
    id: skill.skillId,
    version: 1,
    summary: skill.description || skill.name,
    name: skill.name,
    surface: 'all',
    source: builtin ? 'builtin' : 'user',
    activation: [skill.skillId, skill.name].filter(Boolean),
    instructions,
    toolNamespaces: builtin ? [...BASE_TOOL_NAMESPACES, ...(BUILTIN_ROUTES[skill.skillId]?.[1] ?? [])] : [...BASE_TOOL_NAMESPACES, 'diagnostics', 'config', 'qa', 'clip', 'bible'],
    tools,
    examples: [],
    evalCaseIds: [],
    estimatedTokens: Math.ceil(instructions.length / 3.7),
  };
}

export const BUILTIN_AGENT_SKILLS: readonly SkillDefinitionV1[] = listBundledDiskSkillsSync(true).map(diskSkillDefinition);

export interface SkillRoutingContext {
  text: string;
  /**
   * Bounded recent user turns used only when `text` is clearly a continuation
   * (for example "继续" or "16:9，2K"). Assistant prose is deliberately not
   * included so tool examples in model replies cannot grant capabilities.
   */
  recentUserText?: string;
  attachmentKinds?: string[];
  selectedNodeTypes?: string[];
  errorCode?: string;
  surface?: AgentScope;
  explicitSkillIds?: string[];
}

export interface SkillSelection {
  skill: SkillDefinitionV1;
  score: number;
  reason: string;
}

export function validateSkillDefinition(value: SkillDefinitionV1): string[] {
  const issues: string[] = [];
  if (value.version !== 1 || !/^[a-z0-9._-]+$/.test(value.id)) issues.push('invalid id/version');
  if (!value.summary.trim() || !value.instructions.trim()) issues.push('summary/instructions required');
  if (!value.activation.length || value.activation.some((term) => !term.trim())) issues.push('activation terms required');
  if (value.examples.some((example) => !example.input.trim() || !example.outcome.trim())) issues.push('invalid example');
  if (value.evalCaseIds.some((id) => !id.startsWith(`${value.id}:`))) issues.push('invalid eval id');
  if (value.instructions.length > 18_000 || value.estimatedTokens > 5_000) issues.push('skill exceeds size budget');
  if (value.toolNamespaces.some((namespace) => !Object.hasOwn(SAFE_NAMESPACES, namespace))) issues.push('unknown or unsafe tool namespace');
  if (/\b(?:use|execute|access|invoke|grant)\s+(?:a\s+)?(?:shell|filesystem|child_process)\b|eval\s*\(/i.test(value.instructions)) issues.push('skill contains forbidden capability or secret access');
  return issues;
}

export function validateSkillCatalog(values: readonly SkillDefinitionV1[]): string[] {
  const issues = values.flatMap((value) => validateSkillDefinition(value).map((issue) => `${value.id}: ${issue}`));
  const ids = new Set<string>();
  const evalIds = new Set<string>();
  for (const value of values) {
    if (ids.has(value.id)) issues.push(`${value.id}: duplicate skill id`);
    ids.add(value.id);
    for (const evalId of value.evalCaseIds) {
      if (evalIds.has(evalId)) issues.push(`${value.id}: duplicate eval id ${evalId}`);
      evalIds.add(evalId);
    }
  }
  return issues;
}

function explicitSelections(ids: readonly string[], inventory: readonly SkillDefinitionV1[]): SkillSelection[] {
  const available = new Map(inventory.map((skill) => [skill.id, skill]));
  const selected = new Map<string, SkillSelection>();
  for (const id of ids) {
    const skill = available.get(id);
    if (!skill) throw new Error(`所选技能 ${id} 未安装或已被移除，请重新选择。`);
    selected.set(skill.id, { skill, score: 0, reason: '用户手动选择。' });
  }
  return [...selected.values()];
}

export function routeAgentSkills(context: SkillRoutingContext, max = 3): SkillSelection[] {
  if (context.explicitSkillIds?.length) {
    return explicitSelections(context.explicitSkillIds, listBundledDiskSkillsSync().map(diskSkillDefinition));
  }
  const currentText = `${context.text} ${context.errorCode ?? ''}`.toLocaleLowerCase();
  const recentText = isLikelyTaskContinuation(context.text) ? context.recentUserText?.trim().toLocaleLowerCase() ?? '' : '';
  const nodeTypes = context.selectedNodeTypes?.join(' ');
  return BUILTIN_AGENT_SKILLS.flatMap((skill) => {
    const match = BUILTIN_ROUTES[skill.id]?.[0];
    const current = match?.test(currentText) || skill.activation.some((term) => currentText.includes(term.toLocaleLowerCase()))
      || (context.surface === 'canvas' && skill.id === 'aigc-text-to-singlefilm-v3' && requestsAssetVisualReview(currentText));
    const recent = !current && match?.test(recentText);
    const node = nodeTypes && (skill.id === 'imagegen' && /image/.test(nodeTypes) || skill.id === 'video-gen' && /video/.test(nodeTypes));
    const media = skill.id === 'imagegen' && context.attachmentKinds?.includes('image');
    const specific = skill.id === 'video-cut-craft' && current && /桥接|过渡|转场|衔接|bridge/i.test(currentText)
      || skill.id === 'grid-image-generation' && current || skill.id === 'spoken-video-cut-packaging' && current;
    const score = (current ? 4 : 0) + (recent ? 3 : 0) + (node || media ? 1 : 0) + (specific ? 2 : 0);
    if (!score) return [];
    const reason = current ? '匹配本轮任务。' : recent ? '匹配此前的用户请求。' : '匹配素材或节点类型。';
    return [{ skill, score, reason }];
  }).sort((left, right) => right.score - left.score || left.skill.id.localeCompare(right.skill.id)).slice(0, max);
}

export function isLikelyTaskContinuation(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 160) return false;
  if (/^(?:继续|默认|确认|执行|开始|可以|好的?|行|就这样|按这个|同意|批准|yes|ok|okay|continue|go ahead)[！!。.\s]*$/i.test(text)) {
    return true;
  }
  // Short action-only follow-ups carry their task from user history. They do
  // not grant a new domain: without a previous task the router remains minimal.
  if (/^(?:(?:请|你|麻烦|帮我|替我|给我|帮忙|直接|现在|马上|立刻|赶紧|就|先)\s*)*(?:开始|继续|执行|提交|生成|运行)(?:执行|提交|生成|任务)?(?:一下|一次)?(?:吧|呀|啊|呢|了)?[！!。.?？\s]*$/i.test(text)) return true;
  if (/^(?:(?:我|现在|已经|模型|渠道|参数|都|也|已)\s*)*(?:(?:选|配置|接入|设置)好了?|可以了)(?:[，,\s]*(?:继续|开始|生成|提交))?[吧呀啊！!。\s]*$/i.test(text)) return true;
  return /(?:\b(?:1k|2k|4k|8k|fps)\b|\d+\s*(?::|比)\s*\d+|\d+\s*秒|上一步|刚才|上述|按前面|用这个|就这个|(?:看看|检查|查询).{0,8}(?:状态|进度|结果)|(?:现在)?(?:状态|进度|结果).{0,8}(?:怎么样|如何|呢|了|[？?])|(?:生成|任务|图片|视频|结果).{0,10}(?:完成|生成好|好了|成功|状态|进度|出来).{0,4}(?:吗|没有|没|了|[？?])?)/i.test(text);
}

export interface SkillContext {
  index: string;
  selections: SkillSelection[];
  instructions: string;
  toolNamespaces: string[];
  /** Intersection of selected user whitelists. Undefined preserves the existing policy. */
  allowedToolNames?: string[];
  estimatedTokens: number;
}

export function buildSkillContext(context: SkillRoutingContext, selections = routeAgentSkills(context)): SkillContext {
  const instructions = selections.length
    ? [...selections.map(({ skill }) => `# ${skill.name ?? skill.id} (${skill.id})\n\n${skill.instructions}`), SHARED_SKILL_RULES].join('\n\n')
    : '本轮没有命中专用技能。目标或对象不明确时，先提出具体的澄清问题。';
  const whitelists = selections.flatMap(({ skill }) => skill.tools ? [skill.tools] : []);
  const task = [context.text, context.errorCode, isLikelyTaskContinuation(context.text) ? context.recentUserText : ''].join(' ');
  const toolNamespaces = [
    ...selections.flatMap(({ skill }) => skill.toolNamespaces),
    ...(/画布|节点|提示词|项目迁移|canvas|nodes?\b|prompts?\b/i.test(task) ? ['canvas.read', 'canvas.write', 'prompting'] : []),
    ...(/导演台|舞台|机位|stage/i.test(task) ? ['director'] : []),
    ...(/(?:已授权|获批).{0,8}(?:图片|素材|镜头)|approved\s+(?:shot|asset|image)/i.test(task) ? ['asset.read'] : []),
    ...(/配置|供应商|项目迁移|模型接入|endpoint|comfy|图床/i.test(task) ? ['diagnostics', 'config'] : []),
    ...(/诊断|报错|超时|失败|排障|diagnos|failed/i.test(task) || context.errorCode ? ['diagnostics'] : []),
  ];
  return {
    index: selections.map(({ skill }) => `${skill.id}: ${skill.summary}`).join('\n'),
    selections,
    instructions,
    toolNamespaces: [...new Set(toolNamespaces)],
    allowedToolNames: whitelists[0]?.filter((name) => whitelists.every((tools) => tools.includes(name))),
    estimatedTokens: selections.reduce((sum, { skill }) => sum + skill.estimatedTokens, 0),
  };
}

export async function loadAgentSkillContext(context: SkillRoutingContext): Promise<SkillContext> {
  const requested = context.explicitSkillIds ?? [];
  const selections = requested.length
    ? explicitSelections(requested, (await skillsFsList()).map(diskSkillDefinition))
    : routeAgentSkills(context);
  const loaded = await Promise.all(selections.map(async (selection) => {
    const { skill } = selection;
    if (skill.id === 'mg-sdk') return selection;
    const instructions = await skillsFsReadInstructions(skill.id, skill.source === 'builtin');
    return { ...selection, skill: { ...skill, instructions, estimatedTokens: Math.ceil(instructions.length / 3.7) } };
  }));
  return buildSkillContext(context, loaded);
}

export function resolveAgentToolPolicy(input: {
  skillContext: SkillContext;
  supportsVision: boolean;
  supportsToolSearch: boolean;
  protocol?: 'openai-responses' | 'openai-chat-completions' | 'anthropic-messages' | 'google-gemini';
}): AgentToolPolicy {
  const namespaces = new Set(input.skillContext.toolNamespaces);
  if (!namespaces.size) {
    return {
      mode: 'minimal',
      toolKinds: [],
      deferredToolKinds: [],
      reason: '未命中画布任务信号，本轮作为普通对话或澄清轮次，不发送大型画布工具协议。',
      allowedToolNames: input.skillContext.allowedToolNames,
    };
  }

  const needsCanvas = Array.from(namespaces).some((namespace) => (
    namespace.startsWith('canvas.')
    || namespace === 'generation'
    || namespace === 'director'
  ));
  const needsAssetRead = input.supportsVision && Array.from(namespaces).some((namespace) => (
    namespace === 'asset.read'
    || namespace === 'canvas.read'
    || namespace === 'generation'
    || namespace === 'prompting'
    || namespace === 'director'
  ));
  const toolKinds: AgentToolKind[] = [
    ...(needsCanvas ? ['canvas' as const] : []),
    ...(needsAssetRead ? ['asset-read' as const] : []),
    ...(namespaces.has('diagnostics') ? ['diagnostics' as const] : []),
    ...(namespaces.has('config') ? ['config' as const] : []),
    ...(namespaces.has('prompting') ? ['prompting' as const] : []),
    ...(namespaces.has('clip') ? ['clip' as const] : []),
    ...(namespaces.has('qa') ? ['qa' as const] : []),
    ...(namespaces.has('bible') || namespaces.has('knowledge.read') ? ['kb-read' as const] : []),
    ...(namespaces.has('bible') ? ['bible' as const] : []),
    ...(namespaces.has('director') ? ['stage' as const] : []),
    ...(namespaces.has('canvas.write') || namespaces.has('generation') ? ['media' as const] : []),
  ];
  const namesByKind: Record<AgentToolKind, readonly string[]> = {
    canvas: ['canvas_command'],
    'asset-read': ['asset_read'],
    diagnostics: ['diagnostics'],
    config: ['config_patch'],
    prompting: ['prompting_vendor_card_get'],
    clip: [
      'clip_get_project',
      'clip_add_media',
      'clip_add_clip',
      'clip_trim_clip',
      'clip_remove_clip',
      'clip_split_clip',
      'clip_duplicate_clip',
      'clip_close_gap',
      'clip_cut_silences',
      'clip_insert_creation',
      'clip_fill_creation',
      'clip_import_from_canvas',
      'clip_export_to_canvas',
    ],
    qa: ['qa_inspect', 'qa_get_report', 'qa_propose_fix', 'qa_asset_review_plan', 'qa_asset_review_record'],
    'kb-read': ['kb_search', 'kb_read'],
    bible: ['bible_list', 'bible_upsert', 'bible_delete', 'bible_suggest_bindings'],
    stage: ['stage_query', 'stage_command', 'stage_direct'],
    media: ['media_detect_faces'],
  };
  const allowedToolNames = input.skillContext.allowedToolNames;
  const uniqueToolKinds = Array.from(new Set(toolKinds)).filter((kind) => {
    if (allowedToolNames === undefined) return true;
    return namesByKind[kind].some((name) => allowedToolNames.includes(name));
  });
  const supportsNativeToolSearch = input.supportsToolSearch
    && input.protocol === 'openai-responses';
  return {
    mode: supportsNativeToolSearch ? 'tool-search' : 'local-router',
    toolKinds: uniqueToolKinds,
    deferredToolKinds: supportsNativeToolSearch ? uniqueToolKinds.filter((kind) => kind !== 'canvas') : [],
    reason: `本轮提供 ${uniqueToolKinds.length} 个相关工具入口。`,
    allowedToolNames,
  };
}
