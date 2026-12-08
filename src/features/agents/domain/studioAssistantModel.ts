import {
  MINIMAX_EDITING_SCENES,
  type ClipComposerDraftPayload,
  type MiniMaxEditingSceneItem,
  type OscEditorFocusPayload,
} from '@/features/clip/domain/openreelEngineBridge';
import type { CanvasAgentToolEvent } from '@/features/canvas/agent/domain/agentModel';

export type StudioStarterIconKind =
  | 'scissors'
  | 'folder-sparkles'
  | 'film-sparkles'
  | 'layers-scissors'
  | 'frame-sparkles'
  | 'camera'
  | 'users'
  | 'orbit'
  | 'aperture'
  | 'video'
  | 'book'
  | 'globe'
  | 'clapperboard';

export type StudioStarterModeId =
  | 'rough-cut'
  | 'organize-bin'
  | 'package-video'
  | 'batch-edit'
  | 'local-edit-video'
  | 'stage-place-cast'
  | 'stage-story-blocking'
  | 'stage-camera-preview'
  | 'stage-multi-view-capture'
  | 'stage-record-export'
  | 'home-script-board'
  | 'home-world-bible'
  | 'home-episode-plan'
  | 'canvas-script-pipeline'
  | 'canvas-asset-bind'
  | 'canvas-quality-gate';

export interface StudioSubIntentItem {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly skillHint?: string;
}

export interface StudioStarterMode {
  readonly id: StudioStarterModeId;
  readonly label: string;
  readonly icon: StudioStarterIconKind;
  readonly composerModeId?: StudioComposerModeId;
  readonly skillHint?: string;
  readonly subIntents: readonly StudioSubIntentItem[];
}

export type AgentWorkbenchScope = 'home' | 'canvas' | 'stage' | 'clip';

/** Clip-studio starters only — never show on stage/home. */
export const CLIP_PRIMARY_STARTERS: readonly StudioStarterMode[] = Object.freeze([
  {
    id: 'rough-cut',
    label: '粗剪素材',
    icon: 'scissors',
    composerModeId: 'smart-rough-cut',
    skillHint: 'spoken-video-cut-packaging',
    subIntents: [
      {
        id: 'rc-silence',
        label: '自动切气口与静音停顿，顺出紧凑主线粗剪',
        prompt: '帮我自动识别当前素材中的气口与无效静音段，切除停顿并顺出叙事连贯的主轨粗剪',
        skillHint: 'spoken-video-cut-packaging',
      },
      {
        id: 'rc-highlights',
        label: '筛选高能有效镜头，剔除重复NG废片',
        prompt: '分析当前剪辑组与画布素材，保留情绪高点与关键动作镜头，剔除重复NG片段并对齐切点',
        skillHint: 'video-cut-craft',
      },
      {
        id: 'rc-30s',
        label: '提炼核心叙事节拍，浓缩成 30 秒节奏短片',
        prompt: '按黄金前3秒钩子+中段递进+收尾悬念结构，将当前素材粗剪为 30 秒高信息密度版本',
        skillHint: 'video-cut-craft',
      },
    ],
  },
  {
    id: 'organize-bin',
    label: '整理素材库',
    icon: 'folder-sparkles',
    subIntents: [
      {
        id: 'org-scene-shot',
        label: '按场次与景别自动归组画布分镜与视频素材',
        prompt: '扫描当前画布上的图片与视频节点，按场次、景别与叙事顺序自动整理分组并对齐排版',
      },
      {
        id: 'org-aigc-assets',
        label: '提取角色/场景/道具，登记为标准 AI 成片资产组',
        prompt: '梳理当前项目的核心角色、无人空镜场景与关键道具，整理为标准 AI 成片资产组与设定圣经条目',
        skillHint: 'mokeaigc-v25',
      },
      {
        id: 'org-bind-refs',
        label: '自动校验分镜表资产绑定缺口并补齐参考关联',
        prompt: '检查分镜表中每一镜的角色、环境与道具描述，找出缺失绑定的资产并给出补齐建议',
        skillHint: 'aigc-film-assets',
      },
    ],
  },
  {
    id: 'package-video',
    label: '包装视频',
    icon: 'film-sparkles',
    composerModeId: 'video-packaging',
    skillHint: 'spoken-video-cut-packaging',
    subIntents: [
      {
        id: 'pkg-subtitles',
        label: '生成重点词高亮动态花字与主动避脸字幕轨',
        prompt: '为当前时间线生成双层动态字幕与重点词花字强调，开启人物面部主动避让排版',
        skillHint: 'spoken-video-cut-packaging',
      },
      {
        id: 'pkg-transitions',
        label: '匹配情绪曲线添加自然动机转场与音效卡点',
        prompt: '根据相邻镜头的景别与运动方向，在切点配置匹配剪辑转场与情绪过渡节奏',
        skillHint: 'video-cut-craft',
      },
      {
        id: 'pkg-intro-outro',
        label: '制作电影感片头标题卡、章节标版与收束片尾',
        prompt: '结合本项目视觉画风设计片头主标题卡、场次转场标版与片尾收束画面包装方案',
        skillHint: 'video-cut-craft',
      },
    ],
  },
  {
    id: 'batch-edit',
    label: '批量剪辑',
    icon: 'layers-scissors',
    composerModeId: 'video-edit',
    skillHint: 'video-cut-craft',
    subIntents: [
      {
        id: 'batch-storyboard-sync',
        label: '将分镜表全部已出片镜头按镜号一键装配上轨',
        prompt: '读取画布分镜批量表的所有镜头产物，按镜号顺序批量导入剪辑台主轨并对齐设定时长',
        skillHint: 'video-cut-craft',
      },
      {
        id: 'batch-ratio-color',
        label: '批量统一多段素材画幅比例、影调色温与音量',
        prompt: '统一当前时间线全部片段的画幅构图比例、暗部对比色温与标准响度',
        skillHint: 'video-cut-craft',
      },
      {
        id: 'batch-multi-hooks',
        label: '基于同一组素材批量派生 3 套不同开场钩子版本',
        prompt: '保留主体叙事不变，基于现有镜头批量编排悬念开场、动作开场与台词开场 3 套剪辑方案',
        skillHint: 'video-cut-craft',
      },
    ],
  },
  {
    id: 'local-edit-video',
    label: '局部修改视频',
    icon: 'frame-sparkles',
    composerModeId: 'video-edit',
    skillHint: 'video-gen',
    subIntents: [
      {
        id: 'local-replace-element',
        label: '一键将目标元素替换为指定元素',
        prompt: '局部修改视频：一键将目标元素替换为指定元素，保持原镜头机位运动、透视比例与环境光影完全一致',
        skillHint: 'video-gen',
      },
      {
        id: 'local-remove-clutter',
        label: '一键去除画面中杂乱元素',
        prompt: '局部修改视频：一键去除画面中杂乱元素与穿帮杂物，自然补全背景纹理与时间轴运动连续性',
        skillHint: 'video-gen',
      },
      {
        id: 'local-replace-bg-relight',
        label: '一键修改背景并自然融光',
        prompt: '局部修改视频：一键修改背景并自然融光，使前景人物边缘光、反射色温与新环境光源无缝融合',
        skillHint: 'video-gen',
      },
    ],
  },
]);

