import type { ChannelProfileV2, ModelSpec } from '../domain/profile';
import type { CatalogEntry } from '../domain/modelCatalog';
import { suppliers, supplierProfile } from '../presets/suppliers';
import { openAiSolId, openAiSolResponsesModel, upgradeOfficialOpenAiSol, usesOfficialOpenAiChatTemplate } from '../presets/openai';
import { t } from 'i18next';

export function connectionTemplate(profile: ChannelProfileV2): ChannelProfileV2 | undefined {
  const connection = profile.connection;
  if (connection) {
    const supplier = suppliers.find(item => item.id === connection.vendor);
    if (supplier?.services.some(item => item.id === connection.service)) return supplierProfile(supplier, connection.service, connection.plan);
  }
  // Older connections keep their IDs, credentials and declarations; only infer the catalogue owner from the exact host.
  const host = new URL(profile.baseUrl).hostname;
  const matches = suppliers.flatMap(supplier => supplier.services.flatMap(service =>
    new URL(service.profile.baseUrl).hostname === host ? [supplierProfile(supplier, service.id)] : []));
  return matches.length === 1 ? matches[0] : undefined;
}
export function modelContractFor(profile: ChannelProfileV2, id: string, entry?: CatalogEntry): { profile: ChannelProfileV2; model: ModelSpec } | undefined {
  if (id === openAiSolId && usesOfficialOpenAiChatTemplate(profile)) {
    const current = upgradeOfficialOpenAiSol(profile);
    return { profile: current, model: current.models.find(model => model.id === id) ?? openAiSolResponsesModel(t('ui.channels.operation.chat', { defaultValue: 'Chat' }) || 'Chat') };
  }
  const source = connectionTemplate(profile) ?? profile;
  if (['local', 'custom'].includes(source.connection?.vendor ?? '')) {
    const configured = profile.models.find(model => model.id === id);
    if (configured) return { profile, model: configured };
  }
  const exact = source.models.find(model => model.id === id);
  if (exact) return { profile: source, model: exact };
  const description = `${id} ${entry?.modalities.join(' ') ?? ''}`;
  if (/embedding|embed-|rerank|moderation|transcrib|whisper|music|veo|imagen|decision|robotic|deep-research/i.test(description)) return;
  const nonChatOutput = entry?.modalities.some(type => /image|video|audio|speech|^model$|3d/i.test(type));
  const vendor = source.connection?.vendor;
  const service = source.connection?.service;
  const baseId = id.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const chat = (): ModelSpec | undefined => source.models.find(item => item.operations.includes('chat')) ?? (source.operations.chat
    ? { id, operations: ['chat'], params: [{ key: 'stream', label: '流式输出', type: 'boolean', default: false }] } : undefined);
  const image = () => source.models.find(item => item.operations.includes('image.generate'));
  let model: ModelSpec | undefined;
  if (vendor === 'openai') {
    if (openAiChatIds.has(baseId)) model = chat();
    else if (/^(?:gpt-image-(?:2(?:\.[56]-(?:sunburst|flare))?|1\.5|1-mini)|chatgpt-image-latest)$/.test(baseId)) model = image();
  } else if (vendor === 'google') {
    if (/^gemini-(?:4-(?:carbon|neon|hydrogen|argon)|3\.[5-8]-flash(?:-lite)?|3\.1-(?:flash-lite|pro-preview)|3-flash-preview|2\.5-(?:pro|flash(?:-lite)?)|flash-latest)$/.test(id)) model = chat();
    else if (id === 'gemini-nano-banana-2.1' || id === 'gemini-3-pro-image') model = source.models.find(item => item.id === 'gemini-3.1-flash-image');
  } else if (vendor === 'anthropic' && /^claude-(?:fable|mythos|opus|sonnet|haiku|[234])-/.test(id)) model = chat();
  else if (vendor?.startsWith('minimax') && /^(?:MiniMax-M3(?:\.1-Flash(?:-Preview)?)?|MiniMax-M2\.[57](?:-highspeed)?)$/.test(id)) model = chat();
  else if (vendor === 'ppio' && entry?.modalities.some(type => /^(chat|text|llm)$/i.test(type))) model = chat();
  else if (vendor === 'alibaba' && service === 'openai' && entry?.modalities.some(type => /^(chat|text)$/i.test(type))) model = chat();
  else if ((vendor === 'volcengine' && service === 'ark' || vendor === 'byteplus') && entry?.modalities.some(type => /^(chat|text|llm|vlm)$/i.test(type)) && !/image|seedance|seedream|video|tts|audio|3d/i.test(id)) model = chat();
  else if (vendor === 'grsai' && id === 'nano-banana-2.1') model = source.models.find(item => item.id === 'nano-banana-2');
  else if (vendor === 'local' || vendor === 'custom') {
    if (!nonChatOutput && !/image|video|audio|tts|3d|flux|diffusion/i.test(description)) model = chat();
  }
  return model ? { profile: source, model } : undefined;
}

