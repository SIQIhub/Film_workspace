export interface ClipEditingPreset {
  id: string;
  label: string;
  skillHint: string;
  vendor: 'minimax';
  promptStarter: string;
}

export interface SpokenCutPackagingBranch {
  id: string;
  label: string;
  skillHint: string;
  presetIds: readonly string[];
  promptStarter: string;
}

/** 7 MiniMax video-editing scenario presets (openreel-video-integration.md §MiniMax 7 presets). */
export const MINIMAX_CLIP_PRESETS: readonly ClipEditingPreset[] = Object.freeze([
  {
    id: 'default',
    label: '默认模式',
    skillHint: 'video-cut-craft',
    vendor: 'minimax',
    promptStarter: '读取当前剪辑工程，按默认叙事节奏检查并整理主轨时间线片段。',
  },
  {
    id: 'ads',
    label: '产品广告',
    skillHint: 'video-cut-craft',
    vendor: 'minimax',
    promptStarter: '按产品广告节奏（前 3 秒钩子 + 卖点卡点 + 收尾收束）修剪并编排时间线片段。',
  },
  {
    id: 'education',
    label: '教育解说',
    skillHint: 'spoken-video-cut-packaging',
    vendor: 'minimax',
    promptStarter: '按教育解说结构梳理段落边界、句读切点与重点画面衔接。',
  },
  {
    id: 'motion-graphics',
    label: 'MG 动画',
    skillHint: 'video-cut-craft',
    vendor: 'minimax',
    promptStarter: '按 MG 动画节奏对齐各片段时长与紧凑切点。',
  },
  {
    id: 'lyric-video',
    label: '歌词视频',
    skillHint: 'video-cut-craft',
    vendor: 'minimax',
    promptStarter: '按歌词乐句节拍对齐时间线各片段的起点与时长。',
  },
  {
    id: 'montage',
    label: '素材混剪',
    skillHint: 'video-cut-craft',
    vendor: 'minimax',
    promptStarter: '将多段分镜视频素材按情绪递进混剪到主轨，并生成导出回画布的 descriptor。',
  },
  {
    id: 'short-form',
    label: '长转短',
    skillHint: 'spoken-video-cut-packaging',
    vendor: 'minimax',
    promptStarter: '从当前时间线提炼高信息密度片段，修剪压缩为短片节奏。',
  },
]);

export const SPOKEN_CUT_PACKAGING_BRANCH: SpokenCutPackagingBranch = Object.freeze({
  id: 'spoken-cut-packaging',
  label: '口播切片包装',
  skillHint: 'spoken-video-cut-packaging',
  presetIds: ['education', 'short-form'],
  promptStarter: '按口播三模式（只剪 / 只包装 / 先剪后包）整理时间线句读切点并输出导出 descriptor。',
});

export interface ClipBridgePromptPreset {
  id: 'clip-bridge-prompt';
  label: string;
  skillHint: 'video-cut-craft';
  promptStarter: string;
}

export const CLIP_BRIDGE_PROMPT_PRESET: ClipBridgePromptPreset = Object.freeze({
  id: 'clip-bridge-prompt',
  label: '前后镜头桥接',
  skillHint: 'video-cut-craft',
  promptStarter: '读取当前时间线相邻两个片段或指定前后镜头证据，按前后镜头桥接契约仅输出过渡视频 YAML（含 prompt_zh、duration_sec、transition、continuity、risks），不自动提交付费生成或直接修改时间线。',
});

export function listMiniMaxClipPresets(): readonly ClipEditingPreset[] {
  return MINIMAX_CLIP_PRESETS;
}

export function getClipPresetById(id: string): ClipEditingPreset | undefined {
  return MINIMAX_CLIP_PRESETS.find((preset) => preset.id === id);
}