/** @deprecated Use CLIP_PRIMARY_STARTERS — kept for legacy imports. */
export const STUDIO_PRIMARY_STARTERS = CLIP_PRIMARY_STARTERS;

/** 3D director / previs stage starters — never show clip capsules. */
export const STAGE_PRIMARY_STARTERS: readonly StudioStarterMode[] = Object.freeze([
  {
    id: 'stage-place-cast',
    label: '布置角色与机位',
    icon: 'users',
    subIntents: [
      {
        id: 'stage-place-cast-default',
        label: '读取当前舞台目录，布置角色站位与基础机位',
        prompt: '先读取当前舞台快照与人物/场景目录，按我对白与场次描述布置角色站位，并给出主镜头机位建议后直接落盘',
      },
      {
        id: 'stage-place-two-shot',
        label: '安排双人对峙站位与正反打机位',
        prompt: '在当前舞台安排双人对峙站位，配置正反打机位与景别，完成后用中文汇报关键物体与机位 id',
      },
    ],
  },
  {
    id: 'stage-story-blocking',
    label: '规划多镜头故事走位',
    icon: 'orbit',
    subIntents: [
      {
        id: 'stage-blocking-plan',
        label: '用 story plan 规划多拍走位与节拍',
        prompt: '根据当前场景规划多镜头故事走位：构造合法 story plan（cast/set/beats/shots），直接 stage_direct 落盘并汇报关键时间点',
      },
    ],
  },
  {
    id: 'stage-camera-preview',
    label: '生成轨道运镜预演',
    icon: 'camera',
    subIntents: [
      {
        id: 'stage-camera-track',
        label: '生成机位轨道运镜并预览节拍',
        prompt: '为当前舞台生成轨道运镜预演：配置 cameraTrack 关键帧，落盘后汇报时长与关键时刻',
      },
    ],
  },
  {
    id: 'stage-multi-view-capture',
    label: '截取多视角参考图',
    icon: 'aperture',
    subIntents: [
      {
        id: 'stage-capture-four',
        label: '截取前/右/后/左四视角参考图回写画布',
        prompt: '对当前舞台截取四视角参考图（front/right/back/left），完成后汇报生成的图片资产',
      },
    ],
  },
  {
    id: 'stage-record-export',
    label: '录制预演视频回写画布',
    icon: 'video',
    subIntents: [
      {
        id: 'stage-record-1080',
        label: '录制 1080p 预演并添加视频节点到画布',
        prompt: '录制当前舞台预演为 1080p/24fps 视频并添加回画布，完成后汇报视频节点',
      },
    ],
  },
]);