// Endpoint support is documented per model; a gpt-* name alone does not imply Chat Completions.
const openAiChatIds = new Set(('gpt-6.2-astra gpt-6.2-sol gpt-6.1-sol gpt-6.1-terra gpt-6-astra gpt-6-sol gpt-6-luna gpt-6-cyber '
  + 'gpt-5.6-sol gpt-5.6-terra gpt-5.6-luna gpt-5.5 gpt-5.4 gpt-5.4-mini gpt-5.4-nano gpt-5.2 gpt-5.1 gpt-5 gpt-5-mini gpt-5-nano '
  + 'gpt-4.1 gpt-4.1-mini gpt-4o gpt-4o-mini o3 chat-latest').split(' '));

export const officialCatalogSources: Record<string, string[]> = {
  openai: ['https://developers.openai.com/api/docs/models/all.md', 'https://developers.openai.com/api/docs/deprecations.md'],
  google: ['https://aistudio.google.com/docs/deprecations.md'],
  anthropic: ['https://platform.claude.com/docs/en/about-claude/model-deprecations.md'],
  'minimax-china': ['https://platform.minimax.cn/docs/faq/models.md', 'https://platform.minimax.cn/docs/api-reference/image-generation-h3-generations.md'],
  'minimax-international': ['https://platform.minimax.io/docs/faq/models.md'],
  volcengine: ['https://docs.volcengine.com/docs/zh/ark/model-list.md', 'https://docs.volcengine.com/docs/zh/ark/model-deprecation-notice.md'],
  byteplus: ['https://docs.byteplus.com/en/docs/modelark/model-list', 'https://docs.byteplus.com/en/docs/modelark/model-deprecation-notice?redirect=1'],
  alibaba: ['https://www.alibabacloud.com/help/en/model-studio/models', 'https://www.alibabacloud.com/help/en/model-studio/model-depreciation'],
  ppio: ['https://ppio.com/docs/llms.txt', 'https://ppio.com/docs/announcement/announcement.md', 'https://ppio.com/docs/announcement/changelog-llm.md'],
  grsai: ['https://grsai.ai/zh/models'],
  vidu: ['https://platform.vidu.com/docs/overview/model-map.md', ...['text-to-video', 'image-to-video', 'start-end-to-video', 'reference-to-video']
    .map(page => `https://platform.vidu.com/docs/api-reference/video-models/vidu-q3/${page}.md`), 'https://platform.vidu.com/docs/api-reference/updates.md'],
};

// Prefer the published article/MD payload; navigation links are not model identifiers.
export function officialDocumentText(document: string): string {
  const markdown = /"MDContent":("(?:\\.|[^"\\])*")/.exec(document);
  if (markdown) { try { document = JSON.parse(markdown[1]) as string; } catch { /* Fall through to the visible article. */ } }
  document = document.replace(/\{% table %\}([\s\S]*?)\{% \/table %\}/g, (_, table: string) => table.split(/^\s*---\s*$/m)
    .map(row => `|${row.split('\n').filter(line => /^\s*\*/.test(line)).map(line => line.replace(/^\s*\*\s?/, '').trim()).join('|')}|`).join('\n'));
  let text = document.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, title: string) => `\n${'#'.repeat(Number(level))} ${title}\n`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  text = text.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, row: string) => `\n|${row.replace(/\r?\n/g, ' ').replace(/<\/(?:th|td)>/gi, '|')}\n`);
  text = /<(?:article|main)\b[^>]*>([\s\S]*?)<\/(?:article|main)>/i.exec(text)?.[1] ?? text;
  return text.replace(/<tr\b[^>]*>/gi, '\n|').replace(/<\/(?:th|td)>/gi, '|').replace(/<\/tr>/gi, '\n')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<\/(?:p|li|h\d|div)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot);/g, ' ').replace(/\\-/g, '-').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}
