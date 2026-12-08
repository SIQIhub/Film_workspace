import { expect, it } from 'vitest';
import type { GenerationHistoryRecord } from '@/features/library/history/history';
import { recoverArtCritiqueStage, type ArtCritiqueStageOwner } from './stageRecovery';

const owner: ArtCritiqueStageOwner = { historyId: 'history', projectId: 'project', nodeId: 'node', runId: 'run', modelId: 'vision', stage: 'review', sourceFingerprint: 'source', requestFingerprint: 'request' };
const response = { content: '', toolCalls: [{ function: { name: 'review', arguments: '{}' } }] };
const record: GenerationHistoryRecord = { id: 'history', createdAt: 1, surface: 'canvas', projectId: 'project', nodeId: 'node', modelRef: 'vision', prompt: '', params: { pluginId: 'ai-art-critique', runId: 'run', stage: 'review', sourceFingerprint: 'source', requestFingerprint: 'request' }, references: [], status: 'succeeded', outputs: [{ kind: 'text', source: JSON.stringify(response) }] };
it('uses only the matching successful persisted response', () => {
  expect(recoverArtCritiqueStage([record], owner)).toEqual(response);
});
it.each(['historyId', 'projectId', 'nodeId', 'runId', 'modelId', 'stage', 'sourceFingerprint', 'requestFingerprint'] as const)('rejects a mismatched %s', key => {
  expect(recoverArtCritiqueStage([record], { ...owner, [key]: 'other' })).toBeUndefined();
});
it.each(['running', 'failed', 'unknown', 'canceled'] as const)('does not treat %s as a successful receipt', status => {
  expect(recoverArtCritiqueStage([{ ...record, status }], owner)).toBeUndefined();
});
it.each(['invalid-json', '{}', '{"content":"","toolCalls":[{}]}'])('rejects corrupted response %s', source => {
  expect(recoverArtCritiqueStage([{ ...record, outputs: [{ kind: 'text', source }] }], owner)).toBeUndefined();
});
