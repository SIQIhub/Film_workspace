import creativeCatalog from '../../canvas/application/imageCreativeCatalog.json';
import { resolveBundledCover } from '../../canvas/application/imageData';
import { SUB_TAB_TAGS } from '../../canvas/siqi/canvas-tool-presentation';
import styleMetadata from '../../canvas/siqi/style-tools.json';
import { CANVAS_BUILTIN_PRESETS } from '../../canvas/siqi/video/video-presets';
import videoCatalog from '../../canvas/siqi/video/video-tools.json';
import { type MaterialEntry, type MaterialScope } from './materials';

function summarizePromptClause(prompt: string): string {
  const first = prompt.split(/[，,。；;\n]/)[0]?.trim() ?? '';
  return first.slice(0, 48);
}

const STORYBOARD_SCRIPT_VISUAL_STYLES: ReadonlyArray<{
  key: string;
  name: string;
  coverKey: string;
  subCategory: string;
  badge: string;
  description: string;
  prompt: string;
}> = [
  {
    key: 'ancient-realistic',
    name: '古代写实',
    coverKey: 'period_idol',
    subCategory: 'period',
    badge: '写实',
    description: '古装写实影视质感，考究服化道与自然光影层次',
    prompt: '画面风格设定：古代写实。东方古典写实影视摄影质感，考究古代建筑与服饰织物肌理，自然主义柔和侧逆光，层次丰富的暗部细节与细腻胶片颗粒，保持全片统一色调、光影质感、构图语言与角色一致性。',
  },
  {
    key: 'modern-realistic',
    name: '现代写实',
    coverKey: 'cn_urban',
    subCategory: 'city',
    badge: '写实',
    description: '当代都市写实影像，真实生活空间与自然肤质',
    prompt: '画面风格设定：现代写实。当代都市电影级写实摄影，真实建筑空间与自然肤质纹理，克制高级的冷暖光影对比，浅景深镜头语言，保持全片统一色调、光影质感、构图语言与角色一致性。',
  },
  {
    key: 'era-realistic',
    name: '年代写实',
    coverKey: 'retro_narrative',
    subCategory: 'decade',
    badge: '年代',
    description: '复古年代胶片叙事，温润颗粒与质朴生活气息',
    prompt: '画面风格设定：年代写实。35mm复古胶片电影质感，暖棕怀旧低饱和色盘，自然漫射光与实用光源结合，温润胶片颗粒与空气浮尘感，保持全片统一色调、光影质感、构图语言与角色一致性。',
  },
  {
    key: 'classic-hk',
    name: '经典港风',
    coverKey: 'hk_retro',
    subCategory: 'decade',
    badge: '港风',
    description: '90年代香港电影霓虹冷暖对冲与戏剧张力',
    prompt: '画面风格设定：经典港风。90年代香港胶片电影美学，冷青与霓虹暖橘强对冲色调，高反差侧逆硬光，浓郁街头烟火气与戏剧张力，保持全片统一色调、光影质感、构图语言与角色一致性。',
  },
  {
    key: 'sweet-manga',
    name: '甜宠漫画',
    coverKey: 'urban_romance',
    subCategory: 'animation',
    badge: '漫感',
    description: '清新明快韩漫与国漫甜宠画风，柔和通透光感',
    prompt: '画面风格设定：甜宠漫画。精致唯美现代少女漫与韩漫插画风格，细腻干净的线稿，清透暖调配色，柔光散景与心动氛围光效，人物五官精致统一，保持全片画风一致。',
  },
  {
    key: 'hand-drawn',
    name: '手绘插画',
    coverKey: 'shanghai_animation',
    subCategory: 'drawing',
    badge: '手绘',
    description: '温暖手绘笔触与纸张肌理，富有叙事表现力',
    prompt: '画面风格设定：手绘插画。艺术手绘插画与二维动画质感，清晰灵动的笔触线条，水彩与矿物色粉层次晕染，可见温暖纸张纹理，构图富于叙事感，保持全片画风一致。',
  },
  {
    key: 'clay-style',
    name: '粘土风格',
    coverKey: 'claymation',
    subCategory: 'animation',
    badge: '定格',
    description: '手工黏土定格微缩质感，柔和棚拍微距光影',
    prompt: '画面风格设定：粘土风格。传统手工黏土定格动画质感，微距镜头浅景深，实体黏土塑形微肌理与微缩模型场景，柔和温润棚拍三点布光，保持全片材质与比例一致。',
  },
  {
    key: '3d-game',
    name: '3D游戏',
    coverKey: 'western_fantasy',
    subCategory: 'animation',
    badge: '3D',
    description: '次世代实时3D引擎渲染，细腻材质与体积光效',
    prompt: '画面风格设定：3D游戏。次世代3D游戏引擎高品质渲染，精细PBR材质，风格化立体角色建模，电影级体积光束与全局光照，保持全片模型比例与渲染质感一致。',
  },
  {
    key: 'voxel-world',
    name: '方块世界',
    coverKey: 'minimal_illustration',
    subCategory: 'animation',
    badge: '体素',
    description: '立体体素积木世界，鲜明色彩与全局光照质感',
    prompt: '画面风格设定：方块世界。三维体素（Voxel）方块积木美学，角色、建筑与自然景观由规整立体像素方块构成，清脆硬边体块搭配柔和全局光照与反射，保持全片体素尺度一致。',
  },
  {
    key: 'game-cg',
    name: '游戏CG',
    coverKey: 'game_concept',
    subCategory: 'drawing',
    badge: 'CG',
    description: '3A级史诗游戏CG宣传片画质，高反差电影光影',
    prompt: '画面风格设定：游戏CG。3A级史诗游戏CG电影渲染画质，超精细毛发皮肤与金属织物PBR纹理，戏剧性高反差伦勃朗布光与大气粒子光效，保持全片电影级CG质感一致。',
  },
];