/** Home planning starters. */
export const HOME_PRIMARY_STARTERS: readonly StudioStarterMode[] = Object.freeze([
  {
    id: 'home-script-board',
    label: '从创意生成剧本与分镜',
    icon: 'book',
    skillHint: 'aigc-text-to-singlefilm-v3',
    subIntents: [
      {
        id: 'home-script-default',
        label: '从一句话创意写出剧本框架与分镜表',
        prompt: '从我的创意出发，按 STEP1 剧本框架 -> STEP2 剧本分镜规划完整方案，给出有序编号选项供我确认',
        skillHint: 'aigc-text-to-singlefilm-v3',
      },
    ],
  },
  {
    id: 'home-world-bible',
    label: '构建世界观与角色设定集',
    icon: 'globe',
    skillHint: 'mokeaigc-v25',
    subIntents: [
      {
        id: 'home-bible-default',
        label: '拆解角色 / 无人场景 / 道具设定圣经',
        prompt: '构建本项目的世界观圣经，拆解可复用的角色单元、无人空镜场景单元与独立道具单元',
        skillHint: 'mokeaigc-v25',
      },
    ],
  },
  {
    id: 'home-episode-plan',
    label: '规划短剧单集制作方案',
    icon: 'clapperboard',
    skillHint: 'aigc-text-to-singlefilm-v3',
    subIntents: [
      {
        id: 'home-episode-default',
        label: '规划单集制作流水线与交付节奏',
        prompt: '规划短剧单集制作方案：STEP1 剧本框架 -> STEP2 分镜 -> STEP3 资产生成 -> STEP4 分镜产物组 -> STEP5 最终拼接，并给出推荐执行路径',
        skillHint: 'aigc-text-to-singlefilm-v3',
      },
    ],
  },
]);

/** Generic canvas master-agent starters (no clip-only capsules). */
export const CANVAS_PRIMARY_STARTERS: readonly StudioStarterMode[] = Object.freeze([
  {
    id: 'canvas-script-pipeline',
    label: '剧本到分镜流水线',
    icon: 'book',
    skillHint: 'aigc-text-to-singlefilm-v3',
    subIntents: [
      {
        id: 'canvas-pipeline-default',
        label: '按 STEP1→STEP5 规划本集方案',
        prompt: '从剧本生成分镜与资产：按 STEP1 剧本框架 -> STEP2 剧本分镜 -> STEP3 本集资产生成 -> STEP4 分镜产物组 -> STEP5 最终拼接 规划本集方案',
        skillHint: 'aigc-text-to-singlefilm-v3',
      },
    ],
  },
  {
    id: 'canvas-asset-bind',
    label: '整理画布与资产绑定',
    icon: 'folder-sparkles',
    subIntents: [
      {
        id: 'canvas-organize',
        label: '按场次景别整理节点并对齐排版',
        prompt: '扫描当前画布上的图片与视频节点，按场次、景别与叙事顺序自动整理分组并对齐排版',
      },
      {
        id: 'canvas-bind-refs',
        label: '校验分镜表资产绑定缺口',
        prompt: '检查分镜表中每一镜的角色、环境与道具描述，找出缺失绑定的资产并给出补齐建议',
        skillHint: 'aigc-film-assets',
      },
    ],
  },
  {
    id: 'canvas-quality-gate',
    label: '0.68 审美与连续性审片',
    icon: 'aperture',
    skillHint: 'editing-review',
    subIntents: [
      {
        id: 'canvas-qa-default',
        label: '对当前分镜执行质检并给出修复建议',
        prompt: '对当前画布分镜与生成画面执行 0.68 艺术审美与连续性审片（物理合理性、解剖与手部、构图与光影、角色一致性、运动连贯性），给出质检结果与修复建议',
        skillHint: 'editing-review',
      },
    ],
  },
]);

export function getPrimaryStartersForScope(scope: AgentWorkbenchScope): readonly StudioStarterMode[] {
  switch (scope) {
    case 'stage':
      return STAGE_PRIMARY_STARTERS;
    case 'home':
      return HOME_PRIMARY_STARTERS;
    case 'clip':
      return CLIP_PRIMARY_STARTERS;
    case 'canvas':
    default:
      return CANVAS_PRIMARY_STARTERS;
  }
}

export interface CycledStarterPrompt {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly skillHint: string;
}

