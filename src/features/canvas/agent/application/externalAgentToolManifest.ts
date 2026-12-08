import { z } from 'zod';
import { externalQaInspect, qaGetReportParameters, externalQaProposeFix } from '@/features/qa/domain/types';
import { diagnosticsParameters } from './agentDiagnostics';
import { configPatchParameters } from './agentConfigPatch';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import type { CanvasCommandType } from '@/features/canvas/domain/canvasCommands';
import type { ExternalAgentToolAnnotations } from '@/commands/externalAgent';
import type { AgentToolKind } from './agentSkills';
import { CLIP_AGENT_TOOL_NAMES, CLIP_EXTENDED_TOOL_NAMES } from '@/features/clip/application/oscClipEditingHost';
import { clipAgentTools } from '@/features/agents/application/clipAgentTools';
import { scopedBibleTools } from '@/features/agents/application/scopedBibleTools';
import type { ScopedAgentTool } from '@/features/agents/application/scopedAgentToolDefinition';
import { stageAgentTools } from '@/features/agents/application/stageAgentTools';
import { visualReviewPlanArgs, visualReviewRecordArgs } from './agentAssetVisualReview';

export const EXTERNAL_CANVAS_MCP_NAMESPACE = 'storyboard_canvas' as const;
export const EXTERNAL_CANVAS_MCP_VERSION = 1 as const;

export const ALL_EXTERNAL_CANVAS_TOOL_KINDS: readonly AgentToolKind[] = Object.freeze([
  'canvas',
  'diagnostics',
  'config',
  'asset-read',
  'prompting',
  'clip',
  'qa',
  'kb-read',
  'bible',
  'stage',
  'media',
]);

export type ExternalClipMcpToolName = (typeof CLIP_AGENT_TOOL_NAMES)[number] | (typeof CLIP_EXTENDED_TOOL_NAMES)[number];
export type ExternalKnowledgeReadMcpToolName = 'kb_search' | 'kb_read';
export type ExternalBibleMcpToolName = 'bible_list' | 'bible_upsert' | 'bible_delete' | 'bible_suggest_bindings';
export type ExternalStageMcpToolName = 'stage_query' | 'stage_command' | 'stage_direct';

export interface ExternalCanvasMcpTool {
  name:
    | CanvasCommandType
    | 'canvas_command'
    | 'diagnostics'
    | 'config_patch'
    | 'asset_read'
    | 'media_detect_faces'
    | 'prompting_vendor_card_get'
    | 'qa_inspect'
    | 'qa_get_report'
    | 'qa_propose_fix'
    | 'qa_asset_review_plan'
    | 'qa_asset_review_record'
    | ExternalClipMcpToolName
    | ExternalKnowledgeReadMcpToolName
    | ExternalBibleMcpToolName
    | ExternalStageMcpToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: ExternalAgentToolAnnotations;
}

export interface ExternalCanvasMcpManifestV1 {
  version: typeof EXTERNAL_CANVAS_MCP_VERSION;
  namespace: typeof EXTERNAL_CANVAS_MCP_NAMESPACE;
  tools: ExternalCanvasMcpTool[];
}

function exportedInputSchema(schema: z.ZodType, reused: 'inline' | 'ref' = 'inline') {
  const json = z.toJSONSchema(schema, { reused });
  delete json.$schema;
  return json;
}

const diagnosticsSchema = exportedInputSchema(diagnosticsParameters.omit({ now: true, stalledAfterMs: true }).extend({
  nodeIds: z.array(z.string()).max(50).optional(),
  reproductionSteps: z.array(z.string()).max(20).optional(),
}));
const configPatchSchema = exportedInputSchema(configPatchParameters);

const assetReadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['assetId'],
  properties: { assetId: { type: 'string', minLength: 1 } },
};

const threshold = z.number().min(0).max(1).optional();
export const mediaDetectFacesParameters = z.object({ source: z.string().trim().min(1), confThreshold: threshold, iouThreshold: threshold }).strict();
export const vendorCardGetParameters = z.object({ modelId: z.string().trim().min(1) }).strict();

function canvasCommandTools(): ExternalCanvasMcpTool[] {
  const definitions = canvasCommandRegistry.list();
  const commands: ExternalCanvasMcpTool[] = definitions.map((definition) => {
    const readOnly = definition.effect === 'read';
    return {
      name: definition.type,
      title: definition.type,
      description: `Execute the registered ${definition.type} canvas command (${definition.effect}). Every call requires application approval.`,
      inputSchema: { ...definition.schema.input },
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: definition.effect === 'graph' || definition.effect === 'generation',
        idempotentHint: readOnly,
        openWorldHint: false,
      },
    };
  });
  return [...commands, {
    name: 'canvas_command', title: 'Canvas command', description: 'Run a registered canvas command with application approval.',
    inputSchema: {
      type: 'object', required: ['type', 'input'], additionalProperties: false,
      properties: { type: { type: 'string', enum: definitions.map(item => item.type) }, input: { type: 'object' } },
      anyOf: definitions.map(({ type, schema }) => ({ properties: { type: { enum: [type] }, input: schema.input } })),
    },
    annotations: toolAnnotations(false),
  }];
}

