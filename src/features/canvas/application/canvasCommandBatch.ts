import type { CanvasBatchStep, CanvasCommand, CanvasCommandOutput } from '../domain/canvasCommands';
import { isPlainRecord } from './canvasCommandValidation';

const STEP_REF_PATTERN = /\$step\[(\d+)\]\.(nodeId|edgeId|assetId|jobId)/g;

export const CANVAS_BATCH_STEP_LIMIT = 32;

function readOutputField(output: CanvasCommandOutput | undefined, field: string): string | undefined {
  if (!output?.references) return undefined;
  const refs = output.references as Record<string, unknown>;
  const val = refs[field];
  return typeof val === 'string' && val.trim() ? val : undefined;
}

export function resolveCanvasBatchStepReferences(
  value: unknown,
  stepOutputs: readonly CanvasCommandOutput[],
  stepOutputsById?: ReadonlyMap<string, CanvasCommandOutput>,
): unknown {
  if (typeof value === 'string') {
    return value.replace(STEP_REF_PATTERN, (match, indexText, field) => {
      const index = Number(indexText);
      return readOutputField(stepOutputs[index], field) ?? match;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveCanvasBatchStepReferences(item, stepOutputs, stepOutputsById));
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === 'stepResult' && isPlainRecord(value.stepResult)) {
      const { stepId, field } = value.stepResult as { stepId?: unknown; field?: unknown };
      if (typeof stepId === 'string' && typeof field === 'string') {
        const byId = stepOutputsById?.get(stepId);
        const byIndex = /^\d+$/.test(stepId) ? stepOutputs[Number(stepId)] : undefined;
        const resolved = readOutputField(byId ?? byIndex, field);
        if (resolved) return resolved;
      }
    }
    const next: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      next[key] = resolveCanvasBatchStepReferences(child, stepOutputs, stepOutputsById);
    }
    return next;
  }
  return value;
}

export function resolveCanvasBatchCommand(
  command: CanvasBatchStep | CanvasCommand,
  stepOutputs: readonly CanvasCommandOutput[],
  stepOutputsById?: ReadonlyMap<string, CanvasCommandOutput>,
): CanvasCommand {
  return {
    type: command.type,
    version: command.version,
    input: resolveCanvasBatchStepReferences(command.input, stepOutputs, stepOutputsById) as CanvasCommand['input'],
  } as CanvasCommand;
}
