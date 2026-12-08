import { z } from 'zod';
import type { AgentScope } from '@/features/canvas/agent/domain/agentModel';
import { redactSensitiveValue } from '@/features/canvas/agent/application/agentRedaction';
import { useProjectStore } from '@/stores/projectStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { canvasPlanSchema, openAgentCanvasPlan, openAgentProject, persistAgentProjectBeforeNavigation } from './agentCanvasPlan';
import { listAssets, resolveAsset } from '@/features/assets/application/assetCatalog';
import { useWorkbenchStore } from '@/features/workbench/store/workbenchStore';
import { decodeScopedToolInput } from './scopedAgentSchemas';
import { scopedAgentValidationMessage } from './scopedAgentValidationError';
import { defineScopedAgentTool, type ScopedAgentTool } from './scopedAgentToolDefinition';
import { stageAgentTools } from './stageAgentTools';
import { prepareAgentCanvasPlan, resolveAgentCanvasPlan } from './agentCanvasPlanRepository';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { summarizeModesForAgent } from '@/features/channels/application/modelModes';
import { buildImageModelCatalog } from '@/features/canvas/application/modelCatalog';
import { buildChannelAudioModelCatalog } from '@/features/channels/application/audioModelCatalog';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { buildVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';
import { useSettingsStore } from '@/stores/settingsStore';
import { useGenerationHistoryStore } from '@/features/library/history/historyStore';
import { scopedKnowledgeTools } from './scopedKnowledgeTools';
import { scopedBibleTools } from './scopedBibleTools';
import { scopedChannelTools } from './scopedChannelTools';
import { scopedIntegrationTools } from './scopedIntegrationTools';
import { clipAgentTools } from './clipAgentTools';
import { getOscClipEditingHost } from '@/features/clip/application/oscClipEditingHost';
import { getReport, inspect, proposeFix } from '@/features/qa/application/canvasQaService';
import { QA_DIMENSIONS } from '@/features/qa/domain/types';


const text = z.string().trim().min(1);
const homeTools: ScopedAgentTool[] = [
  defineScopedAgentTool({
    name: 'project_list', scope: 'home', risk: 'read',
    description: 'List real project summaries. No canvas or media bodies are returned.',
    schema: z.object({}).strict(),
    async execute() {
      await useProjectStore.getState().hydrate();
      return useProjectStore.getState().projects.map(({ id, name, updatedAt, nodeCount }) => ({ id, name, updatedAt, nodeCount }));
    },
  }),
  defineScopedAgentTool({
    name: 'project_create', scope: 'home', risk: 'edit',
    description: 'Create and open an empty project, without paid generation.',
    schema: z.object({ name: text.max(200) }).strict(),
    async execute(input) {
      await persistAgentProjectBeforeNavigation();
      const projectId = useProjectStore.getState().createProject(input.name);
      useCanvasStore.getState().setCanvasData([], []);
      await useProjectStore.getState().waitForProjectPersistence(projectId);
      return { projectId };
    },
  }),
  defineScopedAgentTool({
    name: 'project_open', scope: 'home', risk: 'edit',
    description: 'Open an existing project by its real id from project_list.',
    schema: z.object({ projectId: text }).strict(),
    async execute(input) {
      await openAgentProject(input.projectId);
      return { projectId: input.projectId };
    },
  }),
  defineScopedAgentTool({
    name: 'canvas_prepare_plan', scope: 'home', risk: 'read',
    description: 'Validate and durably retain the complete script and shot prompts. Return an opaque planId and preview metadata without editing projects or submitting generation. Pass planId unchanged to canvas_open_plan; never reconstruct text from audit previews.',
    schema: canvasPlanSchema,
    async execute(input, context) { return prepareAgentCanvasPlan(input, context); },
  }),
  defineScopedAgentTool({
    name: 'canvas_open_plan', scope: 'home', risk: 'edit',
    description: 'Materialize the exact stored plan identified by canvas_prepare_plan.planId into one script annotation and one storyboard batch-table (storyboardRows linked via storyboardSourceNodeIds) in one undoable transaction. Null projectId creates a project. Never submits generation or accepts replacement plan text.',
    schema: z.object({ projectId: text.nullable(), planId: text }).strict(),
    async execute(input, context) {
      const plan = await resolveAgentCanvasPlan(input.planId, context);
      return openAgentCanvasPlan({ projectId: input.projectId, plan, agentTurnId: JSON.stringify([context.projectId, context.runId]) });
    },
  }),
  defineScopedAgentTool({
    name: 'asset_search', scope: 'home', risk: 'read',
    description: 'Search the actual asset library. Returns stable ids and metadata, never source URLs or local paths.',
    schema: z.object({ search: z.string().max(200).nullable(), kind: z.enum(['image', 'video', 'audio', 'text']).nullable() }).strict(),
    async execute(input) {
      const assets = await listAssets({ search: input.search ?? undefined, kind: input.kind ?? undefined });
      return assets.slice(0, 100).map((asset) => redactSensitiveValue({
        id: asset.id, name: asset.name, kind: asset.kind, origin: asset.origin, createdAt: asset.createdAt,
        favorite: asset.favorite, projectId: asset.projectId, nodeId: asset.nodeId, taskId: asset.taskId,
        aspectRatio: asset.metadata.aspectRatio, width: asset.metadata.width, height: asset.metadata.height,
        duration: asset.metadata.duration, prompt: asset.metadata.prompt,
      }));
    },
  }),
  defineScopedAgentTool({
    name: 'generation_models', scope: 'home', risk: 'read',
    description: 'List the real configured workbench models for one media kind: id (pass as home_generation_submit.model), usability, picker values and, for channel models, every declared mode with its slots and params. Use only these mode ids and slot keys; never guess them.',
    schema: z.object({ kind: z.enum(['image', 'video', 'audio']) }).strict(),
    async execute(input) {
      const customProviders = getChannelCatalogProviders();
      const dreaminaStatus = useSettingsStore.getState().dreaminaStatus;
      if (input.kind === 'image') {
        return buildImageModelCatalog({ customProviders, dreaminaStatus }).map((entry) => ({
          id: entry.id, label: entry.modelLabel, provider: entry.providerLabel, usable: entry.usable, reason: entry.notReadyReason,
          ratios: entry.supportedRatios, resolutions: entry.supportedResolutions ?? [], modes: summarizeModesForAgent(entry.modes),
        }));
      }
      if (input.kind === 'video') {
        return buildVideoModelCatalog(customProviders, dreaminaStatus).map((entry) => ({
          id: entry.id, label: entry.modelLabel, provider: entry.providerLabel, usable: entry.usable, reason: entry.notReadyReason,
          ratios: entry.supportedAspectRatios, resolutions: entry.supportedResolutions, durations: entry.supportedDurations,
          modes: summarizeModesForAgent(entry.modes),
        }));
      }
      return buildChannelAudioModelCatalog(useChannelStore.getState().channels).map((entry) => ({
        id: entry.id, label: entry.modelLabel, provider: entry.providerLabel, usable: entry.usable, reason: entry.notReadyReason,
        modes: summarizeModesForAgent(entry.modes),
      }));
    },
  }),
  defineScopedAgentTool({
    name: 'home_generation_submit', scope: 'home', risk: 'paid',
    description: 'Submit one REAL workbench image/video/audio generation using an explicit selected model and prompt. Optional modeId selects a declared channel mode (default when omitted); referenceSlots maps declared slot keys to ordered media sources, in the same URL/path/asset-media/data URL form as reference images. Slot kinds and min/max counts are enforced; no automatic role guessing. May charge money; always requires explicit approval. Never retry an ambiguous submission.',
    schema: z.object({ kind: z.enum(['image', 'video', 'audio']), prompt: text.max(50_000), model: text,
      config: z.object({ size: z.string().nullable(), aspectRatio: z.string().nullable(), seconds: z.number().positive().nullable() }).strict(),
      referenceAssetIds: z.array(text).max(20).optional(),
      modeId: text.optional().describe('Declared channel ModeSpec.id; omit for the default mode.'),
      referenceSlots: z.record(text, z.array(text)).optional().describe('Declared slot key to ordered media sources (same source forms as reference images). Unknown slots, wrong media kinds and invalid counts fail before submission.'),
    }).strict(),
    async execute(input, context) {
      if (context.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const references = await Promise.all((input.referenceAssetIds ?? []).map(async (assetId) => {
        const asset = await resolveAsset(assetId);
        if (!asset) throw new Error(`参考资产 ${assetId} 不存在。`);
        return { id: asset.id, kind: asset.kind, source: asset.source, name: asset.name };
      }));
      if (context.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const taskId = await useWorkbenchStore.getState().submit({ kind: input.kind, model: input.model, prompt: input.prompt,
        references, config: { size: input.config.size ?? undefined, aspectRatio: input.config.aspectRatio ?? undefined, seconds: input.config.seconds ?? undefined },
        channelModeId: input.modeId, referenceSlots: input.referenceSlots,
      });
      void useGenerationHistoryStore.getState().markAgentTask(taskId).catch(() => { /* History store exposes storage errors independently of generation. */ });
      const task = useWorkbenchStore.getState().tasks[taskId];
      return redactSensitiveValue({ taskId, status: task.status, jobId: task.jobId, failure: task.failure, kind: input.kind, model: input.model,
        results: task.results.map(({ assetId, kind }) => ({ assetId, kind })),
      });
    },
  }),
  defineScopedAgentTool({
    name: 'home_generation_status', scope: 'home', risk: 'read',
    description: 'Read/poll an existing real workbench task. This never resubmits generation.',
    schema: z.object({ taskId: text }).strict(),
    async execute(input, context) {
      if (!useWorkbenchStore.getState().tasks[input.taskId]) throw new Error('生成任务不存在。');
      if (context.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const current = useWorkbenchStore.getState().tasks[input.taskId];
      if (current.jobId && !['succeeded', 'failed', 'canceled'].includes(current.status)) await useWorkbenchStore.getState().poll(input.taskId);
      const task = useWorkbenchStore.getState().tasks[input.taskId];
      return redactSensitiveValue({ id: task.id, status: task.status, jobId: task.jobId, failure: task.failure,
        results: task.results.map(({ assetId, kind }) => ({ assetId, kind })),
      });
    },
  }),
];

const sharedMediaTools = (['home', 'stage'] as const).map((scope) => defineScopedAgentTool({
  name: 'asset_view', scope, risk: 'edit',
  description: 'Send one explicitly approved image asset to the current vision model. Uses a real stable asset id, never an arbitrary URL; do not claim to see it unless the model supports vision.',
  schema: z.object({ assetId: text }).strict(),
  async execute() { throw new Error('图片必须由原受管助手回合处理。'); },
}));
const scopedQaTools: ScopedAgentTool[] = (['home', 'stage'] as const).flatMap((scope) => [
  defineScopedAgentTool({
    name: 'qa_inspect',
    scope,
    risk: 'read',
    description: 'Run lightweight storyboard QA heuristics (continuity, prompts, bible alignment, asset bindings). Read-only; never submits paid generation.',
    schema: z.object({
      scope: z.enum(['project', 'nodes']),
      nodeIds: z.array(z.string()).nullable().optional(),
      dimensions: z.array(z.enum(QA_DIMENSIONS)).nullable().optional(),
    }).strict(),
    async execute(input) {
      const report = await inspect({
        scope: input.scope,
        nodeIds: input.nodeIds ?? undefined,
        dimensions: input.dimensions ?? undefined,
      });
      return redactSensitiveValue({ ok: true, report });
    },
  }),
  defineScopedAgentTool({
    name: 'qa_get_report',
    scope,
    risk: 'read',
    description: 'Fetch a stored QA report by reportId or the latest report for a batch-table nodeId.',
    schema: z.object({
      reportId: z.string().nullable().optional(),
      nodeId: z.string().nullable().optional(),
    }).strict(),
    async execute(input) {
      const report = await getReport({
        reportId: input.reportId ?? undefined,
        nodeId: input.nodeId ?? undefined,
      });
      return redactSensitiveValue({ ok: Boolean(report), report });
    },
  }),
  defineScopedAgentTool({
    name: 'qa_propose_fix',
    scope,
    risk: 'read',
    description: 'Generate structured fix proposals (prompt edit, reference/asset binding, bridge, trim) for QA finding(s). Read-only; never applies edits or submits paid generation.',
    schema: z.object({
      findingId: z.string().nullable().optional(),
      findingIds: z.array(z.string()).max(50).nullable().optional(),
      reportId: z.string().nullable().optional(),
    }).strict(),
    async execute(input) {
      const result = await proposeFix({
        findingId: input.findingId ?? undefined,
        findingIds: input.findingIds ?? undefined,
        reportId: input.reportId ?? undefined,
      });
      return redactSensitiveValue({ ok: true, ...result });
    },
  }),
]);

export function getScopedAgentTools(scope: AgentScope): ScopedAgentTool[] {
  return [...homeTools, ...stageAgentTools, ...clipAgentTools, ...sharedMediaTools, ...scopedKnowledgeTools, ...scopedBibleTools, ...scopedQaTools, ...scopedChannelTools, ...scopedIntegrationTools,
    ...homeTools.filter((tool) => tool.name === 'asset_search').map((tool) => ({ ...tool, scope: 'stage' as const })),
  ].filter((tool) => tool.scope === scope);
}
export function inspectScopedAgentTool(scope: AgentScope, name: string, input: unknown) {
  const tool = getScopedAgentTools(scope).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Tool ${name} is not available in ${scope} scope.`);
  const parsed = tool.schema.safeParse(decodeScopedToolInput(z.toJSONSchema(tool.schema), input));
  if (!parsed.success) throw new Error(scopedAgentValidationMessage(name, parsed.error.issues, input));
  return { tool, input: parsed.data, risk: typeof tool.risk === 'function' ? tool.risk(parsed.data) : tool.risk };
}

export function selectedAgentContext(scope: AgentScope): unknown {
  const project = useProjectStore.getState();
  if (scope === 'home') return { scope, currentProjectId: project.currentProjectId };
  if (scope === 'clip') {
    const host = getOscClipEditingHost();
    const clipProject = host.getProject();
    return redactSensitiveValue({
      scope,
      projectId: project.currentProjectId,
      clipProjectId: clipProject.id,
      revision: clipProject.revision,
      mediaCount: clipProject.mediaLibrary.items.length,
      clipCount: clipProject.timeline.tracks.reduce((sum, track) => sum + track.clips.length, 0),
    });
  }
  const canvas = useCanvasStore.getState();
  const selected = canvas.nodes.filter((node) => node.selected || node.id === canvas.selectedNodeId).slice(0, 20);
  return redactSensitiveValue({ scope, projectId: project.currentProjectId, revision: canvas.revision,
    ...(scope === 'canvas' ? { nodeCount: canvas.nodes.length, edgeCount: canvas.edges.length } : {}),
    activeStageNodeId: scope === 'stage' ? canvas.activeDirectorStudioNodeId : undefined,
    selected: selected.map((node) => ({ id: node.id, type: node.type, title: node.data.displayName, prompt: typeof node.data.prompt === 'string' ? node.data.prompt.slice(0, 2_000) : undefined })),
  });
}