export const AIGC_CYCLE_STARTER_SETS: ReadonlyArray<readonly CycledStarterPrompt[]> = Object.freeze([
  [
    {
      id: 'aigc-script-to-assets',
      label: '从剧本生成分镜与资产',
      prompt: '从剧本生成分镜与资产：按 STEP1 剧本框架 -> STEP2 剧本分镜 -> STEP3 本集资产生成 -> STEP4 分镜产物组 -> STEP5 最终拼接 规划本集方案',
      skillHint: 'aigc-text-to-singlefilm-v3',
    },
    {
      id: 'aigc-character-grid',
      label: '角色一致性九宫格设定',
      prompt: '为主角创建角色一致性九宫格设定板（正侧背三视图 + 多表情特写 + 服装材质锚点），锁定全剧身份特征',
      skillHint: 'imagegen',
    },
    {
      id: 'aigc-068-gate',
      label: '0.68 艺术审美与连续性审片',
      prompt: '对当前画布分镜与生成画面执行 0.68 艺术审美与连续性审片（物理合理性、解剖与手部、构图与光影、角色一致性、运动连贯性），给出质检结果与修复建议',
      skillHint: 'editing-review',
    },
  ],
  [
    {
      id: 'aigc-bridge-shot',
      label: '前后镜头运动桥接提示词',
      prompt: '分析前后两个分镜的首尾画面状态，编写保持角色身份、服装与光位连续的文生视频过渡桥接提示词',
      skillHint: 'video-cut-craft',
    },
    {
      id: 'aigc-world-bible',
      label: '世界观与无人场景道具库',
      prompt: '构建本项目的世界观圣经，拆解可复用的角色单元、无人空镜场景单元与独立道具单元',
      skillHint: 'aigc-film-assets',
    },
    {
      id: 'aigc-seedance-action',
      label: 'Seedance 2.0 多参考动作戏编排',
      prompt: '按 Seedance 2.0 全能参考格式，编写融合角色参考图、场景空镜与逐秒运镜节拍的高张力动作戏视频提示词',
      skillHint: 'video-gen',
    },
  ],
]);

export function getCycledStarterPrompts(cycleIndex: number): readonly CycledStarterPrompt[] {
  const safeIndex = ((cycleIndex % AIGC_CYCLE_STARTER_SETS.length) + AIGC_CYCLE_STARTER_SETS.length) % AIGC_CYCLE_STARTER_SETS.length;
  return AIGC_CYCLE_STARTER_SETS[safeIndex];
}

export type StudioComposerModeId =
  | 'image-gen'
  | 'video-gen'
  | 'video-edit'
  | 'smart-rough-cut'
  | 'video-packaging';

export interface StudioComposerModeOption {
  readonly id: StudioComposerModeId;
  readonly label: string;
  readonly description: string;
  readonly skillHint: string;
}

export const STUDIO_COMPOSER_MODES: readonly StudioComposerModeOption[] = Object.freeze([
  { id: 'image-gen', label: '图片生成', description: '分镜首帧、角色设定图与空镜资产生成', skillHint: 'imagegen' },
  { id: 'video-gen', label: '视频生成', description: 'Seedance / Kling / Wan 分时动作与运镜生视频', skillHint: 'video-gen' },
  { id: 'video-edit', label: '视频编辑', description: '局部元素替换、去杂物、换背景与时间轴精修', skillHint: 'video-cut-craft' },
  { id: 'smart-rough-cut', label: '智能粗剪', description: '自动切静音气口、顺片与口播段落提炼', skillHint: 'spoken-video-cut-packaging' },
  { id: 'video-packaging', label: '视频包装', description: '动态花字字幕、转场卡点与避脸标题包装', skillHint: 'video-cut-craft' },
]);

/** Clip-only composer modes that must not appear on stage/home. */
export const CLIP_ONLY_COMPOSER_MODE_IDS: ReadonlySet<StudioComposerModeId> = new Set([
  'smart-rough-cut',
  'video-packaging',
  'video-edit',
]);

export function getComposerModesForScope(scope: AgentWorkbenchScope): readonly StudioComposerModeOption[] {
  if (scope === 'clip') return STUDIO_COMPOSER_MODES;
  if (scope === 'stage') {
    return STUDIO_COMPOSER_MODES.filter(
      (mode) => mode.id === 'image-gen' || mode.id === 'video-gen',
    );
  }
  // home + canvas: generation modes only — no clip packaging / rough-cut capsules
  return STUDIO_COMPOSER_MODES.filter(
    (mode) => mode.id === 'image-gen' || mode.id === 'video-gen' || mode.id === 'video-edit',
  );
}

export interface ComposerEditingSkillChip {
  readonly sceneId: MiniMaxEditingSceneItem['id'];
  readonly sceneLabel: string;
  readonly skillHint: string;
  readonly groupId?: string;
  readonly groupName: string;
}

export interface ComposerMaterialChip {
  readonly label: string;
  readonly groupId?: string;
}

export interface ComposerTimelineQuoteChip {
  readonly clipId: string;
  readonly clipTitle: string;
  readonly timeRangeSec: readonly [number, number];
  readonly formattedRange: string;
  readonly groupName: string;
}

export interface ComposerCreationSlotChip {
  readonly creationId: string;
  readonly mediaType: 'video' | 'image' | 'audio' | 'subtitle' | 'group';
  readonly label: string;
  readonly timeRangeSec?: readonly [number, number];
  readonly groupName: string;
}

export interface ClipBridgeComposerState {
  readonly editingSkill: ComposerEditingSkillChip | null;
  readonly material: ComposerMaterialChip | null;
  readonly quotes: readonly ComposerTimelineQuoteChip[];
  readonly creationSlots: readonly ComposerCreationSlotChip[];
  readonly ghostPrompt: string | null;
  readonly tabMaterializeText: string | null;
}

export const EMPTY_CLIP_BRIDGE_COMPOSER_STATE: ClipBridgeComposerState = Object.freeze({
  editingSkill: null,
  material: null,
  quotes: [],
  creationSlots: [],
  ghostPrompt: null,
  tabMaterializeText: null,
});