const modelIdPattern = /\b(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9][A-Za-z0-9._/+\-]*|(?:MiniMax|speech|image|music|doubao|dola|dreamina|seed|skylark|seedream|seedance|deepseek|qwen|wan|vidu|claude|gemini|gpt|chatgpt|chat|dall-e|sora|flux|glm|kimi|imagen|veo|text-embedding|omni-moderation|nano-banana|agnes|tts|whisper|babbage|davinci|codex|lyria|genie|antigravity)-[A-Za-z0-9][A-Za-z0-9._+\-]*|(?:qwen|wan)\d[\w.+-]*|M2-her|vidu(?:q[1-9]|[1-9])[A-Za-z0-9._-]*|o[134](?:-[A-Za-z0-9._-]+)?)/gi;
const datePattern = /20\d\d[-/.年]\d{1,2}[-/.月]\d{1,2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) \d{1,2},? 20\d\d/i;
function dateOf(value: string): string | undefined {
  if (/not sooner|不早于|最早/i.test(value)) return;
  const text = value.match(datePattern)?.[0];
  if (!text) return;
  const numeric = /^(20\d\d)[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(text);
  const date = numeric ? new Date(Date.UTC(Number(numeric[1]), Number(numeric[2]) - 1, Number(numeric[3]))) : new Date(`${text} UTC`);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined;
}

function idsIn(value: string): string[] {
  const code = [...value.matchAll(/`([^`]+)`/g)].map(match => match[1]).filter(id => /^(?:[\w.-]+\/)?[\w][\w.+-]*$/.test(id)
    && (/[-/]/.test(id) || (id.match(modelIdPattern) ?? []).some(match => match === id)));
  return [...new Set(code.length ? code : value.match(modelIdPattern) ?? [])].filter(id => !id.endsWith('-') && !id.includes('/docs/') && !/^https?\//.test(id) && id.length <= 120);
}

function outputModalities(id: string, section: string): string[] {
  if (/embedding|rerank|moderation|decision|3d|robotic/i.test(id)) return [];
  if (/nano.banana|image|seedream|dall-e|imagen/i.test(id)) return ['image'];
  if (/omni-.*flash|seedance|sora|veo|hailuo|wan.*video/i.test(id)) return ['video'];
  if (/speech|tts|audio|live|realtime|transcrib|whisper|music|lyria/i.test(id)) return ['audio'];
  if (/视觉理解|图片理解|视频理解|text|language|LLM|文本|语言/i.test(section)) return ['chat'];
  if (/image|图片|图像|Nano Banana/i.test(section)) return ['image'];
  if (/video|视频/i.test(section)) return ['video'];
  if (/audio|speech|语音|音频|音乐/i.test(section)) return ['audio'];
  if (/^(?:claude|gemini|gpt|chat|o[134])/.test(id)) return ['chat'];
  return [];
}
export function parseOfficialCatalogDocument(document: string, source: string, now = new Date()): CatalogEntry[] {
  const entries = new Map<string, CatalogEntry>();
  const make = (id: string, modalities: string[], lifecycle: CatalogEntry['lifecycle'], retirementDate?: string): CatalogEntry => ({
    id, modalities, lifecycle, retirementDate, access: 'unknown', support: 'unconfigured', sources: [source],
  });
  const host = new URL(source).hostname;
  if (host === 'grsai.ai') {
    for (const match of document.matchAll(/<h4\b[^>]*>([^<]+)<\/h4>([\s\S]*?)(?=<h4\b|$)/gi)) {
      const text = officialDocumentText(match[2]);
      const entry = make(match[1], /视频模型/.test(text) ? ['video'] : /图片模型/.test(text) ? ['image'] : ['chat'], /已下架|已下线/.test(text) ? 'retired' : /维护|暂停/.test(text) ? 'unknown' : 'active');
      if (/维护|暂停/.test(text)) entry.access = 'denied';
      entries.set(match[1], entry);
    }
    return [...entries.values()];
  }
  if (host === 'developers.openai.com' && /\/models(?:\/all)?(?:\.md)?$/.test(new URL(source).pathname)) {
    for (const line of document.split('\n')) {
      const match = /^- \[[^\]]+\]\(\/api\/docs\/models\/([\w.-]+?)(?:\.md)?\):\s*(.*)$/.exec(line);
      if (match) entries.set(match[1], make(match[1], outputModalities(match[1], ''), /Shut down\./i.test(match[2]) ? 'retired' : /^Deprecated\./i.test(match[2]) ? 'deprecated' : 'unknown'));
    }
    return [...entries.values()];
  }
  let content = officialDocumentText(document).replace(/MiniMax Hailuo (2\.3Fast|2\.3|02)/g, (_, value: string) => `MiniMax-Hailuo-${value === '2.3Fast' ? '2.3-Fast' : value}`);
  const isNotice = /deprecat|depreciat|changelog|updates|\/announcement\/announcement/.test(source);
  const arkNotice = /\/ark\/|\/modelark\//.test(source) && isNotice;
  const google = /(?:google\.com|google\.dev)$/.test(host);
  const anthropic = /(?:claude\.com|anthropic\.com)$/.test(host);
  const authoritative = new Set<string>();
  let headings: string[] = [], sections: string[] = [], eos: string | undefined;
  let previousIds: string[] = [];
  for (const line of content.split('\n')) {
    const heading = /^(#+)\s+(.*)/.exec(line);
    if (heading) { sections = sections.slice(0, heading[1].length - 1); sections[heading[1].length - 1] = heading[2]; headings = []; if (/batch|第.+批/i.test(heading[2])) eos = undefined; }
    const section = sections.join(' ');
    if (arkNotice && /^\|\*?\*?EOS/i.test(line)) { eos = dateOf(line); continue; }
    const row = line.trim().replace(/^>\s*/, '');
    const cells = row.startsWith('|') ? row.slice(1).split('|').map(cell => cell.trim().replace(/\*/g, '')) : [];
    if (cells.length && cells.every(cell => !cell || /^[: -]+$/.test(cell))) continue;
    const matrix = /^(?:Model|Capability\/Model|Claude API ID)$/i.test(cells[0] ?? '') && cells.slice(1).some(cell => idsIn(cell).length);
    if (!matrix && cells.some(cell => /^(?:Model$|API model name|Model ID|模型\s?ID|模型名称|下架模型|Deprecated model|Affected model|Shutdown date|Retirement date|Current state|Shut.down date|Deactivation Date)/i.test(cell))) { headings = cells; continue; }
    if (arkNotice && cells.length && headings.some(cell => /^Deactivation Date$/i.test(cell))) { eos = dateOf(cells[headings.findIndex(cell => /^Deactivation Date$/i.test(cell))] ?? ''); continue; }
    let candidates = row;
    if (cells.length) {
      if (headings.some(cell => /^Affected feature or endpoint$/i.test(cell))) continue;
      const modelColumn = headings.findIndex(cell => /^(?:Model|API model name|Model ID(?:\s|$)|模型\s?ID|模型名称|下架模型|Deprecated model|Affected model)/i.test(cell));
      candidates = matrix ? cells.slice(1).join(' ') : /^`?model`?$/i.test(cells[0]) ? cells.slice(1).join(' ') : modelColumn >= 0 ? cells[modelColumn] ?? '' : cells[0];
      if (/fine.tun|EU data residency/i.test(candidates)) continue;
    } else if (anthropic && /retirement includes|same model.s ID/i.test(row)) {
      const prior = previousIds.map(id => entries.get(id)).find(Boolean);
      if (prior) for (const id of idsIn(row)) entries.set(id, { ...prior, id });
      continue;
    } else if (isNotice || !/当前支持模型|supported models|model (?:name|ID)|Model ID:|Model code/i.test(row)) continue;
    const ids = idsIn(candidates);
    if (ids.length) previousIds = ids;
    for (const id of ids) {
      const retirementColumn = headings.findIndex(cell => /retirement|shutdown|shut.down|停服|下线时间|下架时间/i.test(cell));
      let date = retirementColumn >= 0 ? dateOf(cells[retirementColumn] ?? '') : undefined;
      if (arkNotice) date = dateOf(candidates) ?? (/embedding/i.test(id) ? undefined : eos);
      const text = cells.length ? cells.join(' ') : row;
      const stateColumn = headings.findIndex(cell => /current state|^status$|状态/i.test(cell));
      const state = stateColumn >= 0 ? cells[stateColumn] : text;
      let lifecycle: CatalogEntry['lifecycle'] = /\bretired\b|discontinued|已下线|已停服|已下架/i.test(state) ? 'retired'
        : /\bdeprecated\b|弃用|停止新增|即将下线/i.test(state) || arkNotice ? 'deprecated' : /\bactive\b/i.test(state) ? 'active' : 'unknown';
      if (date && lifecycle !== 'active' && !(anthropic && stateColumn >= 0)) lifecycle = date < now.toISOString().slice(0, 10) ? 'retired' : 'deprecated';
      if (google) lifecycle = /Deprecated models|Deprecated agents/i.test(section) ? 'retired' : date ? 'deprecated' : 'unknown';
      // Regional notices cannot disable the same ID in a different, unspecified region.
      if (host === 'docs.byteplus.com' && /Europe|European|eu-west/i.test(text)) { lifecycle = 'unknown'; date = undefined; }
      const modalities = outputModalities(id, section);
      const old = entries.get(id);
      const next = make(id, [...new Set([...(old?.modalities ?? []), ...modalities])], lifecycle, date);
      if (google && /automatically route|automatically routes/.test(text)) {
        const replacement = cells[headings.findIndex(cell => /replacement/i.test(cell))] ?? '';
        const aliasOf = idsIn(replacement).find(value => value !== id);
        if (aliasOf && (!date || date <= now.toISOString().slice(0, 10))) { next.lifecycle = 'alias'; next.aliasOf = aliasOf; next.retirementDate = undefined; }
      }
      if (anthropic && stateColumn >= 0) authoritative.add(id);
      if (!old || !authoritative.has(id) || stateColumn >= 0) entries.set(id, next);
      else old.modalities = next.modalities;
    }
  }
  return [...entries.values()];
}

export function applyPlanLifecycle(profile: ChannelProfileV2, entries: CatalogEntry[], now = new Date()): CatalogEntry[] {
  const template = connectionTemplate(profile);
  const connection = (template ?? profile).connection;
  const manualConfiguration = !template || connection?.vendor === 'custom';
  const miniMax = connection?.vendor.startsWith('minimax');
  const mPlan = connection?.plan?.startsWith('m-plan');
  const aliases = new Set(['MiniMax-M2.7', 'MiniMax-M2.5', 'MiniMax-M2.5-highspeed', 'MiniMax-M2.7-highspeed']);
  return entries.map(item => {
    let entry = { ...item };
    if (miniMax && aliases.has(entry.id)) {
      if (mPlan && now >= new Date('2026-10-19T00:00:00+08:00')) entry = { ...entry, lifecycle: 'alias', aliasOf: 'MiniMax-M3.1-Flash', retirementDate: undefined };
      else if (connection?.plan === 'payg' && now >= new Date('2026-11-18T00:00:00+08:00')) entry = { ...entry, lifecycle: 'retired', retirementDate: '2026-11-18' };
    }
    if (miniMax && mPlan && entry.id === 'MiniMax-M3.1-Flash-Preview') entry = { ...entry, lifecycle: 'alias', aliasOf: 'MiniMax-M3.1-Flash', retirementDate: undefined };
    if (/^music-(?:3\.0|2\.6|cover)(?:-free)?$|^music-2\.(?:0|5\+?)$/i.test(entry.id) && connection?.vendor.startsWith('minimax') && now >= new Date('2026-08-20T00:00:00Z')) {
      entry.lifecycle = /-free$/i.test(entry.id) ? 'retired' : 'deprecated';
      if (entry.lifecycle === 'retired') entry.retirementDate = '2026-08-20';
    }
    if (miniMax && mPlan && !aliases.has(entry.id) && !['MiniMax-M3.1-Flash', 'MiniMax-M3.1-Flash-Preview', 'MiniMax-H3-Image'].includes(entry.id)
      && !/^speech-/.test(entry.id) && !(connection?.plan !== 'm-plan-go' && ['MiniMax-H3', 'MiniMax-H3-Image-Highspeed'].includes(entry.id))) entry.access = 'denied';
    const unsupportedOutput = /embedding|embed-|rerank|moderation|transcrib|whisper|decision|robotic|deep-research/i.test(`${entry.id} ${entry.modalities.join(' ')}`)
      || entry.modalities.some(type => /^(?:model|3d)$/i.test(type));
    // Unknown relay IDs can be assigned a protocol manually; they are not an official unsupported-model verdict.
    entry.support = modelContractFor(profile, entry.id, entry) ? 'supported'
      : manualConfiguration && !unsupportedOutput ? 'unconfigured' : 'unsupported';
    return entry;
  });
}
