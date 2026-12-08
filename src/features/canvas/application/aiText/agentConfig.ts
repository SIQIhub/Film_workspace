import type { AiTextInputSourceType, TextAgentConfig, TextAgentInputConfig } from './types';

export const DEFAULT_TEXT_MODEL = '';

export function createDefaultLabel(type: AiTextInputSourceType, index: number): string {
  switch (type) {
    case 'json':
      return `JSON 输入 ${index}`;
    case 'image':
      return `图片输入 ${index}`;
    case 'video':
      return `视频输入 ${index}`;
    case 'markdown':
    default:
      return `文本输入 ${index}`;
  }
}

export function createSourceConfigId(): string {
  return `agent-source-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function createJsonFieldId(): string {
  return `agent-json-field-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultTextAgent(): TextAgentConfig {
  const now = Date.now();
  return {
    id: `text-agent-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: '新建 Agent',
    enabled: true,
    prompt: '',
    defaultModel: DEFAULT_TEXT_MODEL,
    inputSources: [{
      id: createSourceConfigId(),
      type: 'markdown',
      label: createDefaultLabel('markdown', 1),
      enabled: true,
    }],
    jsonExample: '',
    jsonFields: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function normalizeTextAgentInputSource(
  input: unknown,
  index: number
): TextAgentInputConfig | null {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const record = input as Partial<TextAgentInputConfig>;
  const type = record.type === 'json' || record.type === 'image' || record.type === 'markdown' || record.type === 'video'
    ? record.type
    : 'markdown';
  return {
    id: typeof record.id === 'string' && record.id.trim() ? record.id : createSourceConfigId(),
    type,
    label: typeof record.label === 'string' && record.label.trim()
      ? record.label.trim()
      : createDefaultLabel(type, index + 1),
    sourceAgentId: typeof record.sourceAgentId === 'string' && record.sourceAgentId.trim()
      ? record.sourceAgentId.trim()
      : null,
    jsonPath: typeof record.jsonPath === 'string' && record.jsonPath.trim()
      ? record.jsonPath.trim()
      : undefined,
    enabled: record.enabled !== false,
  };
}

export function normalizeTextAgent(input: unknown): TextAgentConfig | null {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const record = input as Partial<TextAgentConfig>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
  if (!id || !prompt) {
    return null;
  }

  const jsonFields = Array.isArray(record.jsonFields)
    ? record.jsonFields.flatMap((field) => {
      if (!field || typeof field !== 'object') {
        return [];
      }
      const fieldRecord = field as Partial<TextAgentConfig['jsonFields'][number]>;
      const path = typeof fieldRecord.path === 'string' ? fieldRecord.path.trim() : '';
      if (!path) {
        return [];
      }
      return [{
        id: typeof fieldRecord.id === 'string' && fieldRecord.id.trim()
          ? fieldRecord.id
          : createJsonFieldId(),
        path,
        label: typeof fieldRecord.label === 'string' && fieldRecord.label.trim()
          ? fieldRecord.label.trim()
          : path,
        enabled: fieldRecord.enabled !== false,
      }];
    })
    : [];

  const inputSources = Array.isArray(record.inputSources)
    ? record.inputSources
      .map((item, index) => normalizeTextAgentInputSource(item, index))
      .filter((item): item is TextAgentInputConfig => Boolean(item))
    : [];

  const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
    ? record.createdAt
    : Date.now();
  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
    ? record.updatedAt
    : createdAt;

  return {
    id,
    name: typeof record.name === 'string' && record.name.trim()
      ? record.name.trim()
      : '未命名 Agent',
    enabled: record.enabled !== false,
    prompt,
    defaultModel: typeof record.defaultModel === 'string' && record.defaultModel.trim()
      ? record.defaultModel.trim()
      : DEFAULT_TEXT_MODEL,
    inputSources: inputSources.length > 0
      ? inputSources
      : [{
        id: createSourceConfigId(),
        type: 'markdown',
        label: createDefaultLabel('markdown', 1),
        enabled: true,
      }],
    jsonExample: typeof record.jsonExample === 'string' ? record.jsonExample : '',
    jsonFields,
    createdAt,
    updatedAt,
  };
}

export function normalizeTextAgents(input: unknown): TextAgentConfig[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  return input
    .map((item) => normalizeTextAgent(item))
    .filter((item): item is TextAgentConfig => {
      if (!item || seen.has(item.id)) {
        return false;
      }
      seen.add(item.id);
      return true;
    })
    .slice(0, 200);
}