export function formatClipTimecodeShort(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatQuoteChipRange(range: readonly [number, number]): string {
  return `${formatClipTimecodeShort(range[0])}..${formatClipTimecodeShort(range[1])}`;
}

function inferCreationMediaType(label: string): ComposerCreationSlotChip['mediaType'] {
  if (label.includes('图片')) return 'image';
  if (label.includes('音频')) return 'audio';
  if (label.includes('字幕')) return 'subtitle';
  if (label.includes('剪辑组')) return 'group';
  return 'video';
}

export function applyClipComposerDraft(
  prev: ClipBridgeComposerState,
  payload: ClipComposerDraftPayload,
): ClipBridgeComposerState {
  if (payload.kind === 'editing-skill') {
    const scene =
      MINIMAX_EDITING_SCENES.find((item) => item.id === payload.sceneId) ?? MINIMAX_EDITING_SCENES[0];
    return {
      ...prev,
      editingSkill: {
        sceneId: scene.id,
        sceneLabel: payload.sceneLabel || scene.label,
        skillHint: payload.skillHint || scene.skillHint,
        groupId: payload.groupId,
        groupName: payload.groupName,
      },
      material: payload.materialLabel
        ? {
            label: payload.materialLabel,
            groupId: payload.groupId,
          }
        : prev.material,
      ghostPrompt: payload.ghostPrompt || '帮我剪辑这组素材 按 Tab 键入',
      tabMaterializeText: '帮我剪辑这组素材',
    };
  }

  if (payload.kind === 'timeline-quote') {
    const quoteChip = payload.chips.find((c) => c.kind === 'clip-quote');
    const range: readonly [number, number] = quoteChip?.timeRangeSec ?? [
      payload.playheadSec,
      payload.playheadSec + 4,
    ];
    const rawClipTitle = quoteChip?.label
      ? quoteChip.label.replace(/\s*\[[^\]]*\]\s*$/, '').trim()
      : payload.materialLabel.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const clipId = payload.clipId || quoteChip?.clipId || `clip-${payload.timestamp}`;
    const nextQuote: ComposerTimelineQuoteChip = {
      clipId,
      clipTitle: rawClipTitle || '时间线片段',
      timeRangeSec: range,
      formattedRange: formatQuoteChipRange(range),
      groupName: payload.groupName,
    };
    const dedupedQuotes = [
      ...prev.quotes.filter((item) => item.clipId !== clipId),
      nextQuote,
    ];
    const strippedGhost = (payload.ghostPrompt || '').replace(/\s*按\s*Tab\s*键入\s*$/i, '').trim();
    return {
      ...prev,
      quotes: dedupedQuotes,
      ghostPrompt: payload.ghostPrompt || '调整或重塑这段时间线片段 按 Tab 键入',
      tabMaterializeText: payload.tabAcceptText || strippedGhost || '调整或重塑这段时间线片段',
    };
  }

  const creationChip = payload.chips.find((c) => c.kind === 'clip-creation');
  const creationId = payload.creationId || creationChip?.creationId || `slot-${payload.timestamp}`;
  const rawLabel = creationChip?.label
    ? creationChip.label.split('@')[0]?.trim() || creationChip.label
    : payload.materialLabel;
  const mediaType = inferCreationMediaType(rawLabel);
  const nextSlot: ComposerCreationSlotChip = {
    creationId,
    mediaType,
    label: rawLabel || '待生成片段',
    timeRangeSec: creationChip?.timeRangeSec,
    groupName: payload.groupName,
  };
  const dedupedSlots = [
    ...prev.creationSlots.filter((item) => item.creationId !== creationId),
    nextSlot,
  ];
  const strippedGhost = (payload.ghostPrompt || '').replace(/\s*按\s*Tab\s*键入\s*$/i, '').trim();
  return {
    ...prev,
    creationSlots: dedupedSlots,
    ghostPrompt: payload.ghostPrompt || '描述你想在此时间槽生成的画面并自动落轨 按 Tab 键入',
    tabMaterializeText: strippedGhost || payload.tabAcceptText || '在此待生成槽位生成电影感连续镜头',
  };
}

export function switchClipComposerScene(
  prev: ClipBridgeComposerState,
  sceneId: MiniMaxEditingSceneItem['id'],
): ClipBridgeComposerState {
  const scene = MINIMAX_EDITING_SCENES.find((item) => item.id === sceneId);
  if (!scene || !prev.editingSkill) return prev;
  return {
    ...prev,
    editingSkill: {
      ...prev.editingSkill,
      sceneId: scene.id,
      sceneLabel: scene.label,
      skillHint: scene.skillHint,
    },
  };
}

export function hasActiveClipBridgeChips(state: ClipBridgeComposerState): boolean {
  return Boolean(
    state.editingSkill ||
      state.material ||
      state.quotes.length > 0 ||
      state.creationSlots.length > 0,
  );
}

