import { parseDocument, stringify } from 'yaml';
import { z } from 'zod';
import { redactSensitiveValue } from '@/features/canvas/agent/application/agentRedaction';
import { CANVAS_COMMAND_VERSION, type CanvasNodeCreateConfiguration } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { summarizeVendorCard, summarizeVendorCardForSkill } from '@/features/prompting/vendorCards/summarizeVendorCardForSkill';
import { getVendorCard } from '@/features/prompting/vendorCards/vendorCardStore';
import type { ClipProject } from '../domain/clipProject';
import type { OscClipEditingHost } from './oscClipEditingHost';

export const CLIP_BRIDGE_SKILL_ID = 'video-cut-craft' as const;
export const CLIP_BRIDGE_MIN_DURATION_SEC = 2 as const;
export const CLIP_BRIDGE_MAX_DURATION_SEC = 12 as const;
export const CLIP_BRIDGE_DEFAULT_DURATION_SEC = 5 as const;
export const CLIP_BRIDGE_DEFAULT_ASPECT_RATIO = '16:9' as const;

export const CLIP_BRIDGE_TRANSITION_TYPES = [
  'match_cut',
  'dissolve',
  'motivated_pan',
  'action_continues',
  'motivation_cut',
] as const;

export type ClipBridgeTransitionType = (typeof CLIP_BRIDGE_TRANSITION_TYPES)[number];

export interface ClipBridgePrevShotInput {
  label?: string;
  nodeId?: string;
  clipId?: string;
  tailFrameAssetId?: string;
  /** Raw data URLs are never forwarded into prompts; persist frames as image assets first. */
  tailFrameDataUrl?: string;
  description?: string;
  endTimecodeSec?: number;
}

export interface ClipBridgeNextShotInput {
  label?: string;
  nodeId?: string;
  clipId?: string;
  headFrameAssetId?: string;
  /** Raw data URLs are never forwarded into prompts; persist frames as image assets first. */
  headFrameDataUrl?: string;
  description?: string;
  startTimecodeSec?: number;
}

export interface ClipBridgePromptConstraints {
  /** Default 4–6s (clamped to 2–12s). */
  maxDurationSec?: number;
  aspectRatio?: string;
  styleLock?: string;
  targetModelId?: string;
}

export interface ClipBridgePromptInput {
  prevShot: ClipBridgePrevShotInput;
  nextShot: ClipBridgeNextShotInput;
  userBrief?: string;
  constraints?: ClipBridgePromptConstraints;
}

export interface ClipBridgeTransitionSpec {
  type: ClipBridgeTransitionType;
  notes?: string;
}

export interface ClipBridgeContinuitySpec {
  keep: string[];
  avoid: string[];
}

export interface ClipBridgePromptOutput {
  prompt_zh: string;
  prompt_en?: string;
  duration_sec: number;
  aspect_ratio?: string;
  transition: ClipBridgeTransitionSpec;
  continuity: ClipBridgeContinuitySpec;
  risks: string;
}

export interface BridgeIntent {
  prevEndState: string;
  prevTailVisual: string;
  nextStartState: string;
  nextHeadVisual: string;
  bridgeAction: string;
  cameraMove: string;
  durationSec?: number;
  aspectRatio?: string;
  styleLock?: string;
  userBrief?: string;
  transition: ClipBridgeTransitionSpec;
  continuity: ClipBridgeContinuitySpec;
  risks: string;
  promptEn?: string;
}

export type ClipBridgeValidationResult =
  | { ok: true; data: ClipBridgePromptOutput }
  | { ok: false; issues: string[] };

export type ClipBridgeYamlParseResult =
  | { ok: true; data: ClipBridgePromptOutput; yaml: string }
  | { ok: false; issues: string[] };

