import type { VendorCardDefinition } from './types';

export const VENDOR_CARD_SAMPLES: VendorCardDefinition[] = [
  {
    id: 'doubao-seedance-2-5-260628',
    vendor: 'doubao',
    modality: 'video',
    aliases: ['seedance', 'seedance-2.5', '豆包视频'],
    structure: [
      { id: 'subject', title: '主体与动作', description: '一句话主体 + 可见动作，避免抽象形容词堆叠。', required: true },
      { id: 'camera', title: '镜头语言', description: '景别、机位、运镜（推/拉/摇/移）各一句。' },
      { id: 'environment', title: '场景与时间', description: '地点、光照、天气、时代感。' },
      { id: 'style', title: '风格约束', description: '写实/动漫/广告质感；避免与主体冲突的风格词。' },
    ],
    qc_checklist: [
      { id: 'duration-fit', label: '时长与分辨率匹配模型上限' },
      { id: 'ratio', label: '画幅比例在支持列表内' },
      { id: 'no-text', label: '避免要求画面内可读文字（除非模型支持）' },
      { id: 'motion-safe', label: '动作幅度与时长一致，避免过快变焦' },
    ],
    params: [
      { key: 'aspectRatio', label: '画幅', required: true },
      { key: 'resolution', label: '分辨率' },
      { key: 'duration', label: '时长（秒）', required: true },
    ],
  },
  {
    id: 'wan-v2.6-image',
    vendor: 'wan',
    modality: 'image',
    aliases: ['wan', 'wanxiang', '通义万相'],
    structure: [
      { id: 'scene', title: '画面主体', description: '主体 + 姿态 + 关键道具。', required: true },
      { id: 'composition', title: '构图', description: '前景/中景/背景层次与视线引导。' },
      { id: 'lighting', title: '光线', description: '主光方向、色温、对比度。' },
      { id: 'negative', title: '负向约束', description: '用短句排除常见瑕疵（多余肢体、水印等）。' },
    ],
    qc_checklist: [
      { id: 'refs', label: '参考图数量与格式符合渠道模板' },
      { id: 'size', label: '像素尺寸落在预设档位' },
      { id: 'cn-en', label: '中英混排时主体描述保持一种主语言' },
    ],
    params: [
      { key: 'size', label: '输出尺寸', required: true },
      { key: 'n', label: '出图张数' },
      { key: 'seed', label: '随机种子（可选）' },
    ],
  },
  {
    id: 'generic-t2i',
    vendor: 'generic',
    modality: 'image',
    aliases: ['t2i', 'text-to-image', '文生图通用'],
    structure: [
      { id: 'prompt-core', title: '核心描述', description: '谁/做什么/在哪，一句完整句。', required: true },
      { id: 'details', title: '细节层', description: '材质、颜色、氛围，用逗号短语。' },
      { id: 'style-ref', title: '风格参考', description: '艺术家/媒介/渲染器（可选）。' },
    ],
    qc_checklist: [
      { id: 'length', label: '提示词长度适中（避免超长噪声）' },
      { id: 'conflict', label: '无互斥风格词（如“扁平”+“重度写实”）' },
      { id: 'safety', label: '无违规或真人肖像未授权描述' },
    ],
    params: [
      { key: 'prompt', label: '正向提示', required: true },
      { key: 'negativePrompt', label: '负向提示' },
      { key: 'steps', label: '采样步数' },
      { key: 'guidance', label: '引导系数' },
    ],
  },
];