import { describe, expect, it } from 'vitest';
import { isRegisteredAgentToolName } from '@/features/agents/domain/agentToolNames';
import { CANVAS_REGISTERED_COMMAND_TYPES } from '@/features/canvas/application/canvasCommandRegistry';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_AGENT_DIRECT_CREATE_NODE_TYPES } from '@/features/canvas/domain/canvasCapabilities';
import { normalizeExternalAgentToolRequest } from './externalAgentToolRequest';
import {
  ALL_EXTERNAL_CANVAS_TOOL_KINDS,
  assertExternalCanvasToolAllowed,
  buildExternalCanvasMcpManifest,
} from './externalAgentToolManifest';

describe('external Canvas MCP manifest', () => {
  it('exposes registered commands directly and in a validated envelope without privileged tools', () => {
    const manifest = buildExternalCanvasMcpManifest(['canvas', 'asset-read', 'diagnostics', 'config']);

    expect(manifest.tools.map((tool) => tool.name)).toEqual([
      ...CANVAS_REGISTERED_COMMAND_TYPES,
      'canvas_command',
      'diagnostics',
      'config_patch',
      'asset_read',
    ]);
    expect(assertExternalCanvasToolAllowed(manifest, 'canvas_command').inputSchema).toMatchObject({
      required: ['type', 'input'], anyOf: expect.arrayContaining([{
        properties: { type: { enum: ['node.create'] }, input: assertExternalCanvasToolAllowed(manifest, 'node.create').inputSchema },
      }]),
    });
    expect(JSON.stringify(manifest)).not.toMatch(/\b(shell|bash|filesystem|child_process|fetch|credential|apiKey)\b/i);
    expect(manifest.tools.every((tool) => tool.annotations.openWorldHint === false)).toBe(true);

    for (const definition of canvasCommandRegistry.list()) {
      const tool = assertExternalCanvasToolAllowed(manifest, definition.type);
      expect(tool.inputSchema).toEqual(definition.schema.input);
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.inputSchema.properties).not.toHaveProperty('input');
      expect(tool.inputSchema.properties).not.toHaveProperty('version');
    }
  });

  it('preserves command-specific fields, required keys, nested constraints, and enums', () => {
    const manifest = buildExternalCanvasMcpManifest(['canvas']);
    const create = assertExternalCanvasToolAllowed(manifest, 'node.create').inputSchema;
    expect(create.required).toEqual(['nodeType', 'position']);
    expect(create.properties).toMatchObject({
      nodeType: { type: 'string', enum: CANVAS_AGENT_DIRECT_CREATE_NODE_TYPES },
      position: {
        type: 'object',
        required: ['x', 'y'],
        additionalProperties: false,
        properties: { x: { type: 'number' }, y: { type: 'number' } },
      },
      dimensions: {
        required: ['width', 'height'],
        additionalProperties: false,
        properties: { width: { type: 'number' }, height: { type: 'number' } },
      },
      configuration: {
        additionalProperties: false,
        properties: {
          prompt: { type: 'string' },
          modelId: { type: 'string' },
          aspectRatio: { type: 'string' },
          resolution: { type: 'string' },
          directorStudioMode: { enum: ['flat', 'panorama'] },
        },
      },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'canvas.query').inputSchema).toMatchObject({
      required: ['scope'],
      properties: {
        scope: {
          enum: [
            'graph',
            'nodes',
            'edges',
            'selection',
            'media-history',
            'usages',
            'document-properties',
          ],
        },
        limit: { type: 'number' },
      },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'edge.connect').inputSchema).toMatchObject({
      required: ['sourceNodeId', 'targetNodeId'],
      properties: { sourceNodeId: { type: 'string' }, targetNodeId: { type: 'string' } },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'generation.recover').inputSchema).toMatchObject({
      required: ['jobId'],
      properties: { jobId: { type: 'string' }, nodeIds: { type: 'array' } },
    });
  });

  it('maps registry effects conservatively without weakening application approval', () => {
    const manifest = buildExternalCanvasMcpManifest(['canvas']);
    for (const definition of canvasCommandRegistry.list()) {
      const tool = assertExternalCanvasToolAllowed(manifest, definition.type);
      expect(tool.annotations).toEqual({
        readOnlyHint: definition.effect === 'read',
        destructiveHint: definition.effect === 'graph' || definition.effect === 'generation',
        idempotentHint: definition.effect === 'read',
        openWorldHint: false,
      });
      expect(tool.description).toMatch(/requires application approval/i);
    }
    for (const name of ['node.delete', 'edge.disconnect', 'group.ungroup', 'generation.submit']) {
      expect(assertExternalCanvasToolAllowed(manifest, name).annotations.destructiveHint).toBe(true);
    }
  });

  it('exposes QA read-only tools when qa tool kind is selected', () => {
    const manifest = buildExternalCanvasMcpManifest(['qa']);
    expect(manifest.tools.map((tool) => tool.name)).toEqual(['qa_inspect', 'qa_get_report', 'qa_propose_fix']);
    for (const name of ['qa_inspect', 'qa_get_report', 'qa_propose_fix'] as const) {
      const tool = assertExternalCanvasToolAllowed(manifest, name);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      expect(tool.description).toMatch(/requires application approval/i);
    }
    expect(assertExternalCanvasToolAllowed(manifest, 'qa_inspect').inputSchema).toMatchObject({
      required: ['scope'],
      properties: { scope: { enum: ['project', 'nodes'] } },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'qa_propose_fix').inputSchema).toMatchObject({
      additionalProperties: false,
      properties: {
        findingId: { type: 'string', minLength: 1 },
        findingIds: { type: 'array', maxItems: 50 },
      },
    });
  });

  it('retains bounded auxiliary schemas and their risk annotations', () => {
    const manifest = buildExternalCanvasMcpManifest(['diagnostics', 'config', 'asset-read']);
    expect(manifest.tools.map((tool) => tool.name)).toEqual(['diagnostics', 'config_patch', 'asset_read']);
    expect(assertExternalCanvasToolAllowed(manifest, 'diagnostics')).toMatchObject({
      inputSchema: {
        required: ['operation'],
        additionalProperties: false,
        properties: {
          operation: { enum: expect.arrayContaining(['application-logs']) },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
          nodeIds: { maxItems: 50 },
          reproductionSteps: { maxItems: 20 },
        },
      },
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'config_patch')).toMatchObject({
      inputSchema: { required: ['action'], properties: { action: { enum: ['preview', 'apply', 'rollback'] } } },
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(assertExternalCanvasToolAllowed(manifest, 'asset_read')).toMatchObject({
      inputSchema: { required: ['assetId'], properties: { assetId: { type: 'string', minLength: 1 } } },
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    expect(isRegisteredAgentToolName('prompting_vendor_card_get')).toBe(true);
    const promptingManifest = buildExternalCanvasMcpManifest(['prompting']);
    expect(assertExternalCanvasToolAllowed(promptingManifest, 'prompting_vendor_card_get')).toMatchObject({
      inputSchema: { required: ['modelId'], properties: { modelId: { type: 'string', minLength: 1 } } },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    });
  });

  it('exposes optional clip tools with conservative mutation annotations', () => {
    const manifest = buildExternalCanvasMcpManifest(['clip']);
    expect(manifest.tools.map((tool) => tool.name)).toEqual([
      'clip_get_project',
      'clip_add_media',
      'clip_add_clip',
      'clip_trim_clip',
      'clip_remove_clip',
      'clip_import_from_canvas',
      'clip_export_to_canvas',
      'clip_split_clip', 'clip_duplicate_clip', 'clip_close_gap', 'clip_cut_silences', 'clip_insert_creation', 'clip_fill_creation',
    ]);
    for (const name of ['clip_add_media', 'clip_add_clip', 'clip_trim_clip', 'clip_remove_clip', 'clip_import_from_canvas']) {
      expect(assertExternalCanvasToolAllowed(manifest, name).annotations.destructiveHint).toBe(true);
    }
    expect(assertExternalCanvasToolAllowed(manifest, 'clip_get_project').annotations.readOnlyHint).toBe(true);
    expect(assertExternalCanvasToolAllowed(manifest, 'clip_export_to_canvas').annotations.destructiveHint).toBe(false);
  });

  it('only exposes selected tool kinds, deduplicates kinds, and fails closed', () => {
    const manifest = buildExternalCanvasMcpManifest(['canvas', 'canvas']);
    expect(manifest.tools.map((tool) => tool.name)).toEqual([...CANVAS_REGISTERED_COMMAND_TYPES, 'canvas_command']);
    expect(buildExternalCanvasMcpManifest([]).tools).toEqual([]);
    for (const name of ['diagnostics', 'shell', 'node.unknown']) {
      expect(() => assertExternalCanvasToolAllowed(manifest, name)).toThrow(/not allowed/i);
    }
    expect(() => assertExternalCanvasToolAllowed(buildExternalCanvasMcpManifest(['diagnostics']), 'node.create'))
      .toThrow(/not allowed/i);
    expect(() => assertExternalCanvasToolAllowed(buildExternalCanvasMcpManifest(['diagnostics']), 'canvas_command')).toThrow(/not allowed/i);
  });

  it('exposes read-only kb_search and kb_read on MCP while rejecting kb_write and kb_organize', () => {
    const kbManifest = buildExternalCanvasMcpManifest(['kb-read']);
    expect(kbManifest.tools.map((tool) => tool.name)).toEqual(['kb_search', 'kb_read']);
    for (const name of ['kb_search', 'kb_read'] as const) {
      const tool = assertExternalCanvasToolAllowed(kbManifest, name);
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.description).toMatch(/requires application approval/i);
    }
    expect(assertExternalCanvasToolAllowed(kbManifest, 'kb_read').inputSchema).toMatchObject({
      required: ['path'],
      properties: { limit: { maximum: 4000 } },
    });

    const fullManifest = buildExternalCanvasMcpManifest([
      'canvas', 'diagnostics', 'config', 'asset-read', 'prompting', 'clip', 'qa', 'kb-read',
    ]);
    for (const forbidden of ['kb_write', 'kb_organize', 'project_create', 'home_generation_submit', 'channel_create']) {
      expect(() => assertExternalCanvasToolAllowed(fullManifest, forbidden)).toThrow(/not allowed/i);
      expect(() => normalizeExternalAgentToolRequest({
        version: 1,
        runtime: 'codex',
        sessionId: 's',
        turnId: 't',
        callId: 'c',
        toolName: forbidden,
        arguments: {},
      })).toThrow(/unknown tool/i);
    }
  });

  it('exposes media_detect_faces, bible_*, and stage_* for unified OpenCode + external CLI parity', () => {
    expect(isRegisteredAgentToolName('delegate_hub_subagent')).toBe(true);
    expect(isRegisteredAgentToolName('media_detect_faces')).toBe(true);

    const mediaManifest = buildExternalCanvasMcpManifest(['media']);
    expect(mediaManifest.tools.map((t) => t.name)).toEqual(['media_detect_faces']);
    expect(assertExternalCanvasToolAllowed(mediaManifest, 'media_detect_faces')).toMatchObject({
      inputSchema: { required: ['source'], additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });

    const bibleManifest = buildExternalCanvasMcpManifest(['bible']);
    expect(bibleManifest.tools.map((t) => t.name)).toEqual([
      'bible_list',
      'bible_upsert',
      'bible_delete',
      'bible_suggest_bindings',
    ]);
    expect(assertExternalCanvasToolAllowed(bibleManifest, 'bible_list').annotations.readOnlyHint).toBe(true);
    expect(assertExternalCanvasToolAllowed(bibleManifest, 'bible_upsert').annotations.destructiveHint).toBe(true);
    expect(assertExternalCanvasToolAllowed(bibleManifest, 'bible_delete').annotations.destructiveHint).toBe(true);

    const stageManifest = buildExternalCanvasMcpManifest(['stage']);
    expect(stageManifest.tools.map((t) => t.name)).toEqual(['stage_query', 'stage_command', 'stage_direct']);
    expect(assertExternalCanvasToolAllowed(stageManifest, 'stage_query').annotations.readOnlyHint).toBe(true);
    expect(assertExternalCanvasToolAllowed(stageManifest, 'stage_command').annotations.destructiveHint).toBe(true);

    const unified = buildExternalCanvasMcpManifest(ALL_EXTERNAL_CANVAS_TOOL_KINDS);
    expect(unified.tools.length).toBeLessThanOrEqual(96);
    expect(Math.max(...unified.tools.map(tool => new TextEncoder().encode(JSON.stringify(tool.inputSchema)).length))).toBeLessThanOrEqual(64 * 1024);
    expect(new TextEncoder().encode(JSON.stringify(unified)).length).toBeLessThan(256 * 1024);
    expect(unified.tools.every((tool) => tool.annotations.openWorldHint === false)).toBe(true);
    expect(JSON.stringify(unified)).not.toMatch(/\b(shell|bash|filesystem|child_process|fetch|credential|apiKey)\b/i);
  });
});