export const MOTION_GRAPHIC_STYLES: ReadonlyArray<{
  id: string;
  label: string;
  bg: string;
  accent: string;
  grid: string;
  coverKey: string;
  guidance: string;
}> = [
  { id: 'flat-vector', label: '扁平矢量', bg: '#1e242b', accent: '#f7b801', grid: '#313a45', coverKey: 'sixties_poster', guidance: 'SVG/Path2D 几何图形、父子 transform、错峰弹性入场、元素擦除转场' },
  { id: 'line-art', label: '线条动画', bg: '#141416', accent: '#ffffff', grid: '#2a2a2e', coverKey: 'minimal_illustration', guidance: 'SVG 描边路径描绘、圆头等宽线、连续首尾衔接的极简动态线稿' },
  { id: 'isometric', label: '等轴 2.5D', bg: '#162133', accent: '#4ea8de', grid: '#243854', coverKey: 'hard_scifi', guidance: '等轴坐标投影、三个明暗面、深度排序、整组平移与分层浮现' },
  { id: '3d-render', label: '3D 渲染质感', bg: '#1f1a30', accent: '#a78bfa', grid: '#342c52', coverKey: 'claymation', guidance: '三维透视光影、体积高光、柔和景深与物理级运动缓动' },
  { id: 'cel-boil', label: '逐帧手绘 / 线条沸腾', bg: '#2c221e', accent: '#ff8a5b', grid: '#4a3730', coverKey: 'shanghai_animation', guidance: '按 2-3 帧量化时间、微差手绘线稿沸腾抖动、有限 smear 帧与纸纹质感' },
  { id: 'collage', label: '拼贴剪贴', bg: '#2b2420', accent: '#f472b6', grid: '#453a34', coverKey: 'vintage_industrial', guidance: '剪影白边、分部件定格旋转、半调网点纹理与杂志剪贴排版' },
  { id: 'liquid', label: '液态流动', bg: '#0d2229', accent: '#38bdf8', grid: '#173a47', coverKey: 'biopunk', guidance: '玻璃/胶体液态形变、有机融合渐变与流体波纹动效' },
  { id: 'morph', label: '形变动画', bg: '#132628', accent: '#00c1cd', grid: '#1f3f42', coverKey: 'dali_surreal', guidance: '同点数路径插值、中介圆/胶囊过渡、流畅的挤压与拉伸变形' },
  { id: 'bauhaus', label: '几何构成 / 包豪斯', bg: '#1c1c1c', accent: '#ef4444', grid: '#333333', coverKey: 'atompunk', guidance: '严谨网格、红黄蓝有限色板、锚点精准旋转、机械节拍驱动' },
  { id: 'synthwave', label: 'Synthwave / VHS', bg: '#1a0b2e', accent: '#ff007f', grid: '#381863', coverKey: 'retro_film', guidance: '霓虹落日透视网格、Bloom 发光、CRT 扫描线与 RGB 色差' },
  { id: 'aurora-glass', label: '弥散渐变 / 玻璃拟态', bg: '#19192b', accent: '#60a5fa', grid: '#2c2c4a', coverKey: 'healing_life', guidance: '柔和弥散极光背景、半透明毛玻璃卡片、细腻高光边框与漂浮层次' },
  { id: 'hanazi', label: '综艺花字', bg: '#2a1622', accent: '#facc15', grid: '#452437', coverKey: 'hk_retro', guidance: '粗体中文多层描边与立体投影、逐字错峰弹跳、情绪贴纸符号' },
  { id: 'paperclip', label: '粗描边贴纸科普', bg: '#23281e', accent: '#a3e635', grid: '#394231', coverKey: 'high_key_absurd', guidance: '粗黑描边白底贴纸、清晰信息图表、大画布镜头推拉与分步展开' },
  { id: 'pixel', label: '像素风', bg: '#141926', accent: '#22c55e', grid: '#242e45', coverKey: 'game_concept', guidance: '整数像素网格、image-rendering: pixelated、有限复古色板与 8-bit 帧节奏' },
  { id: 'hud', label: '赛博 HUD / FUI', bg: '#0c1220', accent: '#00f5d4', grid: '#162947', coverKey: 'neon_punk', guidance: '高精密科技仪表盘、雷达扫描、动态数据读数、瞄准锁定框与发光细线' },
];

