import { listBundledVendorCardsSync, type VendorCardDetail } from '@/commands/skillsFs';
import type {
  VendorCardDefinition,
  VendorCardModality,
  VendorCardParamHint,
  VendorCardQcItem,
  VendorCardStructureSection,
} from './types';
import { VENDOR_CARD_SAMPLES } from './sampleCards';

const VENDOR_ALIASES_BY_ID: Readonly<Record<string, readonly string[]>> = {
  seedance: ['seedance', 'doubao-seedance', 'dreamina-seedance', 'seedance-2.0', 'seedance-2.5', '即梦视频', '豆包视频'],
  seedream: ['seedream', 'doubao-seedream', 'jimeng', '即梦', '即梦生图', '豆包生图'],
  'kling-omni': ['kling', 'kling-omni', 'kling-v1', 'kling-v2', '可灵'],
  wan: ['wan', 'wanxiang', 'wan-2.1', 'wan-2.6', 'wan3.0-video', '通义万相'],
  veo: ['veo', 'veo-2', 'veo-3', 'google-veo'],
  banana: ['banana', 'nano-banana', 'fal-ai/nano-banana', 'gemini-banana', 'gemini-nano-banana', 'gemini-image', 'imagen',
    'gemini-2.5-flash-image', 'gemini-3-pro-image', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image'],
  'gpt-image': ['gpt-image', 'gpt-image-1', 'gpt-image-2', 'dall-e', 'dall-e-3', 'openai-image'],
  midjourney: ['midjourney', 'mj', 'mj-v6', 'mj-v7', 'niji'],
  minimax: ['hailuo', 'minimax-hailuo', 'minimax-h3-max', 'minimax-video', '海螺'],
  'minimax-image': ['minimax-image', 'minimax-h3-image', 'image-01', 'minimax-t2i', '海螺生图'],
  seedaudio: ['seedaudio', 'seed-audio', 'doubao-audio', 'seed-tts', '豆包语音', '豆包音效'],
  moss: ['moss', 'moss-tts', 'moss-audio'],
  'official-music': ['official-music', 'suno', 'udio', 'music-gen', '配乐生成'],
  'image-search': ['image-search', 'reference-search', 'unsplash', 'pexels', '搜图', '参考图检索'],
};

export function stripVendorFrontmatter(markdown: string): string {
  return markdown.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
}

function normalizeModality(raw: string): VendorCardModality {
  const clean = raw.trim().toLowerCase().split('.')[0];
  if (clean === 'video') return 'video';
  if (clean === 'audio' || clean === 'music' || clean === 'tts' || clean === 'speech' || clean === 'sound') {
    return 'audio';
  }
  if (clean === 'multimodal' || clean === 'omni') return 'multimodal';
  return 'image';
}

function defaultParamsForModality(modality: VendorCardModality): VendorCardParamHint[] {
  if (modality === 'video') {
    return [
      { key: 'aspectRatio', label: '画幅比例', required: true },
      { key: 'duration', label: '时长（秒）', required: true },
      { key: 'resolution', label: '分辨率' },
    ];
  }
  if (modality === 'audio') {
    return [
      { key: 'prompt', label: '音频/朗读文本或描述', required: true },
      { key: 'duration', label: '目标时长（秒）' },
      { key: 'voice', label: '音色或风格锚点' },
    ];
  }
  return [
    { key: 'aspectRatio', label: '画幅比例', required: true },
    { key: 'size', label: '输出尺寸' },
    { key: 'referenceImages', label: '参考图列表' },
  ];
}

function defaultQcForModality(modality: VendorCardModality): VendorCardQcItem[] {
  if (modality === 'video') {
    return [
      { id: 'motion-continuity', label: '按秒拆解连续动作与运镜，避免瞬移或镜头过载' },
      { id: 'asset-lock', label: '严格锁定出场主体外观与场景空间一致性' },
    ];
  }
  if (modality === 'audio') {
    return [
      { id: 'clean-script', label: '朗读正文严禁混入角色名冒号、舞台括号说明或镜头标记' },
      { id: 'rhythm-fit', label: '语速、停顿与情绪基调匹配目标时长' },
    ];
  }
  return [
    { id: 'subject-clarity', label: '明确主体、构图景别、光影材质与风格锚点' },
    { id: 'artifact-guard', label: '排除水印、多余文字与画面结构畸变' },
  ];
}

function parseBundledVendorMarkdown(detail: Omit<VendorCardDetail, 'sha256'>): VendorCardDefinition {
  const modality = normalizeModality(detail.modality);
  const body = stripVendorFrontmatter(detail.content);
  const lines = body.split('\n');

  const rawSections: Array<{ title: string; bullets: string[]; prose: string[] }> = [];
  let current: { title: string; bullets: string[]; prose: string[] } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('```')) continue;
    const heading = /^#{2,3}\s+(.+)$/.exec(line);
    if (heading) {
      current = { title: heading[1].trim(), bullets: [], prose: [] };
      rawSections.push(current);
      continue;
    }
    if (/^#\s+/.test(line)) continue;
    if (!current) {
      current = { title: detail.title || detail.vendorId, bullets: [], prose: [] };
      rawSections.push(current);
    }
    const bullet = /^(?:[-*+]|\d+\.)\s+(.+)$/.exec(line);
    if (bullet) {
      current.bullets.push(bullet[1].replace(/\*\*/g, '').trim());
    } else if (!line.startsWith('|')) {
      current.prose.push(line.replace(/\*\*/g, '').trim());
    }
  }

  const structure: VendorCardStructureSection[] = [];
  const qcChecklist: VendorCardQcItem[] = [];
  const params: VendorCardParamHint[] = [];

  for (const sec of rawSections) {
    const isQc = /禁忌|红线|检查|质检|注意|限制|禁止|避坑|qc|checklist/i.test(sec.title);
    const isParams = /参数|规格|画幅|尺寸|分辨率|时长档位|params|spec/i.test(sec.title);

    if (isQc && sec.bullets.length > 0) {
      sec.bullets.slice(0, 6).forEach((b, idx) => {
        qcChecklist.push({
          id: `${detail.vendorId}-qc-${qcChecklist.length + idx + 1}`,
          label: b.slice(0, 140),
        });
      });
      continue;
    }

    if (isParams && sec.bullets.length > 0) {
      sec.bullets.slice(0, 6).forEach((b, idx) => {
        const kv = /^([A-Za-z0-9_-]+|[一-龥A-Za-z0-9_-]{1,16})\s*[：:]\s*(.+)$/.exec(b);
        params.push({
          key: kv ? kv[1].trim() : `param_${params.length + idx + 1}`,
          label: kv ? kv[2].trim().slice(0, 80) : b.slice(0, 80),
          required: idx === 0,
        });
      });
      continue;
    }

    const summary = [...sec.prose, ...sec.bullets].filter(Boolean).join('；').slice(0, 180);
    if (summary) {
      structure.push({
        id: `${detail.vendorId}-sec-${structure.length + 1}`,
        title: sec.title,
        description: summary,
        required: structure.length === 0,
      });
    }
  }

  if (structure.length === 0) {
    structure.push({
      id: `${detail.vendorId}-core`,
      title: detail.title || detail.vendor,
      description: body.slice(0, 180) || `${detail.vendor} 提示词结构规范`,
      required: true,
    });
  }

  const aliases = Array.from(
    new Set([
      detail.vendorId,
      detail.vendor,
      detail.provider,
      detail.backend,
      ...(VENDOR_ALIASES_BY_ID[detail.vendorId] ?? []),
    ].filter(Boolean)),
  );

  return {
    id: detail.vendorId,
    vendor: detail.vendor || detail.vendorId,
    modality,
    title: detail.title,
    provider: detail.provider,
    backend: detail.backend,
    status: detail.status,
    markdown: detail.content,
    aliases,
    structure,
    qc_checklist: qcChecklist.length > 0 ? qcChecklist : defaultQcForModality(modality),
    params: params.length > 0 ? params : defaultParamsForModality(modality),
  };
}