function scopedMcpTool(
  registry: readonly ScopedAgentTool[], name: ExternalCanvasMcpTool['name'], title: string, description: string,
): ExternalCanvasMcpTool {
  const tool = registry.find(item => item.name === name);
  if (!tool) throw new Error(`Missing registered tool ${name}.`);
  const inputSchema = exportedInputSchema(tool.schema, registry === stageAgentTools ? 'ref' : 'inline');
  // External clients omit optional clip/bible fields; the managed SDK also accepts explicit nulls.
  if (registry !== stageAgentTools) {
    for (const [key, field] of Object.entries(inputSchema.properties ?? {})) {
      if (typeof field !== 'object') continue;
      const value = field.anyOf?.find(item => typeof item === 'object' && item.type !== 'null') ?? field;
      if (typeof value !== 'object') continue;
      if (Array.isArray(value.type)) value.type = value.type.find(type => type !== 'null');
      if (registry === clipAgentTools && (key === 'duration' || key === 'durationSeconds')) value.exclusiveMinimum = 0;
      if (registry === clipAgentTools && key === 'start') value.minimum = 0;
      inputSchema.properties![key] = value;
    }
  }
  const readOnly = tool.risk === 'read';
  return { name, title, description, inputSchema, annotations: toolAnnotations(readOnly) };
}

function toolAnnotations(readOnly: boolean): ExternalAgentToolAnnotations {
  return { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false };
}

function clipTools(): ExternalCanvasMcpTool[] {
  return [
    scopedMcpTool(clipAgentTools, 'clip_get_project', 'Clip get project',
      'Read the in-process clip editing project after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_add_media', 'Clip add media',
      'Register media in the clip library after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_add_clip', 'Clip add clip',
      'Place media on the clip timeline after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_trim_clip', 'Clip trim clip',
      'Trim clip placement or duration after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_remove_clip', 'Clip remove clip',
      'Remove a clip from the timeline after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_import_from_canvas', 'Clip import from canvas',
      'Import a canvas video node reference into the clip library after application approval.'),
    scopedMcpTool(clipAgentTools, 'clip_export_to_canvas', 'Clip export to canvas',
      'Build an export descriptor (no canvas node mutation) after application approval.'),
    ...CLIP_EXTENDED_TOOL_NAMES.map(name => {
      const tool = clipAgentTools.find(item => item.name === name)!;
      return scopedMcpTool(clipAgentTools, name, name, tool.description);
    }),
  ];
}

const qaTools: ExternalCanvasMcpTool[] = [
  {
    name: 'qa_inspect',
    title: 'Canvas QA inspect',
    description: 'Run lightweight storyboard QA heuristics (continuity, prompts, bible, asset bindings). Read-only; never submits paid generation. Requires application approval.',
    inputSchema: exportedInputSchema(externalQaInspect),
    annotations: toolAnnotations(true),
  },
  {
    name: 'qa_get_report',
    title: 'Canvas QA get report',
    description: 'Read a stored QA report by reportId or latest for a batch-table nodeId. Requires application approval.',
    inputSchema: exportedInputSchema(qaGetReportParameters),
    annotations: toolAnnotations(true),
  },
  {
    name: 'qa_propose_fix',
    title: 'Canvas QA propose fix',
    description: 'Generate structured fix proposals (prompt edit, reference binding, bridge, trim) for QA findings without applying changes or submitting paid generation. Applying any proposed edit requires separate application approval via canvas_command. Requires application approval.',
    inputSchema: exportedInputSchema(externalQaProposeFix),
    annotations: toolAnnotations(true),
  },
];

export const assetVisualReviewTools: ExternalCanvasMcpTool[] = [
  {
    name: 'qa_asset_review_plan', title: '读取资产原图质检清单',
    description: 'Begin or resume visual inspection of the specified asset-organizer group. Returns the next required batch with assetIds. Ask which group if ambiguous. For each distinct original image call asset_read and inspect the image after approval.',
    inputSchema: exportedInputSchema(visualReviewPlanArgs), annotations: toolAnnotations(true),
  },
  {
    name: 'qa_asset_review_record', title: '保存逐图质检结果',
    description: 'Save a visual verdict with concrete observations for every node in the current batch using the readId returned with each original image. Returns the next batch or final status. Failed or missing evidence blocks storyboard prompts.',
    inputSchema: exportedInputSchema(visualReviewRecordArgs), annotations: toolAnnotations(false),
  },
];

const kbSearchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', maxLength: 2000 },
    tag: { type: 'string', maxLength: 100 },
    title: { type: 'string', maxLength: 200 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
  },
};

const kbReadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['path'],
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 1024 },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 4000 },
  },
};