const DATA_URL_PATTERN = /\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=+-]+)*,/i;
const LOCAL_PATH_PATTERN = /(?:^|[\s"'`(])[a-zA-Z]:[\\/]\S+|file:\/\/\S+|(?:^|[\s"'`(])\/(?:Users|home|private|var|tmp|etc)\/\S+/;
const SECRET_LEAK_PATTERN = /\b(?:sk-[a-zA-Z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|Authorization\s*:|Cookie\s*:|api[_-]?key\s*[:=]\s*\S+)/i;

export function findForbiddenBridgeTextLeak(value: string): string | null {
  if (DATA_URL_PATTERN.test(value)) return 'contains forbidden data URL';
  if (LOCAL_PATH_PATTERN.test(value)) return 'contains forbidden local absolute path';
  if (SECRET_LEAK_PATTERN.test(value)) return 'contains forbidden secret or credential';
  return null;
}

function sanitizeContextText(value: string | undefined): string {
  if (!value?.trim()) return '';
  return redactSensitiveValue(value)
    .replace(/\bdata:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9=+-]+)*,\S+/gi, '[REDACTED_DATA_URL]')
    .replace(/(?:file:\/\/\S+|[a-zA-Z]:[\\/]\S+)/g, '[REDACTED_PATH]')
    .replace(/(^|[\s"'`(])\/(?:Users|home|private|var|tmp|etc)\/\S+/g, '$1[REDACTED_PATH]')
    .trim();
}

export function clampClipBridgeDurationSec(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return CLIP_BRIDGE_DEFAULT_DURATION_SEC;
  const rounded = Math.round(value * 10) / 10;
  return Math.min(CLIP_BRIDGE_MAX_DURATION_SEC, Math.max(CLIP_BRIDGE_MIN_DURATION_SEC, rounded));
}

function normalizeAspectRatio(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  return value.trim().replace(/\s+/g, '');
}

const nonEmptySafeString = (fieldName: string) =>
  z.string()
    .trim()
    .min(1, `${fieldName} must be non-empty`)
    .superRefine((val, ctx) => {
      const leak = findForbiddenBridgeTextLeak(val);
      if (leak) {
        ctx.addIssue({ code: 'custom', message: `${fieldName} ${leak}` });
      }
    });

const clipBridgePromptOutputSchema = z.object({
  prompt_zh: nonEmptySafeString('prompt_zh'),
  prompt_en: nonEmptySafeString('prompt_en').optional(),
  duration_sec: z.number()
    .finite('duration_sec must be finite')
    .min(CLIP_BRIDGE_MIN_DURATION_SEC, `duration_sec must be >= ${CLIP_BRIDGE_MIN_DURATION_SEC}`)
    .max(CLIP_BRIDGE_MAX_DURATION_SEC, `duration_sec must be <= ${CLIP_BRIDGE_MAX_DURATION_SEC}`),
  aspect_ratio: z.string()
    .trim()
    .regex(/^\d+:\d+$/, 'aspect_ratio must match W:H (e.g. 16:9)')
    .optional(),
  transition: z.object({
    type: z.enum(CLIP_BRIDGE_TRANSITION_TYPES),
    notes: nonEmptySafeString('transition.notes').optional(),
  }).strict(),
  continuity: z.object({
    keep: z.array(nonEmptySafeString('continuity.keep[]')),
    avoid: z.array(nonEmptySafeString('continuity.avoid[]')),
  }).strict(),
  risks: nonEmptySafeString('risks'),
}).strict();

export function validateClipBridgePromptOutput(value: unknown): ClipBridgeValidationResult {
  const parsed = clipBridgePromptOutputSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.length ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    });
    return { ok: false, issues };
  }
  return { ok: true, data: parsed.data };
}

export function extractClipBridgeYamlBlock(rawText: string): string {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const fencedYaml = /```(?:yaml|yml)[ \t]*\n([\s\S]*?)```/i.exec(normalized);
  if (fencedYaml) return fencedYaml[1].trim();
  const genericFence = /```[ \t]*\n([\s\S]*?)```/.exec(normalized);
  if (genericFence) return genericFence[1].trim();
  return normalized;
}

export function parseClipBridgePromptYaml(rawText: string): ClipBridgeYamlParseResult {
  const yamlSource = extractClipBridgeYamlBlock(rawText);
  if (!yamlSource) {
    return { ok: false, issues: ['YAML content is empty'] };
  }
  const doc = parseDocument(yamlSource, { uniqueKeys: true, strict: true });
  if (doc.errors.length > 0) {
    return { ok: false, issues: doc.errors.map((err) => `YAML syntax error: ${err.message}`) };
  }
  let parsedJs: unknown;
  try {
    parsedJs = doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    return { ok: false, issues: [error instanceof Error ? error.message : String(error)] };
  }
  if (!parsedJs || typeof parsedJs !== 'object' || Array.isArray(parsedJs)) {
    return { ok: false, issues: ['YAML root must be a mapping object'] };
  }
  const validation = validateClipBridgePromptOutput(parsedJs);
  if (!validation.ok) return validation;
  return {
    ok: true,
    data: validation.data,
    yaml: stringify(validation.data, { lineWidth: 0 }).trim(),
  };
}

export function formatClipBridgePromptYaml(output: ClipBridgePromptOutput): string {
  const validated = validateClipBridgePromptOutput(output);
  if (!validated.ok) {
    throw new Error(`Invalid ClipBridgePromptOutput: ${validated.issues.join('; ')}`);
  }
  return stringify(validated.data, { lineWidth: 0 }).trim();
}

/** Renders the canonical Chinese bridge prompt template (docs/plans/clip-bridge-prompt-skill.md §固化模板). */
export function renderClipBridgePromptZh(intent: Pick<
  BridgeIntent,
  'prevEndState' | 'prevTailVisual' | 'nextStartState' | 'nextHeadVisual' | 'bridgeAction' | 'cameraMove' | 'durationSec' | 'styleLock' | 'userBrief'
>): string {
  const duration = clampClipBridgeDurationSec(intent.durationSec);
  const styleLock = sanitizeContextText(intent.styleLock) || '与前后镜头一致的自然光影与电影质感';
  const userBrief = sanitizeContextText(intent.userBrief) || '无';
  return [
    `【衔接镜头】在「${sanitizeContextText(intent.prevEndState)}」与「${sanitizeContextText(intent.nextStartState)}」之间的过渡。`,
    `开场延续前镜尾部：${sanitizeContextText(intent.prevTailVisual)}。`,
    `随后 ${duration} 秒内：${sanitizeContextText(intent.bridgeAction)}；运镜：${sanitizeContextText(intent.cameraMove)}。`,
    `收束到可接后镜的状态：${sanitizeContextText(intent.nextHeadVisual)}。`,
    `摄影与风格：${styleLock}；与前后镜头保持同一角色身份、服装、场景布局与色温。`,
    '禁止：身份漂移、服装突变、道具瞬移、物理穿模、无动机跳切、与用户要求冲突的内容。',
    `用户附加要求：${userBrief}`,
  ].join('\n');
}

export function buildClipBridgeOutputFromIntent(intent: BridgeIntent): ClipBridgePromptOutput {
  const durationSec = clampClipBridgeDurationSec(intent.durationSec);
  const aspectRatio = normalizeAspectRatio(intent.aspectRatio) ?? CLIP_BRIDGE_DEFAULT_ASPECT_RATIO;
  const candidate: ClipBridgePromptOutput = {
    prompt_zh: renderClipBridgePromptZh({ ...intent, durationSec }),
    ...(intent.promptEn?.trim() ? { prompt_en: sanitizeContextText(intent.promptEn) } : {}),
    duration_sec: durationSec,
    aspect_ratio: aspectRatio,
    transition: {
      type: intent.transition.type,
      ...(intent.transition.notes?.trim() ? { notes: sanitizeContextText(intent.transition.notes) } : {}),
    },
    continuity: {
      keep: intent.continuity.keep.map((item) => sanitizeContextText(item)).filter(Boolean),
      avoid: intent.continuity.avoid.map((item) => sanitizeContextText(item)).filter(Boolean),
    },
    risks: sanitizeContextText(intent.risks) || '无明显证据缺口',
  };
  const validated = validateClipBridgePromptOutput(candidate);
  if (!validated.ok) {
    throw new Error(`Invalid BridgeIntent: ${validated.issues.join('; ')}`);
  }
  return validated.data;
}

export interface VendorAdaptedBridgePrompt {
  vendor: string;
  matchedCardId?: string;
  vendorCardSummary?: string;
  prompt: string;
  negativePrompt?: string;
  referenceSlots?: Record<string, string[]>;
  segments?: Array<{ rangeSec: string; text: string }>;
}

/**
 * Maps a validated `ClipBridgePromptOutput` onto vendor-specific prompt conventions,
 * reusing `vendorCardStore` as the single source of truth for vendor metadata.
 */
export function adaptClipBridgeForVendor(
  output: ClipBridgePromptOutput,
  options: {
    modelId?: string;
    firstFrameAssetId?: string;
    lastFrameAssetId?: string;
  } = {},
): VendorAdaptedBridgePrompt {
  const validated = validateClipBridgePromptOutput(output);
  if (!validated.ok) {
    throw new Error(`Invalid ClipBridgePromptOutput: ${validated.issues.join('; ')}`);
  }
  const data = validated.data;
  const card = options.modelId?.trim() ? getVendorCard(options.modelId) : undefined;
  const vendor = card?.vendor ?? (options.modelId?.toLowerCase().includes('kling') ? 'kling' : 'generic');
  const vendorCardSummary = card ? summarizeVendorCard(card) : undefined;
  const negativePrompt = data.continuity.avoid.length > 0 ? data.continuity.avoid.join('、') : undefined;

  const referenceSlots: Record<string, string[]> = {};
  if (options.firstFrameAssetId?.trim()) referenceSlots.first_frame = [options.firstFrameAssetId.trim()];
  if (options.lastFrameAssetId?.trim()) referenceSlots.last_frame = [options.lastFrameAssetId.trim()];

  const midSec = Math.max(1, Math.round((data.duration_sec / 2) * 10) / 10);
  const segments = [
    { rangeSec: `0-${midSec}s`, text: `承接前镜尾态并启动 ${data.transition.type} 过渡` },
    { rangeSec: `${midSec}-${data.duration_sec}s`, text: '收束动作与构图至后镜首态' },
  ];

  if (vendor === 'doubao') {
    const prompt = [
      data.prompt_zh,
      `时间轴分段：[0-${midSec}s] 承接前镜尾态；[${midSec}-${data.duration_sec}s] 过渡收束至后镜首态。`,
      '画面约束：无字幕、无水印、无额外背景音乐叠字。',
    ].join('\n');
    return {
      vendor,
      matchedCardId: card?.id,
      vendorCardSummary,
      prompt,
      ...(negativePrompt ? { negativePrompt } : {}),
      ...(Object.keys(referenceSlots).length ? { referenceSlots } : {}),
      segments,
    };
  }

  if (vendor === 'wan') {
    const prompt = `[0s-${data.duration_sec}s] ${data.prompt_zh}`;
    return {
      vendor,
      matchedCardId: card?.id,
      vendorCardSummary,
      prompt,
      ...(negativePrompt ? { negativePrompt } : {}),
      ...(Object.keys(referenceSlots).length ? { referenceSlots } : {}),
      segments,
    };
  }

  if (vendor === 'kling') {
    const primary = data.prompt_en ?? data.prompt_zh;
    return {
      vendor,
      matchedCardId: card?.id,
      vendorCardSummary,
      prompt: primary,
      ...(negativePrompt ? { negativePrompt } : {}),
      ...(Object.keys(referenceSlots).length ? { referenceSlots } : {}),
      segments,
    };
  }

  return {
    vendor,
    matchedCardId: card?.id,
    vendorCardSummary,
    prompt: data.prompt_zh,
    ...(negativePrompt ? { negativePrompt } : {}),
    ...(Object.keys(referenceSlots).length ? { referenceSlots } : {}),
  };
}

export interface ClipBridgePromptRequest {
  skillId: typeof CLIP_BRIDGE_SKILL_ID;
  explicitSkillIds: [typeof CLIP_BRIDGE_SKILL_ID];
  needsClarification: boolean;
  missingSides: Array<'prevShot' | 'nextShot'>;
  referencedAssetIds: string[];
  referencedNodeIds: string[];
  referencedClipIds: string[];
  targetDurationSec: number;
  aspectRatio: string;
  prompt: string;
  warnings: string[];
}

function hasUsableShotEvidence(shot: {
  label?: string;
  nodeId?: string;
  clipId?: string;
  frameAssetId?: string;
  description?: string;
}): boolean {
  return Boolean(
    shot.label?.trim()
    || shot.nodeId?.trim()
    || shot.clipId?.trim()
    || shot.frameAssetId?.trim()
    || shot.description?.trim(),
  );
}

/**
 * Deterministically prepares a sanitized Agent request for `clip-bridge-prompt`.
 * Never echoes raw `data:` URLs or local paths, and flags missing shot context so the
 * Agent asks for clarification rather than fabricating identity details.
 */
export function buildClipBridgePromptRequest(input: ClipBridgePromptInput): ClipBridgePromptRequest {
  const warnings: string[] = [];
  if (input.prevShot.tailFrameDataUrl?.trim()) {
    warnings.push('前镜传入了 tailFrameDataUrl；按安全规则已忽略裸 data URL，请先落成图片资产并提供 tailFrameAssetId。');
  }
  if (input.nextShot.headFrameDataUrl?.trim()) {
    warnings.push('后镜传入了 headFrameDataUrl；按安全规则已忽略裸 data URL，请先落成图片资产并提供 headFrameAssetId。');
  }

  const prevEvidence = {
    label: sanitizeContextText(input.prevShot.label),
    nodeId: sanitizeContextText(input.prevShot.nodeId),
    clipId: sanitizeContextText(input.prevShot.clipId),
    frameAssetId: sanitizeContextText(input.prevShot.tailFrameAssetId),
    description: sanitizeContextText(input.prevShot.description),
  };
  const nextEvidence = {
    label: sanitizeContextText(input.nextShot.label),
    nodeId: sanitizeContextText(input.nextShot.nodeId),
    clipId: sanitizeContextText(input.nextShot.clipId),
    frameAssetId: sanitizeContextText(input.nextShot.headFrameAssetId),
    description: sanitizeContextText(input.nextShot.description),
  };

  const missingSides: Array<'prevShot' | 'nextShot'> = [];
  if (!hasUsableShotEvidence(prevEvidence)) missingSides.push('prevShot');
  if (!hasUsableShotEvidence(nextEvidence)) missingSides.push('nextShot');

  const targetDurationSec = clampClipBridgeDurationSec(input.constraints?.maxDurationSec);
  const aspectRatio = normalizeAspectRatio(input.constraints?.aspectRatio) ?? CLIP_BRIDGE_DEFAULT_ASPECT_RATIO;
  const styleLock = sanitizeContextText(input.constraints?.styleLock);
  const userBrief = sanitizeContextText(input.userBrief);
  const vendorSummary = summarizeVendorCardForSkill(input.constraints?.targetModelId);

  const referencedAssetIds = [prevEvidence.frameAssetId, nextEvidence.frameAssetId].filter(Boolean);
  const referencedNodeIds = [prevEvidence.nodeId, nextEvidence.nodeId].filter(Boolean);
  const referencedClipIds = [prevEvidence.clipId, nextEvidence.clipId].filter(Boolean);

  const lines: string[] = [
    '请使用 `video-cut-craft` 为以下相邻两个镜头编写文生视频桥接提示词，仅输出符合契约的 YAML（不要自动提交生成，不要修改剪辑时间线）。',
    `前镜（prevShot）：${JSON.stringify({
      ...(prevEvidence.label ? { label: prevEvidence.label } : {}),
      ...(prevEvidence.nodeId ? { nodeId: prevEvidence.nodeId } : {}),
      ...(prevEvidence.clipId ? { clipId: prevEvidence.clipId } : {}),
      ...(prevEvidence.frameAssetId ? { tailFrameAssetId: prevEvidence.frameAssetId } : {}),
      ...(prevEvidence.description ? { description: prevEvidence.description } : {}),
      ...(input.prevShot.endTimecodeSec !== undefined ? { endTimecodeSec: input.prevShot.endTimecodeSec } : {}),
    })}`,
    `后镜（nextShot）：${JSON.stringify({
      ...(nextEvidence.label ? { label: nextEvidence.label } : {}),
      ...(nextEvidence.nodeId ? { nodeId: nextEvidence.nodeId } : {}),
      ...(nextEvidence.clipId ? { clipId: nextEvidence.clipId } : {}),
      ...(nextEvidence.frameAssetId ? { headFrameAssetId: nextEvidence.frameAssetId } : {}),
      ...(nextEvidence.description ? { description: nextEvidence.description } : {}),
      ...(input.nextShot.startTimecodeSec !== undefined ? { startTimecodeSec: input.nextShot.startTimecodeSec } : {}),
    })}`,
    `约束：duration_sec=${targetDurationSec}（2~12s），aspect_ratio=${aspectRatio}${styleLock ? `，styleLock=${styleLock}` : ''}${input.constraints?.targetModelId ? `，targetModelId=${sanitizeContextText(input.constraints.targetModelId)}` : ''}。`,
  ];

  if (userBrief) {
    lines.push(`用户附加要求：${userBrief}`);
  }
  if (vendorSummary) {
    lines.push(`目标模型提示卡摘要：\n${vendorSummary}`);
  }
  if (missingSides.length > 0) {
    lines.push(`注意：当前缺少 ${missingSides.join('、')} 的有效证据，请先向用户提问补充后再生成桥接 YAML，禁止编造角色身份或画面细节。`);
  }

  return {
    skillId: CLIP_BRIDGE_SKILL_ID,
    explicitSkillIds: [CLIP_BRIDGE_SKILL_ID],
    needsClarification: missingSides.length > 0,
    missingSides,
    referencedAssetIds,
    referencedNodeIds,
    referencedClipIds,
    targetDurationSec,
    aspectRatio,
    prompt: lines.join('\n'),
    warnings,
  };
}

export interface ClipBridgeGenerationPlanOptions {
  modelId: string;
  prevTailFrameAssetId?: string;
  nextHeadFrameAssetId?: string;
  resolution?: string;
  modeId?: string;
  position?: { x: number; y: number };
}

export interface ClipBridgeGenerationPlan {
  /** Always true: caller/Agent must obtain explicit user approval before paid submission. */
  requiresExplicitApproval: true;
  /** Always false: this helper never fires network/workbench submission itself. */
  autoSubmitted: false;
  vendorAdaptation: VendorAdaptedBridgePrompt;
  canvasNodeCreate: {
    type: 'node.create';
    version: typeof CANVAS_COMMAND_VERSION;
    input: {
      nodeType: typeof CANVAS_NODE_TYPES.aiVideo;
      position: { x: number; y: number };
      configuration: CanvasNodeCreateConfiguration;
    };
  };
  homeGenerationSubmit: {
    kind: 'video';
    model: string;
    prompt: string;
    config: {
      size: string | null;
      aspectRatio: string | null;
      seconds: number | null;
    };
    referenceAssetIds?: string[];
    modeId?: string;
    referenceSlots?: Record<string, string[]>;
  };
}

/**
 * Thin downstream helper (`YAML -> generation request descriptor`).
 * Pure & deterministic: NEVER submits paid generation automatically.
 * An Agent or UI must explicitly invoke `canvas_command` (`node.create` -> `generation.submit`)
 * or `home_generation_submit` through the standard approval flow.
 */
export function buildClipBridgeGenerationPlan(
  bridge: ClipBridgePromptOutput,
  options: ClipBridgeGenerationPlanOptions,
): ClipBridgeGenerationPlan {
  const modelId = options.modelId.trim();
  if (!modelId) {
    throw new Error('buildClipBridgeGenerationPlan requires a non-empty explicit modelId.');
  }
  const adapted = adaptClipBridgeForVendor(bridge, {
    modelId,
    firstFrameAssetId: options.prevTailFrameAssetId,
    lastFrameAssetId: options.nextHeadFrameAssetId,
  });
  const aspectRatio = bridge.aspect_ratio ?? CLIP_BRIDGE_DEFAULT_ASPECT_RATIO;
  const referenceAssetIds = [
    options.prevTailFrameAssetId?.trim(),
    options.nextHeadFrameAssetId?.trim(),
  ].filter((id): id is string => Boolean(id));

  const configuration: CanvasNodeCreateConfiguration = {
    prompt: adapted.prompt,
    modelId,
    aspectRatio,
    duration: String(bridge.duration_sec),
    ...(options.resolution?.trim() ? { resolution: options.resolution.trim() } : {}),
    ...(options.modeId?.trim() ? { modeId: options.modeId.trim() } : {}),
    ...(adapted.referenceSlots ? { referenceSlots: adapted.referenceSlots } : {}),
  };

  return {
    requiresExplicitApproval: true,
    autoSubmitted: false,
    vendorAdaptation: adapted,
    canvasNodeCreate: {
      type: 'node.create',
      version: CANVAS_COMMAND_VERSION,
      input: {
        nodeType: CANVAS_NODE_TYPES.aiVideo,
        position: options.position ?? { x: 0, y: 0 },
        configuration,
      },
    },
    homeGenerationSubmit: {
      kind: 'video',
      model: modelId,
      prompt: adapted.prompt,
      config: {
        size: options.resolution?.trim() ?? null,
        aspectRatio,
        seconds: bridge.duration_sec,
      },
      ...(referenceAssetIds.length ? { referenceAssetIds } : {}),
      ...(options.modeId?.trim() ? { modeId: options.modeId.trim() } : {}),
      ...(adapted.referenceSlots ? { referenceSlots: adapted.referenceSlots } : {}),
    },
  };
}

export interface PlaceGeneratedBridgeClipInput {
  assetId?: string;
  url?: string;
  durationSeconds?: number;
  title?: string;
  trackId?: string;
  /** Optional anchor clip id; when set, places the bridge clip right after `afterClip.start + afterClip.duration`. */
  afterClipId?: string;
  start?: number;
}

export interface PlaceGeneratedBridgeClipResult {
  project: ClipProject;
  mediaId: string;
  clipId: string;
  trackId: string;
  start: number;
  duration: number;
  revision: number;
}

/**
 * Thin downstream helper (`already-generated video asset -> OscClipEditingHost timeline placement`).
 * Requires an existing `assetId` or `url` from a completed generation job; never triggers paid generation.
 */
export function placeGeneratedBridgeClip(
  host: OscClipEditingHost,
  input: PlaceGeneratedBridgeClipInput,
): PlaceGeneratedBridgeClipResult {
  const assetId = input.assetId?.trim();
  const url = input.url?.trim();
  if (!assetId && !url) {
    throw new Error('placeGeneratedBridgeClip requires an existing assetId or url.');
  }
  if (url) {
    const leak = findForbiddenBridgeTextLeak(url);
    if (leak) throw new Error(`placeGeneratedBridgeClip url ${leak}.`);
  }

  const before = host.getProject();
  let resolvedTrackId = input.trackId?.trim();
  let resolvedStart = input.start;

  if (input.afterClipId?.trim()) {
    const targetId = input.afterClipId.trim();
    let foundTrackId: string | undefined;
    let foundEnd: number | undefined;
    for (const track of before.timeline.tracks) {
      const match = track.clips.find((clip) => clip.id === targetId);
      if (match) {
        foundTrackId = track.id;
        foundEnd = match.start + match.duration;
        break;
      }
    }
    if (foundEnd === undefined || !foundTrackId) {
      throw new Error(`Anchor clip ${targetId} not found in clip project.`);
    }
    resolvedTrackId ??= foundTrackId;
    resolvedStart ??= foundEnd;
  }

  const mediaResult = host.executeTool('clip_add_media', {
    ...(assetId ? { assetId } : {}),
    ...(url ? { url } : {}),
    title: input.title?.trim() || '桥接过渡镜头',
    ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
  }) as { project: ClipProject; mediaId?: string };

  const mediaId = mediaResult.mediaId ?? host.getProject().mediaLibrary.items.at(-1)?.id;
  if (!mediaId) {
    throw new Error('Failed to register bridge media in OscClipEditingHost.');
  }

  const clipResult = host.executeTool('clip_add_clip', {
    mediaId,
    ...(resolvedTrackId ? { trackId: resolvedTrackId } : {}),
    ...(resolvedStart !== undefined ? { start: resolvedStart } : {}),
    ...(input.durationSeconds !== undefined ? { duration: input.durationSeconds } : {}),
  }) as { project: ClipProject };

  const targetTrack = resolvedTrackId
    ? clipResult.project.timeline.tracks.find((track) => track.id === resolvedTrackId)
    : clipResult.project.timeline.tracks[0];
  const placedClip = targetTrack?.clips.at(-1);
  if (!placedClip || !targetTrack) {
    throw new Error('Failed to place bridge clip onto timeline.');
  }

  return {
    project: clipResult.project,
    mediaId,
    clipId: placedClip.id,
    trackId: targetTrack.id,
    start: placedClip.start,
    duration: placedClip.duration,
    revision: clipResult.project.revision,
  };
}