const TEXT_NODE_PRESETS: ReadonlyArray<{
  key: string;
  name: string;
  description: string;
  prompt: string;
  tags: string[];
}> = [
  {
    key: 'content-analysis',
    name: '内容解析',
    description: '拆解输入素材的核心主题、叙事结构、人物关系与视听亮点',
    prompt: '请对当前文本或参考素材进行深度内容解析：1. 提炼核心主题与情绪钩子；2. 拆解起承转合的叙事节拍与冲突递进；3. 梳理关键角色关系与动机；4. 提取可转化为画面的核心视觉意象与镜头调度建议。',
    tags: ['文本', '解析'],
  },
  {
    key: 'style-extraction',
    name: '风格提取',
    description: '提炼参考内容的视觉美学、色彩光影、镜头语言与复用提示词',
    prompt: '请从参考内容中提取可直接复用的创作风格设定：涵盖美学流派、色彩冷暖与饱和度、布光反差与影调层次、摄影机焦段与构图特征、材质肌理表现，并浓缩为一段标准化风格提示词。',
    tags: ['文本', '风格'],
  },
  {
    key: 'spoken-script',
    name: '口播稿生成',
    description: '生成黄金前3秒完播钩子、自然口语化短视频口播文案',
    prompt: '请围绕当前主题创作高完播率短视频口播稿：包含黄金前3秒悬念或痛点开场钩子、层层递进的口语化短句正文、关键重音停顿与配画面提示，以及自然不生硬的结尾互动引导。',
    tags: ['文本', '口播'],
  },
  {
    key: 'screenplay-generation',
    name: '剧本生成',
    description: '按剧情梗概、角色设定与分场对白动作输出标准影视短剧剧本',
    prompt: '请围绕核心创意创作标准分场剧本：包含【剧情梗概】、【角色设定（年龄/外貌/性格/服化道）】及【正文场次】（标明内/外景、日/夜、场景环境、具象化动作细节、情绪转变与精炼对白），便于直接拆解分镜。',
    tags: ['文本', '剧本'],
  },
];

const styleTagLabelById = new Map(SUB_TAB_TAGS.style.map(item => [item.id, item.label]));
const motionTagLabelById = new Map(SUB_TAB_TAGS.motion.map(item => [item.id, item.label]));
const promptByStyleKey = new Map(creativeCatalog.styles.map(item => [item.id, item.prompt]));