const kbReadTools: ExternalCanvasMcpTool[] = [
  {
    name: 'kb_search',
    title: 'Knowledge vault search',
    description: 'Search the local Markdown knowledge vault by full text, title, and tags. Read-only; requires application approval.',
    inputSchema: kbSearchSchema,
    annotations: toolAnnotations(true),
  },
  {
    name: 'kb_read',
    title: 'Knowledge vault read',
    description: 'Read a safe vault-relative Markdown note (.md) in bounded pages of at most 4000 characters. Read-only; requires application approval.',
    inputSchema: kbReadSchema,
    annotations: toolAnnotations(true),
  },
];

function bibleTools(): ExternalCanvasMcpTool[] {
  return [
    scopedMcpTool(scopedBibleTools, 'bible_list', 'World bible list',
      'List project world-bible entries (world, character, scene, prop, other). Read-only; requires application approval.'),
    scopedMcpTool(scopedBibleTools, 'bible_upsert', 'World bible upsert',
      'Create or update one world-bible entry (world, character, scene, prop, other) after application approval.'),
    scopedMcpTool(scopedBibleTools, 'bible_delete', 'World bible delete',
      'Delete one world-bible entry by id after explicit application approval.'),
    scopedMcpTool(scopedBibleTools, 'bible_suggest_bindings', 'World bible suggest bindings',
      'Suggest storyboard row assetBindings from plot text against registered bible entries. Read-only; requires application approval.'),
  ];
}

function stageTools(): ExternalCanvasMcpTool[] {
  return [
    scopedMcpTool(stageAgentTools, 'stage_query', 'Director stage query',
      'Read actual 3D stage ids, revision, objects, camera, tracks, and registered catalogs. Read-only; requires application approval.'),
    scopedMcpTool(stageAgentTools, 'stage_command', 'Director stage command',
      'Execute one stage command or an atomic batch of stage commands after application approval.'),
    scopedMcpTool(stageAgentTools, 'stage_direct', 'Director stage story plan',
      'Compile and preview or apply a structured 3D stage story plan after application approval.'),
  ];
}

const mediaTools: ExternalCanvasMcpTool[] = [
  {
    name: 'media_detect_faces',
    title: 'Media detect faces',
    description: 'Detect faces and normalized bounding boxes in a local or data image source using native UltraFace. Read-only; requires application approval.',
    inputSchema: exportedInputSchema(mediaDetectFacesParameters),
    annotations: toolAnnotations(true),
  },
];

const toolsByKind: Record<Exclude<AgentToolKind, 'canvas' | 'clip' | 'qa' | 'kb-read' | 'bible' | 'stage' | 'media'>, ExternalCanvasMcpTool> = {
  diagnostics: {
    name: 'diagnostics',
    title: 'Canvas diagnostics',
    description: 'Inspect bounded, redacted runtime and provider evidence after application approval.',
    inputSchema: diagnosticsSchema,
    annotations: toolAnnotations(true),
  },
  config: {
    name: 'config_patch',
    title: 'Configuration patch',
    description: 'Preview, apply, or roll back an allowlisted non-secret configuration patch after application approval.',
    inputSchema: configPatchSchema,
    annotations: toolAnnotations(false),
  },
  'asset-read': {
    name: 'asset_read',
    title: 'Canvas image read',
    description: 'Read one stable canvas image asset after explicit application approval.',
    inputSchema: assetReadSchema,
    annotations: toolAnnotations(true),
  },
  prompting: {
    name: 'prompting_vendor_card_get',
    title: 'Vendor prompt card',
    description: 'Read the local vendor prompt structure card for a generation modelId (sections, QC checklist, params). Requires application approval.',
    inputSchema: exportedInputSchema(vendorCardGetParameters),
    annotations: toolAnnotations(true),
  },
};

export function buildExternalCanvasMcpManifest(
  toolKinds: readonly AgentToolKind[] = ALL_EXTERNAL_CANVAS_TOOL_KINDS,
): ExternalCanvasMcpManifestV1 {
  const kinds = new Set(toolKinds);
  const tools = [
    ...(kinds.has('canvas') ? canvasCommandTools() : []),
    ...(['diagnostics', 'config', 'asset-read', 'prompting'] as const).flatMap((kind) => (
      kinds.has(kind) ? [toolsByKind[kind]] : []
    )),
    ...(kinds.has('media') ? mediaTools : []),
    ...(kinds.has('clip') ? clipTools() : []),
    ...(kinds.has('qa') ? qaTools : []),
    ...(kinds.has('kb-read') ? kbReadTools : []),
    ...(kinds.has('bible') ? bibleTools() : []),
    ...(kinds.has('stage') ? stageTools() : []),
  ];
  return {
    version: EXTERNAL_CANVAS_MCP_VERSION,
    namespace: EXTERNAL_CANVAS_MCP_NAMESPACE,
    tools,
  };
}

export function assertExternalCanvasToolAllowed(
  manifest: ExternalCanvasMcpManifestV1,
  toolName: string,
): ExternalCanvasMcpTool {
  const tool = manifest.tools.find((candidate) => candidate.name === toolName);
  if (!tool) throw new Error(`External Agent tool ${toolName} is not allowed for this turn.`);
  return tool;
}
