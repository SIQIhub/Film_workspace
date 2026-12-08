import type { GenerationHistoryRecord } from '@/features/library/history/history';
import type { ToolResponseResult } from './hostText';

export interface ArtCritiqueStageOwner {
  historyId: string;
  projectId: string | null;
  nodeId: string;
  runId: string;
  modelId: string;
  stage: string;
  sourceFingerprint: string;
  requestFingerprint: string;
}

/** Only a completed result for this exact persisted submission can resolve an unknown receipt. */
export function recoverArtCritiqueStage(records: GenerationHistoryRecord[], owner: ArtCritiqueStageOwner): ToolResponseResult | undefined {
  const record = records.find(item => item.id === owner.historyId);
  if (!record || record.status !== 'succeeded' || record.surface !== 'canvas'
    || (record.projectId ?? null) !== owner.projectId || record.nodeId !== owner.nodeId
    || record.modelRef !== owner.modelId || record.params.pluginId !== 'ai-art-critique'
    || record.params.runId !== owner.runId || record.params.stage !== owner.stage
    || record.params.sourceFingerprint !== owner.sourceFingerprint
    || record.params.requestFingerprint !== owner.requestFingerprint) return undefined;
  const result = record.outputs.find(output => output.kind === 'text');
  if (!result) return undefined;
  try {
    const parsed: unknown = JSON.parse(result.source);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const response = parsed as Partial<ToolResponseResult>;
    if (typeof response.content !== 'string' || !Array.isArray(response.toolCalls)
      || response.toolCalls.some(call => !call || typeof call !== 'object'
        || !call.function || typeof call.function.name !== 'string' || typeof call.function.arguments !== 'string')) return undefined;
    return { content: response.content, toolCalls: response.toolCalls };
  } catch { return undefined; }
}