export function serializeEditorFocusAndBridgeContext(input: {
  editorFocus: OscEditorFocusPayload | null;
  bridgeState: ClipBridgeComposerState;
  composerModeId: StudioComposerModeId | null;
}): string {
  const blocks: string[] = [];
  const clipFocusActive =
    input.editorFocus?.availability === 'ready' &&
    input.editorFocus.capabilityId === 'plugin:clip-studio';

  // When clip studio is closed (editorFocus null) and not in an active clip focus,
  // do not keep injecting stale clip/composer context into the master agent.
  if (!clipFocusActive && !input.editorFocus) {
    if (input.composerModeId && !CLIP_ONLY_COMPOSER_MODE_IDS.has(input.composerModeId)) {
      const mode = STUDIO_COMPOSER_MODES.find((item) => item.id === input.composerModeId);
      if (mode) {
        blocks.push(`<composer_mode id="${mode.id}" label="${mode.label}" skill_hint="${mode.skillHint}" />`);
      }
    }
    return blocks.join('\n\n');
  }

  if (input.composerModeId) {
    const mode = STUDIO_COMPOSER_MODES.find((item) => item.id === input.composerModeId);
    if (mode) {
      blocks.push(`<composer_mode id="${mode.id}" label="${mode.label}" skill_hint="${mode.skillHint}" />`);
    }
  }

  const { bridgeState } = input;
  if (hasActiveClipBridgeChips(bridgeState) && (clipFocusActive || Boolean(input.editorFocus))) {
    const lines: string[] = ['<clip_composer_context>'];
    if (bridgeState.editingSkill) {
      lines.push(
        `  <editing_skill scene_id="${bridgeState.editingSkill.sceneId}" label="${bridgeState.editingSkill.sceneLabel}" group="${bridgeState.editingSkill.groupName}" skill_hint="${bridgeState.editingSkill.skillHint}" />`,
      );
    }
    if (bridgeState.material) {
      lines.push(`  <target_material label="${bridgeState.material.label}" />`);
    }
    for (const quote of bridgeState.quotes) {
      lines.push(
        `  <timeline_quote clip_id="${quote.clipId}" title="${quote.clipTitle}" range="${quote.formattedRange}" group="${quote.groupName}" />`,
      );
    }
    for (const slot of bridgeState.creationSlots) {
      const rangeAttr = slot.timeRangeSec ? ` range="${formatQuoteChipRange(slot.timeRangeSec)}"` : '';
      lines.push(
        `  <timeline_creation_slot creation_id="${slot.creationId}" media_type="${slot.mediaType}" group="${slot.groupName}"${rangeAttr} />`,
      );
    }
    lines.push('</clip_composer_context>');
    blocks.push(lines.join('\n'));
  }

  if (input.editorFocus && input.editorFocus.availability === 'ready') {
    const safeFocus = {
      capabilityId: input.editorFocus.capabilityId,
      target: input.editorFocus.target,
      draftRevision: input.editorFocus.draftRevision,
      selection: input.editorFocus.selection,
      availability: input.editorFocus.availability,
    };
    blocks.push(`<editor_focus>\n${JSON.stringify(safeFocus)}\n</editor_focus>`);
  }

  return blocks.join('\n\n');
}

export type TurnTodoStatus = 'pending' | 'in_progress' | 'done' | 'paused';

export interface TurnTodoTask {
  readonly id: string;
  readonly stepCode: string;
  readonly title: string;
  readonly status: TurnTodoStatus;
}

export const DEFAULT_AIGC_PIPELINE_STEPS: ReadonlyArray<{ stepCode: string; title: string }> = Object.freeze([
  { stepCode: 'STEP1', title: '剧本框架' },
  { stepCode: 'STEP2', title: '剧本分镜' },
  { stepCode: 'STEP3', title: '本集资产生成' },
  { stepCode: 'STEP4', title: '分镜产物组' },
  { stepCode: 'STEP5', title: '最终拼接' },
]);

function normalizeTodoStatus(raw: unknown): TurnTodoStatus {
  if (typeof raw !== 'string') return 'pending';
  const lower = raw.toLowerCase().trim();
  if (lower === 'done' || lower === 'completed' || lower === 'succeeded') return 'done';
  if (lower === 'in_progress' || lower === 'running' || lower === 'executing' || lower === 'active') return 'in_progress';
  if (lower === 'pause' || lower === 'paused' || lower === 'blocked' || lower === 'awaiting-approval') return 'paused';
  return 'pending';
}

