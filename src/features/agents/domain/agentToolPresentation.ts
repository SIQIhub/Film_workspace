/**
 * OSC-adapted tool activity presentation (category glyphs + friendly Chinese summaries).
 * Categories mirror SQI-Design canvas_agent: read / vision / create / operate / other.
 */

export type AgentToolCategory = 'read' | 'vision' | 'create' | 'operate' | 'other';

export type AgentToolSummaryContext = {
  pending: boolean;
  detail?: unknown;
  text: string;
};

type AgentToolMetadataEntry = {
  summary: string | ((context: AgentToolSummaryContext) => string);
  failureMessage: string | ((context: AgentToolSummaryContext) => string);
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

const AGENT_CANVAS_READ_TOOLS = new Set([
  'canvas_get_state',
  'canvas_list_nodes',
  'canvas_query',
  'stage_query',
  'clip_get_project',
  'bible_get',
  'project_list',
]);

const AGENT_INFO_READ_TOOLS = new Set([
  'model_list',
  'task_get',
  'skill_search',
  'skill_read_file',
  'skills_load',
  'prompting_vendor_card_get',
  'todo_list',
]);

const AGENT_VISION_TOOLS = new Set([
  'asset_view',
  'canvas_inspect_image',
  'stage_capture',
]);

const AGENT_CREATE_TOOLS = new Set([
  'stage_create',
  'canvas_create_node',
  'home_generation_submit',
  'project_create',
  'clip_add_media',
  'clip_add_clip',
  'stage_record',
]);

const AGENT_OPERATE_TOOLS = new Set([
  'canvas_command',
  'canvas_open_plan',
  'canvas_prepare_plan',
  'stage_command',
  'stage_direct',
  'stage_open',
  'stage_draft_scene',
  'clip_trim_clip',
  'clip_remove_clip',
  'clip_import_from_canvas',
  'clip_export_to_canvas',
  'bible_upsert',
  'qa_review',
  'qa_gate',
]);

const AGENT_TOOL_METADATA: Record<string, AgentToolMetadataEntry> = {
  canvas_command: {
    summary: ({ pending }) => (pending ? '准备修改画布' : '已修改画布'),
    failureMessage: '画布修改未完成',
  },
  canvas_prepare_plan: {
    summary: ({ pending }) => (pending ? '准备生成分镜方案' : '已生成可预览分镜方案'),
    failureMessage: '分镜方案生成失败',
  },
  canvas_open_plan: {
    summary: ({ pending }) => (pending ? '准备把方案放到画布' : '分镜方案已放到画布'),
    failureMessage: '方案落画布失败',
  },
  stage_query: {
    summary: '已读取舞台清单（未查看画面）',
    failureMessage: '读取舞台清单失败',
  },
  stage_command: {
    summary: ({ pending }) => (pending ? '准备应用舞台修改' : '舞台修改已应用'),
    failureMessage: '舞台修改失败',
  },
  stage_direct: {
    summary: ({ pending, detail }) => {
      if (pending) return '准备应用舞台编排';
      if (field(detail, 'dryRun') === true || field(record(detail).output ?? detail, 'dryRun') === true) {
        return '已预览舞台编排（未落盘）';
      }
      return '舞台编排已落盘';
    },
    failureMessage: '舞台编排失败',
  },
  stage_capture: {
    summary: ({ pending, detail }) => {
      const view = field(detail, 'view') ?? field(record(detail).input, 'view');
      if (view === 'four') return pending ? '准备截取四视角参考图' : '已截取四视角参考图';
      return pending ? '准备截取舞台预览' : '已截取舞台预览';
    },
    failureMessage: '舞台截图未完成',
  },
  stage_create: {
    summary: ({ pending }) => (pending ? '准备创建舞台节点' : '舞台节点已创建'),
    failureMessage: '创建舞台节点失败',
  },
  stage_record: {
    summary: ({ pending }) => (pending ? '准备录制预演视频' : '预演视频已录制'),
    failureMessage: '预演录制失败',
  },
  asset_view: {
    summary: ({ pending, detail }) => {
      const title =
        typeof field(detail, 'title') === 'string' && field(detail, 'title')
          ? `《${String(field(detail, 'title'))}》`
          : '该画面';
      return pending ? `准备查看画面${title}` : `已查看画面${title}`;
    },
    failureMessage: '查看画面未完成',
  },
  clip_get_project: {
    summary: '已读取剪辑工程清单',
    failureMessage: '读取剪辑工程失败',
  },
  clip_add_clip: {
    summary: ({ pending }) => (pending ? '准备添加时间线片段' : '已添加时间线片段'),
    failureMessage: '添加片段失败',
  },
  clip_trim_clip: {
    summary: ({ pending }) => (pending ? '准备修剪片段' : '片段已修剪'),
    failureMessage: '修剪片段失败',
  },
  clip_export_to_canvas: {
    summary: ({ pending }) => (pending ? '准备导出回画布' : '已导出剪辑描述回画布'),
    failureMessage: '导出回画布失败',
  },
  qa_review: {
    summary: ({ pending }) => (pending ? '准备执行质检' : '质检已完成'),
    failureMessage: '质检未完成',
  },
  qa_gate: {
    summary: ({ pending }) => (pending ? '准备执行质量门禁' : '质量门禁已完成'),
    failureMessage: '质量门禁未完成',
  },
  todo_list: {
    summary: ({ pending }) => (pending ? '准备更新任务清单' : '任务清单已更新'),
    failureMessage: '任务清单更新失败',
  },
  request_user_input: {
    summary: ({ pending }) => (pending ? '准备向你确认' : '已向你确认'),
    failureMessage: '确认未完成',
  },
};

export function agentToolCategory(toolName: string, detail?: unknown): AgentToolCategory {
  if (AGENT_VISION_TOOLS.has(toolName)) return 'vision';
  if (AGENT_CANVAS_READ_TOOLS.has(toolName) || AGENT_INFO_READ_TOOLS.has(toolName)) return 'read';
  if (AGENT_CREATE_TOOLS.has(toolName)) return 'create';
  if (toolName === 'canvas_command' || toolName.includes('.')) {
    const type = String(
      field(detail, 'type') ??
        field(record(detail).input, 'type') ??
        (toolName.includes('.') ? toolName : ''),
    );
    if (/create|add|generate/i.test(type)) return 'create';
    if (toolName.includes('.') || toolName === 'canvas_command') return 'operate';
  }
  if (AGENT_OPERATE_TOOLS.has(toolName)) return 'operate';
  return 'other';
}

export function agentToolCategoryLabel(toolName: string, category: AgentToolCategory): string {
  if (category === 'vision') return '查看画面';
  if (category === 'read') {
    return AGENT_CANVAS_READ_TOOLS.has(toolName) || toolName.startsWith('stage_query') || toolName.startsWith('clip_get')
      ? '读取清单'
      : '读取信息';
  }
  if (category === 'create') return '创建节点';
  if (category === 'operate') {
    if (toolName.startsWith('stage_')) return '修改舞台';
    if (toolName.startsWith('clip_')) return '修改时间线';
    return '修改画布';
  }
  return '其他操作';
}

export function friendlyAgentToolSummary(
  toolName: string,
  text = '',
  detail?: unknown,
  pending = false,
): string {
  const failed = /失败|错误|failed|error/i.test(text) || field(detail, 'status') === 'failed';
  const metadata = AGENT_TOOL_METADATA[toolName];
  const context: AgentToolSummaryContext = { pending, detail, text };
  const summary = typeof metadata?.summary === 'function' ? metadata.summary(context) : metadata?.summary;
  const failure =
    typeof metadata?.failureMessage === 'function' ? metadata.failureMessage(context) : metadata?.failureMessage;
  if (failed) return failure || '操作未完成';
  if (summary) return summary;
  const name = toolName || '工具';
  return pending ? `准备执行 ${name}` : `已完成：${name}`;
}

/** Rewrite bare node ids in assistant markdown into clickable `#agent-node:` links. */
const AGENT_NODE_ID_PATTERN =
  /\b((?:image|video|audio|text|group|storyboard|character|stage|node)[-_][a-zA-Z0-9][-a-zA-Z0-9_]{4,})\b/g;

export type AgentNodeLinkReference = {
  nodeId: string;
  title?: string;
  kind?: string;
  thumbUrl?: string;
};

export function rewriteAgentNodeLinks(
  text: string,
  references: readonly AgentNodeLinkReference[] = [],
): string {
  if (!text.trim()) return text;
  const known = [...references]
    .filter((item) => item.nodeId)
    .sort((a, b) => b.nodeId.length - a.nodeId.length);

  const lines = text.split('\n');
  let inFence = false;
  return lines
    .map((line) => {
      const fence = /^\s*(```|~~~)/.test(line);
      if (fence) inFence = !inFence;
      if (inFence || fence) return line;
      let next = line.replace(/(新节点|节点|新建节点)\s*ID\s*[：:]\s*/g, '$1：');
      if (known.length) {
        for (const ref of known) {
          if (!next.includes(ref.nodeId)) continue;
          const kind = ref.kind || '节点';
          const title = ref.title?.trim() || ref.nodeId;
          const link = `[${kind} · ${title}](#agent-node:${encodeURIComponent(ref.nodeId)})`;
          next = next.split(ref.nodeId).join(link);
        }
      }
      next = next.replace(AGENT_NODE_ID_PATTERN, (match) => {
        if (next.includes(`#agent-node:${encodeURIComponent(match)}`)) return match;
        const ref = known.find((item) => item.nodeId === match);
        const kind = ref?.kind || inferNodeKindLabel(match);
        const title = ref?.title?.trim() || match;
        return `[${kind} · ${title}](#agent-node:${encodeURIComponent(match)})`;
      });
      return next;
    })
    .join('\n');
}

export function inferNodeKindLabel(nodeId: string): string {
  if (nodeId.startsWith('image')) return '图片节点';
  if (nodeId.startsWith('video')) return '视频节点';
  if (nodeId.startsWith('audio')) return '音频节点';
  if (nodeId.startsWith('character')) return '角色卡';
  if (nodeId.startsWith('storyboard')) return '分镜节点';
  if (nodeId.startsWith('stage')) return '舞台节点';
  if (nodeId.startsWith('text')) return '文本节点';
  if (nodeId.startsWith('group')) return '分组';
  return '节点';
}

export type AgentApprovalPreviewOperation =
  | 'add_node'
  | 'update_node'
  | 'connect_nodes'
  | 'arrange_nodes'
  | 'generate_media'
  | 'stage_direct'
  | 'clip_edit'
  | 'other';

export type AgentApprovalPreviewItem = {
  operation: AgentApprovalPreviewOperation;
  nodeId?: string;
  nodeTitle?: string;
  targetNodeId?: string;
  targetNodeTitle?: string;
  fields?: string[];
  details?: string[];
  summary: string;
};

export function approvalOperationTag(operation: AgentApprovalPreviewOperation): string {
  switch (operation) {
    case 'add_node':
      return '新增';
    case 'update_node':
      return '修改';
    case 'connect_nodes':
      return '连线';
    case 'arrange_nodes':
      return '整理';
    case 'generate_media':
      return '生成';
    case 'stage_direct':
      return '舞台编排';
    case 'clip_edit':
      return '剪辑';
    default:
      return '操作';
  }
}

export function buildApprovalPreviewItems(toolName: string, args: unknown): AgentApprovalPreviewItem[] {
  const input = record(args);
  if (toolName === 'canvas_command') {
    const type = String(input.type ?? '');
    if (type.includes('edge') || type.includes('connect')) {
      return [
        {
          operation: 'connect_nodes',
          nodeId: typeof input.sourceId === 'string' ? input.sourceId : undefined,
          nodeTitle: typeof input.sourceTitle === 'string' ? input.sourceTitle : undefined,
          targetNodeId: typeof input.targetId === 'string' ? input.targetId : undefined,
          targetNodeTitle: typeof input.targetTitle === 'string' ? input.targetTitle : undefined,
          summary: '连接画布节点',
        },
      ];
    }
    if (/create|add/i.test(type)) {
      return [
        {
          operation: 'add_node',
          nodeId: typeof input.nodeId === 'string' ? input.nodeId : undefined,
          nodeTitle: typeof input.title === 'string' ? input.title : typeof input.name === 'string' ? input.name : undefined,
          summary: '新增画布节点',
        },
      ];
    }
    if (/generate/i.test(type)) {
      return [
        {
          operation: 'generate_media',
          nodeId: typeof input.nodeId === 'string' ? input.nodeId : undefined,
          nodeTitle: typeof input.title === 'string' ? input.title : undefined,
          details: [
            typeof input.modelId === 'string' ? `模型：${input.modelId}` : '',
            typeof input.aspectRatio === 'string' ? `画幅：${input.aspectRatio}` : '',
          ].filter(Boolean),
          summary: '提交媒体生成',
        },
      ];
    }
    return [
      {
        operation: 'update_node',
        nodeId: typeof input.nodeId === 'string' ? input.nodeId : undefined,
        nodeTitle: typeof input.title === 'string' ? input.title : undefined,
        fields: Object.keys(input).filter((key) => !['type', 'nodeId'].includes(key)).slice(0, 6),
        summary: '修改画布内容',
      },
    ];
  }
  if (toolName === 'stage_direct' || toolName === 'stage_command') {
    return [
      {
        operation: 'stage_direct',
        nodeId: typeof input.nodeId === 'string' ? input.nodeId : undefined,
        summary: toolName === 'stage_direct' ? '应用舞台故事编排' : '应用舞台命令',
      },
    ];
  }
  if (toolName.startsWith('clip_')) {
    return [
      {
        operation: 'clip_edit',
        summary: friendlyAgentToolSummary(toolName, '', args, true),
      },
    ];
  }
  if (toolName === 'home_generation_submit' || toolName.includes('generate')) {
    return [
      {
        operation: 'generate_media',
        details: [
          typeof input.modelId === 'string' ? `模型：${input.modelId}` : '',
        ].filter(Boolean),
        summary: '提交生成任务',
      },
    ];
  }
  return [
    {
      operation: 'other',
      summary: friendlyAgentToolSummary(toolName, '', args, true),
    },
  ];
}

export function approvalCardTitle(toolName: string): string {
  if (toolName === 'canvas_command') return '确认画布修改';
  if (toolName === 'canvas_open_plan') return '确认放置分镜方案';
  if (toolName === 'home_generation_submit' || toolName.includes('generate')) return '确认生成媒体';
  if (toolName === 'stage_direct') return '确认应用舞台编排';
  if (toolName === 'stage_command') return '确认舞台修改';
  if (toolName === 'stage_draft_scene') return '确认场景草案生成';
  if (toolName === 'stage_record') return '确认录制预演视频';
  if (toolName.startsWith('clip_')) return '确认剪辑操作';
  if (toolName.startsWith('qa_')) return '确认质检操作';
  return '确认执行';
}
