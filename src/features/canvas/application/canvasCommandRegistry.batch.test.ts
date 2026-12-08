import { beforeEach, describe, expect, it } from 'vitest';

import { useCanvasStore } from '@/stores/canvasStore';
import { resetCanvas } from './__fixtures__/resetCanvas';
import {
  CANVAS_COMMAND_VERSION, createCanvasCommand,
  type CanvasCommand,
} from '../domain/canvasCommands';
import { CANVAS_NODE_TYPES } from '../domain/canvasNodes';
import { canvasCommandRegistry } from './canvasCommandService';
import { CANVAS_BATCH_STEP_LIMIT } from './canvasCommandBatch';

describe('canvas.batch and canvas.check', () => {
  beforeEach(resetCanvas);

  it('publishes a delegated motion document in place at its original revision', async () => {
    const html = '<!doctype html><html><head></head><body><canvas></canvas><script>addEventListener("message", e => { if (["mg:play", "mg:pause", "mg:seek"].includes(e.data.type)) document.title = String(e.data.progress); });</script></body></html>';
    const nodeId = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.aiVideo, { x: 10, y: 10 }, { motionGraphicMode: true });
    const baseRevision = canvasCommandRegistry.getRevision();
    const command = { type: 'node.update', version: CANVAS_COMMAND_VERSION, input: { nodeId, baseRevision,
      patch: { motionGeneratedHtml: html, motionGraphicGenerated: true, motionAspectRatio: '16:9', motionDurationSec: 1 },
    } } satisfies CanvasCommand;
    const result = await canvasCommandRegistry.executeApproved(command, baseRevision, 'agent');
    expect(result).toMatchObject({ ok: true, output: { references: { nodeId } } });
    const current = canvasCommandRegistry.getRevision();
    expect(await canvasCommandRegistry.executeApproved(command, current, 'agent')).toMatchObject({ ok: false, error: { code: 'revision_conflict' } });
    const invalid = { ...command, input: { ...command.input, baseRevision: current,
      patch: { ...command.input.patch, motionGeneratedHtml: html.replace('<canvas>', '<canvas><iframe src="https://example.test">') },
    } };
    expect(await canvasCommandRegistry.executeApproved(invalid, current, 'agent')).toMatchObject({ ok: false, error: { code: 'invalid_command' } });
    const ordinary = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.aiVideo, { x: 300, y: 10 }, {});
    const latest = canvasCommandRegistry.getRevision();
    const writeToOrdinary = { ...command, input: { ...command.input, nodeId: ordinary, baseRevision: latest } };
    expect(await canvasCommandRegistry.executeApproved(writeToOrdinary, latest, 'agent')).toMatchObject({ ok: false, error: { code: 'invalid_command' } });
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.motionGeneratedHtml).toBe(html);
  });

  it('rejects batches above the 32-step limit during validation', () => {
    const steps = Array.from({ length: CANVAS_BATCH_STEP_LIMIT + 1 }, (_, index) => (createCanvasCommand('node.rename', { nodeId: `n-${index}`, displayName: `Name ${index}` })));
    const command: CanvasCommand = createCanvasCommand('canvas.batch', { steps: steps as CanvasCommand[] });
    const errors = canvasCommandRegistry.validate(command, 'agent');
    expect(errors.some((error) => error.message.includes('32'))).toBe(true);
  });

  it('resolves $step[i].nodeId references across batched graph steps', async () => {
    const batch: CanvasCommand = createCanvasCommand('canvas.batch', {
      steps: [
        createCanvasCommand('node.create', {
          nodeType: CANVAS_NODE_TYPES.textAnnotation,
          nodeId: 'script-node',
          position: { x: 10, y: 10 },
          configuration: { content: 'hello' },
        }),
        createCanvasCommand('node.update', {
          nodeId: '$step[0].nodeId',
          patch: { displayName: 'Script' },
        }),
      ] as CanvasCommand[],
    });
    const result = await canvasCommandRegistry.execute(batch, 'agent');
    expect(result.ok).toBe(true);
    const node = useCanvasStore.getState().nodes.find((item) => item.id === 'script-node');
    expect(node?.data.displayName).toBe('Script');
  });

  it('validates nested commands through canvas.check without mutating the graph', async () => {
    const beforeCount = useCanvasStore.getState().nodes.length;
    const check: CanvasCommand = createCanvasCommand('canvas.check', {
      commands: [
        createCanvasCommand('node.create', {
          nodeType: CANVAS_NODE_TYPES.textAnnotation,
          nodeId: 'preview-only',
          position: { x: 40, y: 40 },
          configuration: { content: 'dry-run' },
        }),
      ] as CanvasCommand[],
    });
    const result = await canvasCommandRegistry.execute(check, 'agent');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result.output.value as { valid: boolean }).valid).toBe(true);
    }
    expect(useCanvasStore.getState().nodes.length).toBe(beforeCount);
    expect(useCanvasStore.getState().nodes.some((node) => node.id === 'preview-only')).toBe(false);
  });

  it('rolls back all earlier steps atomically when a later step in canvas.batch fails', async () => {
    const batch: CanvasCommand = createCanvasCommand('canvas.batch', {
      steps: [
        {
          stepId: 'step_a',
          type: 'node.create',
          version: CANVAS_COMMAND_VERSION,
          input: {
            nodeType: CANVAS_NODE_TYPES.textAnnotation,
            nodeId: 'atomic-temp-1',
            position: { x: 20, y: 20 },
            configuration: { content: 'should roll back' },
          },
        },
        {
          stepId: 'step_b',
          type: 'node.rename',
          version: CANVAS_COMMAND_VERSION,
          input: {
            nodeId: 'non-existent-node-id',
            displayName: 'Boom',
          },
        },
      ] as CanvasCommand['input'] extends never ? never : never,
    });
    const result = await canvasCommandRegistry.execute(batch, 'agent');
    expect(result.ok).toBe(false);
    expect(useCanvasStore.getState().nodes).toHaveLength(0);
    expect(useCanvasStore.getState().revision).toBeGreaterThanOrEqual(1);
  });

  it('resolves { stepResult: { stepId, field } }, sourceRef inheritance, and auto-dissolves empty containers', async () => {
    const batch: CanvasCommand = createCanvasCommand('canvas.batch', {
      steps: [
        {
          stepId: 'ref_text',
          type: 'node.create',
          version: CANVAS_COMMAND_VERSION,
          input: {
            nodeType: CANVAS_NODE_TYPES.textAnnotation,
            nodeId: 'upstream-ref',
            position: { x: 0, y: 0 },
            configuration: { content: 'cyberpunk neon alley' },
          },
        },
        {
          stepId: 'base_img',
          type: 'node.create',
          version: CANVAS_COMMAND_VERSION,
          input: {
            nodeType: CANVAS_NODE_TYPES.imageEdit,
            nodeId: 'img-v1',
            position: { x: 300, y: 0 },
            configuration: { prompt: 'master shot', aspectRatio: '16:9', resolution: '2K' },
          },
        },
        createCanvasCommand('edge.connect', {
          sourceNodeId: { stepResult: { stepId: 'ref_text', field: 'nodeId' } } as unknown as string,
          targetNodeId: { stepResult: { stepId: 'base_img', field: 'nodeId' } } as unknown as string,
        }),
        {
          stepId: 'derived_img',
          type: 'node.create',
          version: CANVAS_COMMAND_VERSION,
          input: {
            nodeType: CANVAS_NODE_TYPES.imageEdit,
            nodeId: 'img-v2',
            position: { x: 300, y: 260 },
            sourceRef: { nodeId: 'img-v1' },
          },
        },
        {
          stepId: 'org',
          type: 'assetOrganizer.create',
          version: CANVAS_COMMAND_VERSION,
          input: {
            groupId: 'org-temp',
            nodeIds: ['img-v2'],
          },
        },
      ],
    });
    const batchRes = await canvasCommandRegistry.execute(batch, 'agent');
    expect(batchRes.ok).toBe(true);

    const cloned = useCanvasStore.getState().nodes.find((n) => n.id === 'img-v2');
    expect(cloned?.data.prompt).toBe('master shot');
    expect(cloned?.data.requestAspectRatio).toBe('16:9');
    expect(useCanvasStore.getState().edges.some((e) => e.source === 'upstream-ref' && e.target === 'img-v2')).toBe(true);

    // Removing the last member auto-deletes empty container while preserving member edges
    const rmRes = await canvasCommandRegistry.execute(createCanvasCommand('assetOrganizer.removeMembers', { groupId: 'org-temp', memberNodeIds: ['img-v2'] }), 'agent');
    expect(rmRes.ok).toBe(true);
    expect(useCanvasStore.getState().nodes.some((n) => n.id === 'org-temp')).toBe(false);
    expect(useCanvasStore.getState().edges.some((e) => e.source === 'upstream-ref' && e.target === 'img-v2')).toBe(true);
  });
});