export function extractTurnTodoTasks(input: {
  toolEvents?: readonly CanvasAgentToolEvent[];
  assistantText?: string;
  userText?: string;
  explicitTasks?: readonly TurnTodoTask[];
}): TurnTodoTask[] {
  if (input.explicitTasks?.length) return [...input.explicitTasks];

  for (let i = (input.toolEvents?.length ?? 0) - 1; i >= 0; i -= 1) {
    const ev = input.toolEvents![i];
    if (ev.toolName === 'todo_list' || ev.toolName === 'update_tasks') {
      const candidate = (ev.output ?? ev.input) as Record<string, unknown> | undefined;
      const rawList = Array.isArray(candidate?.tasks)
        ? candidate.tasks
        : Array.isArray(candidate?.todos)
          ? candidate.todos
          : Array.isArray(candidate?.items)
            ? candidate.items
            : null;
      if (rawList && rawList.length > 0) {
        return rawList.slice(0, 8).map((entry, idx) => {
          const rec = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
          const title = String(rec.title ?? rec.content ?? rec.label ?? `步骤 ${idx + 1}`).trim();
          const stepMatch = /^(STEP\s*\d+)\s*[:：·-]?\s*(.+)$/i.exec(title);
          return {
            id: String(rec.id ?? `todo-${idx + 1}`),
            stepCode: stepMatch ? stepMatch[1].replace(/\s+/g, '').toUpperCase() : `STEP${idx + 1}`,
            title: stepMatch ? stepMatch[2].trim() : title,
            status: normalizeTodoStatus(rec.status ?? rec.state),
          };
        });
      }
    }
  }

  const combinedText = `${input.userText ?? ''}\n${input.assistantText ?? ''}`;
  const mentionsPipeline = /STEP\s*[1-5]\s*[:：·]?\s*剧本|剧本框架.*剧本分镜|分镜产物组.*最终拼接/i.test(combinedText);
  const pipelineTools = (input.toolEvents ?? []).filter((ev) =>
    ['canvas_prepare_plan', 'canvas_open_plan', 'bible_upsert', 'clip_add_clip', 'clip_export_to_canvas'].includes(ev.toolName) ||
    (ev.toolName === 'canvas_command' &&
      typeof (ev.input as Record<string, unknown> | undefined)?.type === 'string' &&
      String((ev.input as Record<string, unknown>).type).startsWith('storyboard.table.')),
  );

  if (!mentionsPipeline && pipelineTools.length === 0) return [];

  let furthestDone = 0;
  let activeIndex = -1;
  for (const ev of input.toolEvents ?? []) {
    const cmdType =
      ev.toolName === 'canvas_command' && ev.input && typeof ev.input === 'object'
        ? String((ev.input as Record<string, unknown>).type ?? '')
        : '';
    const stage =
      ev.toolName === 'canvas_prepare_plan'
        ? 1
        : cmdType.startsWith('storyboard.table.') || ev.toolName === 'canvas_open_plan'
          ? 2
          : ev.toolName.startsWith('bible_')
            ? 3
            : cmdType === 'generation.submit' || cmdType === 'batch.generation.start'
              ? 4
              : ev.toolName.startsWith('clip_')
                ? 5
                : 0;
    if (stage > 0) {
      if (ev.status === 'executing') activeIndex = Math.max(activeIndex, stage - 1);
      else if (ev.status === 'succeeded') furthestDone = Math.max(furthestDone, stage);
    }
  }

  return DEFAULT_AIGC_PIPELINE_STEPS.map((step, idx) => {
    let status: TurnTodoStatus = 'pending';
    if (idx < furthestDone) status = 'done';
    else if (idx === activeIndex) status = 'in_progress';
    else if (furthestDone === 0 && idx === 0 && mentionsPipeline) status = 'in_progress';
    return {
      id: `pipeline-${step.stepCode}`,
      stepCode: step.stepCode,
      title: step.title,
      status,
    };
  });
}

export interface TurnSkillReferenceTrace {
  readonly skillIds: readonly string[];
  readonly referenceFiles: readonly string[];
}

export function extractTurnSkillAndReferenceTrace(input: {
  skillIds?: readonly string[];
  linkedReferences?: readonly string[];
  toolEvents?: readonly CanvasAgentToolEvent[];
}): TurnSkillReferenceTrace {
  const skills = new Set<string>(input.skillIds ?? []);
  const refs = new Set<string>(input.linkedReferences ?? []);

  for (const ev of input.toolEvents ?? []) {
    if (ev.toolName === 'prompting_vendor_card_get' && ev.input && typeof ev.input === 'object') {
      const modelId = (ev.input as Record<string, unknown>).modelId;
      if (typeof modelId === 'string' && modelId.trim()) {
        refs.add(`vendor-cards/${modelId.trim()}.md`);
      }
    }
    if (ev.output && typeof ev.output === 'object' && !Array.isArray(ev.output)) {
      const rec = ev.output as Record<string, unknown>;
      if (Array.isArray(rec.referencePaths)) {
        for (const p of rec.referencePaths) {
          if (typeof p === 'string' && p.trim()) refs.add(p.trim());
        }
      }
      if (Array.isArray(rec.loadedSkillIds)) {
        for (const s of rec.loadedSkillIds) {
          if (typeof s === 'string' && s.trim()) skills.add(s.trim());
        }
      }
    }
  }

  return {
    skillIds: [...skills],
    referenceFiles: [...refs],
  };
}

export interface TurnDeliverableQaSummary {
  readonly compositeScore: number;
  readonly threshold: number;
  readonly passed: boolean;
  readonly verdictLabel: string;
  readonly issues: readonly string[];
  readonly nextSteps: ReadonlyArray<{ index: number; text: string; recommended: boolean }>;
  readonly timelineClipRefs: ReadonlyArray<{ clipId: string; label: string }>;
}