function buildCatalog(): { list: VendorCardDefinition[]; byId: Map<string, VendorCardDefinition> } {
  const bundledDetails = listBundledVendorCardsSync();
  const bundledCards = bundledDetails.map(parseBundledVendorMarkdown);
  const bundledById = new Map(bundledCards.map((c) => [c.id, c]));

  const sampleCards: VendorCardDefinition[] = VENDOR_CARD_SAMPLES.map((sample) => {
    const linkedBundled =
      sample.id.includes('seedance') ? bundledById.get('seedance')
      : sample.vendor === 'wan' ? bundledById.get('wan')
      : undefined;
    return linkedBundled?.markdown
      ? { ...sample, markdown: linkedBundled.markdown }
      : sample;
  });

  const byId = new Map<string, VendorCardDefinition>();
  for (const sample of sampleCards) {
    byId.set(sample.id, sample);
  }
  for (const card of bundledCards) {
    if (!byId.has(card.id)) {
      byId.set(card.id, card);
    }
  }

  return { list: Array.from(byId.values()), byId };
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_.]+/g, '-');
}

export function listVendorCards(): VendorCardDefinition[] {
  return buildCatalog().list;
}

export function getVendorCard(modelId: string): VendorCardDefinition | undefined {
  if (!modelId?.trim()) return undefined;
  const { list, byId } = buildCatalog();
  const normalized = normalizeKey(modelId);

  const direct = byId.get(modelId.trim()) ?? byId.get(normalized === 'minimax-h3' ? 'minimax' : normalized);
  if (direct) return direct;

  let best: VendorCardDefinition | undefined;
  let bestScore = 0;
  for (const card of list) {
    const candidates = (VENDOR_ALIASES_BY_ID[card.id] ?? [card.id, ...(card.aliases ?? [])]).map(normalizeKey);
    for (const candidate of candidates) {
      if (!candidate || candidate.length <= bestScore || (normalized !== candidate && !normalized.startsWith(`${candidate}-`))) continue;
      bestScore = candidate.length;
      best = card;
    }
  }
  return best;
}