export function builtInMaterials(): MaterialEntry[] {
  const entries: Omit<MaterialEntry, 'order'>[] = [];

  for (const row of styleMetadata) {
    const prompt = promptByStyleKey.get(row.labelEn) ?? row.label;
    const tagLabel = styleTagLabelById.get(row.tag);
    entries.push({
      id: `builtin:style:${row.labelEn}`,
      kind: 'style',
      name: row.label,
      description: summarizePromptClause(prompt),
      prompt,
      previewAsset: resolveBundledCover(row.labelEn, row.cover),
      scopes: ['image', 'storyboard'],
      subCategory: row.tag,
      legacyKey: row.labelEn,
      numericId: row.id,
      tags: tagLabel ? [tagLabel] : [row.tag],
      enabled: true,
      builtIn: true,
      source: { type: 'builtIn' },
    });
  }

  for (const item of STORYBOARD_SCRIPT_VISUAL_STYLES) {
    const tagLabel = styleTagLabelById.get(item.subCategory);
    entries.push({
      id: `builtin:style:${item.key}`,
      kind: 'style',
      name: item.name,
      description: item.description,
      prompt: item.prompt,
      previewAsset: resolveBundledCover(item.coverKey) || undefined,
      scopes: ['storyboard', 'image'],
      subCategory: item.subCategory,
      legacyKey: item.key,
      tags: [...new Set(['分镜脚本', item.badge, ...(tagLabel ? [tagLabel] : [])])],
      enabled: true,
      builtIn: true,
      source: { type: 'builtIn' },
    });
  }

  for (const ms of MOTION_GRAPHIC_STYLES) {
    entries.push({
      id: `builtin:style:mg-${ms.id}`,
      kind: 'style',
      name: ms.label,
      description: `${ms.guidance}（背景 ${ms.bg} · 强调 ${ms.accent} · 网格 ${ms.grid}）`,
      prompt: `MG 风格：${ms.label}。实现技法：${ms.guidance}。色彩规范：背景 ${ms.bg}，强调色 ${ms.accent}，辅助网格 ${ms.grid}。`,
      previewAsset: resolveBundledCover(ms.coverKey) || undefined,
      scopes: ['motion'],
      subCategory: 'motion',
      legacyKey: ms.id,
      tags: ['MG动效', ms.accent],
      enabled: true,
      builtIn: true,
      source: { type: 'builtIn' },
    });
  }

  for (const row of videoCatalog) {
    if (row.type === 'effect') {
      entries.push({
        id: `builtin:effect:${row.labelEn || String(row.id)}`,
        kind: 'effect',
        name: row.label,
        description: row.desc || undefined,
        prompt: row.prompt,
        previewAsset: row.cover || undefined,
        previewVideoAsset: row.mediaUrl || undefined,
        scopes: ['video'],
        subCategory: row.tag || undefined,
        legacyKey: row.labelEn || String(row.id),
        numericId: typeof row.id === 'number' ? row.id : undefined,
        tags: row.tag ? [row.tag] : ['特效'],
        enabled: true,
        builtIn: true,
        source: { type: 'builtIn' },
      });
    } else if (row.type === 'motion') {
      const tagLabel = motionTagLabelById.get(row.tag);
      entries.push({
        id: `builtin:cameraMotion:${row.labelEn || String(row.id)}`,
        kind: 'cameraMotion',
        name: row.label,
        description: row.desc || undefined,
        prompt: row.prompt,
        previewAsset: row.cover || undefined,
        previewVideoAsset: row.mediaUrl || undefined,
        scopes: ['video', 'storyboard'],
        subCategory: row.tag || undefined,
        legacyKey: row.labelEn || String(row.id),
        numericId: typeof row.id === 'number' ? row.id : undefined,
        tags: tagLabel ? [tagLabel] : row.tag ? [row.tag] : ['运镜'],
        enabled: true,
        builtIn: true,
        source: { type: 'builtIn' },
      });
    }
  }

  for (const preset of CANVAS_BUILTIN_PRESETS) {
    const scopes = preset.modes.filter(
      (mode): mode is Extract<typeof mode, MaterialScope> =>
        mode === 'image' || mode === 'video' || mode === 'text',
    );
    entries.push({
      id: `builtin:preset:${preset.id}`,
      kind: 'preset',
      name: preset.name,
      description: preset.description,
      prompt: preset.prompt,
      scopes: scopes.length > 0 ? scopes : ['text', 'image', 'video'],
      legacyKey: preset.id,
      tags: preset.modes.map(mode => (mode === 'image' ? '图片' : mode === 'video' ? '视频' : mode === 'text' ? '文本' : mode)),
      enabled: true,
      builtIn: true,
      source: { type: 'builtIn' },
    });
  }

  for (const preset of TEXT_NODE_PRESETS) {
    entries.push({
      id: `builtin:preset:text-${preset.key}`,
      kind: 'preset',
      name: preset.name,
      description: preset.description,
      prompt: preset.prompt,
      scopes: ['text'],
      legacyKey: preset.key,
      tags: [...preset.tags],
      enabled: true,
      builtIn: true,
      source: { type: 'builtIn' },
    });
  }

  return entries.map((entry, order) => ({ ...entry, order }));
}