export function extractTurnDeliverableQaSummary(input: {
  toolEvents?: readonly CanvasAgentToolEvent[];
  assistantText?: string;
  explicitQa?: TurnDeliverableQaSummary | null;
}): TurnDeliverableQaSummary | null {
  if (input.explicitQa) return input.explicitQa;

  let qaScore: number | null = null;
  const issues: string[] = [];
  const timelineClipRefs: Array<{ clipId: string; label: string }> = [];

  for (const ev of input.toolEvents ?? []) {
    if ((ev.toolName === 'qa_inspect' || ev.toolName === 'qa_get_report') && ev.output && typeof ev.output === 'object') {
      const out = ev.output as Record<string, unknown>;
      const report = (out.report && typeof out.report === 'object' ? out.report : out) as Record<string, unknown>;
      const summary = report.summary as Record<string, unknown> | undefined;
      const findings = Array.isArray(report.findings) ? report.findings : [];
      const errCount = typeof summary?.error === 'number' ? summary.error : 0;
      const warnCount = typeof summary?.warning === 'number' ? summary.warning : 0;
      qaScore = Math.max(0.28, Math.min(0.96, Number((0.92 - errCount * 0.28 - warnCount * 0.08).toFixed(2))));
      for (const f of findings.slice(0, 4)) {
        if (f && typeof f === 'object' && typeof (f as Record<string, unknown>).message === 'string') {
          issues.push(String((f as Record<string, unknown>).message));
        }
      }
    }

    if (ev.toolName.startsWith('clip_') && ev.output && typeof ev.output === 'object') {
      const out = ev.output as Record<string, unknown>;
      if (typeof out.clipId === 'string' && out.clipId.trim()) {
        timelineClipRefs.push({
          clipId: out.clipId.trim(),
          label: typeof out.title === 'string' && out.title.trim() ? out.title.trim() : `片段 ${out.clipId.slice(0, 8)}`,
        });
      }
    }
  }

  const text = input.assistantText ?? '';
  const scoreMatch = /(?:质检(?:得分|评分|综合分)|compositeScore|审美评分)\s*[:：=]?\s*(0\.\d{2}|1\.00)/i.exec(text);
  if (scoreMatch && qaScore === null) {
    qaScore = Number(scoreMatch[1]);
  }

  const nextSteps: Array<{ index: number; text: string; recommended: boolean }> = [];
  const rawLines = text.split(/\r?\n/);
  let section: 'none' | 'issues' | 'next' = 'none';
  const textIssues: string[] = [];

  for (const rawLine of rawLines) {
    const line = rawLine.replace(/^[#>*\s]+/, '').replace(/\*+$/g, '').trim();
    if (!line) {
      if (section !== 'none') section = 'none';
      continue;
    }
    if (/^(?:接下来|下一步建议|后续选项)\s*[:：]?$/i.test(line)) {
      section = 'next';
      continue;
    }
    if (/^(?:问题项|待修复项)\s*[:：]?$/i.test(line)) {
      section = 'issues';
      continue;
    }
    if (section === 'next') {
      const numMatch = /^(\d+)[.、)）]\s*(.+)$/.exec(rawLine.trim());
      if (numMatch) {
        const cleaned = numMatch[2].trim();
        nextSteps.push({
          index: nextSteps.length + 1,
          text: cleaned,
          recommended: nextSteps.length === 0 || /推荐/.test(cleaned),
        });
      }
    } else if (section === 'issues') {
      const bulletMatch = /^[-*•\d.、]+\s*(.+)$/.exec(rawLine.trim());
      if (bulletMatch && bulletMatch[1].trim()) {
        textIssues.push(bulletMatch[1].trim());
      }
    }
  }

  if (issues.length === 0 && textIssues.length > 0) {
    issues.push(...textIssues);
  }

  if (qaScore === null && issues.length === 0 && nextSteps.length === 0 && timelineClipRefs.length === 0) {
    return null;
  }

  const resolvedScore = qaScore ?? (issues.length === 0 ? 0.84 : 0.62);
  const threshold = 0.68;
  const passed = resolvedScore >= threshold;

  if (nextSteps.length === 0 && qaScore !== null) {
    if (passed) {
      nextSteps.push(
        { index: 1, text: '（推荐）通过门禁并送入剪辑台顺片合成', recommended: true },
        { index: 2, text: '对局部细节执行微调增强', recommended: false },
      );
    } else {
      nextSteps.push(
        { index: 1, text: '（推荐）针对低于 0.68 阈值的问题项执行定向重绘修复', recommended: true },
        { index: 2, text: '打开质检报告逐镜修订分镜表提示词', recommended: false },
      );
    }
  }

  return {
    compositeScore: resolvedScore,
    threshold,
    passed,
    verdictLabel: passed ? `质检通过 (${resolvedScore.toFixed(2)} ≥ 0.68)` : `待修复 (${resolvedScore.toFixed(2)} < 0.68)`,
    issues: issues.slice(0, 5),
    nextSteps: nextSteps.slice(0, 4),
    timelineClipRefs: timelineClipRefs.slice(0, 6),
  };
}
