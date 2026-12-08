import { beforeEach, describe, expect, it } from 'vitest';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore, type CanvasNode } from '@/stores/canvasStore';
import type { BibleEntry } from '@/features/bible/types';
import { createStoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import { resetQaReportsForTests } from './qaReportRepository';
import { applyFix, canApplyFix, getReport, inspect, proposeFix } from './canvasQaService';

function storyboardTableNode(id: string, rows: ReturnType<typeof createStoryboardRow>[]): CanvasNode {
  return {
    id,
    type: CANVAS_NODE_TYPES.batchTable,
    position: { x: 0, y: 0 },
    data: {
      batchTable: {
        operation: 'creative',
        concurrency: 1,
        contentKind: 'storyboard',
        referenceColumns: [{ id: 'reference-1', label: '参考图 1' }],
        rows: rows.map((row) => ({
          id: row.id,
          enabled: true,
          inputNodeIds: [''],
          prompt: row.imageGenerationPrompt,
        })),
        storyboardRows: rows,
      },
    },
  };
}

const bibleFixtures: BibleEntry[] = [{
  id: 'bible-hero',
  kind: 'character',
  title: '神里绫华',
  body: '冰系剑士',
  tags: ['主角'],
  updatedAt: 1,
}];

function characterCardNode(id: string, name: string): CanvasNode {
  return {
    id,
    type: CANVAS_NODE_TYPES.textAnnotation,
    position: { x: 240, y: 0 },
    data: {
      content: `${name}，蓝白铠甲剑士`,
      displayName: name,
      variant: 'character',
      characterId: `char-ref-${id}`,
    },
  };
}

describe('canvasQaService', () => {
  beforeEach(() => {
    resetQaReportsForTests();
    useCanvasStore.getState().setCanvasData([], []);
  });

  it('inspect produces continuity, prompt, bible and asset findings on a fake storyboard batch table', async () => {
    resetQaReportsForTests();
    const rows = [
      createStoryboardRow(1, {
        id: 'shot-a',
        shotSize: '大远景',
        durationSeconds: 2,
        plotDescription: '神里绫华站在雪山远景',
        continuityOut: '镜头推近',
        imageGenerationPrompt: '',
        characters: ['神里绫华'],
        assetBindings: [],
      }),
      createStoryboardRow(2, {
        id: 'shot-b',
        shotSize: '特写',
        durationSeconds: 12,
        plotDescription: '完全无关的室内空镜',
        imageGenerationPrompt: '短',
        characters: ['路人'],
        assetBindings: [],
      }),
    ];
    const node = storyboardTableNode('table-qa', rows);
    const report = await inspect(
      { scope: 'nodes', nodeIds: ['table-qa'] },
      { nodes: [node], bibleEntries: bibleFixtures, now: () => 1_000, id: () => 'report-1' },
    );

    expect(report.id).toBe('report-1');
    expect(report.nodeIds).toEqual(['table-qa']);
    expect(report.summary.findingCount).toBeGreaterThan(0);

    const ruleIds = new Set(report.findings.map((finding) => finding.ruleId));
    expect(ruleIds).toContain('continuity.adjacent-shot-size');
    expect(ruleIds).toContain('continuity.adjacent-duration');
    expect(ruleIds).toContain('prompt-quality.image-generation-prompt');
    expect(ruleIds).toContain('asset-consistency.character-bindings');
    expect(ruleIds).toContain('bible-alignment.plot-keywords');

    const roundtrip = await getReport({ reportId: 'report-1' });
    expect(roundtrip?.findings).toHaveLength(report.findings.length);

    const byNode = await getReport({ nodeId: 'table-qa' });
    expect(byNode?.id).toBe('report-1');
  });

  it('proposeFix generates structured non-paid proposals tailored to each QA rule', async () => {
    const rows = [
      createStoryboardRow(1, {
        id: 'shot-a',
        shotSize: '大远景',
        durationSeconds: 2,
        plotDescription: '神里绫华站在雪山远景',
        continuityOut: '镜头推近',
        imageGenerationPrompt: '',
        characters: ['神里绫华'],
        assetBindings: [],
      }),
      createStoryboardRow(2, {
        id: 'shot-b',
        shotSize: '特写',
        durationSeconds: 12,
        plotDescription: '完全无关的室内空镜',
        imageGenerationPrompt: '短',
        characters: ['路人'],
        assetBindings: [],
      }),
    ];
    const tableNode = storyboardTableNode('table-qa', rows);
    const charNode = characterCardNode('char-ayaka', '神里绫华设定卡');
    const nodes = [tableNode, charNode];

    const report = await inspect(
      { scope: 'nodes', nodeIds: ['table-qa'] },
      { nodes, bibleEntries: bibleFixtures, now: () => 2_000, id: () => 'report-fix' },
    );

    const allFindingIds = report.findings.map((finding) => finding.id);
    const result = await proposeFix(
      { findingIds: [...allFindingIds, 'missing-finding-id'], reportId: 'report-fix' },
      { nodes, bibleEntries: bibleFixtures },
    );

    expect(result.notFoundFindingIds).toEqual(['missing-finding-id']);
    expect(result.proposals).toHaveLength(allFindingIds.length);
    for (const proposal of result.proposals) {
      expect(proposal.requiresApproval).toBe(true);
      expect(proposal.triggersPaidGeneration).toBe(false);
      expect(proposal.reportId).toBe('report-fix');
    }

    const byRule = new Map(result.proposals.map((proposal) => [proposal.ruleId, proposal]));

    const shotSizeBridge = byRule.get('continuity.adjacent-shot-size');
    expect(shotSizeBridge).toMatchObject({
      kind: 'bridge',
      bridgeHint: {
        previousShotSize: '大远景',
        nextShotSize: '特写',
        recommendedBridgeShotSize: '中景',
      },
    });
    expect(canApplyFix(shotSizeBridge!)).toBe(false);

    const plotHandoffBridge = byRule.get('continuity.adjacent-plot-handoff');
    expect(plotHandoffBridge).toMatchObject({
      kind: 'bridge',
      bridgeHint: { continuityHandoff: '镜头推近' },
      rowPatch: {
        nodeId: 'table-qa',
        rowId: 'shot-b',
        fields: { plotDescription: expect.stringContaining('镜头推近') },
      },
    });
    expect(canApplyFix(plotHandoffBridge!)).toBe(true);

    const durationTrim = byRule.get('continuity.adjacent-duration');
    expect(durationTrim).toMatchObject({
      kind: 'trim',
      trimHint: {
        previousDurationSeconds: 2,
        currentDurationSeconds: 12,
        recommendedDurationSeconds: 4,
      },
      rowPatch: {
        nodeId: 'table-qa',
        rowId: 'shot-b',
        fields: { durationSeconds: 4 },
      },
    });
    expect(canApplyFix(durationTrim!)).toBe(true);

    const promptEdit = result.proposals.find(
      (proposal) => proposal.ruleId === 'prompt-quality.image-generation-prompt' && proposal.target.rowId === 'shot-a',
    );
    expect(promptEdit).toBeDefined();
    expect(promptEdit?.kind).toBe('prompt-edit');
    expect((promptEdit?.proposedText ?? '').length).toBeGreaterThanOrEqual(12);
    expect(promptEdit?.rowPatch).toMatchObject({
      nodeId: 'table-qa',
      rowId: 'shot-a',
      fields: { imageGenerationPrompt: promptEdit?.proposedText },
    });

    const bibleAlign = byRule.get('bible-alignment.plot-keywords');
    expect(bibleAlign).toMatchObject({
      kind: 'prompt-edit',
      bibleCandidates: [expect.objectContaining({ entryId: 'bible-hero', title: '神里绫华' })],
      rowPatch: {
        nodeId: 'table-qa',
        rowId: 'shot-b',
        fields: { plotDescription: expect.stringContaining('神里绫华') },
      },
    });

    const assetBinding = result.proposals.find(
      (proposal) => proposal.ruleId === 'asset-consistency.character-bindings' && proposal.target.rowId === 'shot-a',
    );
    expect(assetBinding).toBeDefined();
    expect(assetBinding?.kind).toBe('add-binding');
    expect(assetBinding?.bindingCandidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'character', nodeId: 'char-ayaka' }),
        expect.objectContaining({ role: 'character', bibleEntryId: 'bible-hero', label: '神里绫华' }),
      ]),
    );
    expect(canApplyFix(assetBinding!)).toBe(false);

    await expect(proposeFix({})).rejects.toThrow(/findingId/);
  });

  it('applyFix safely updates non-paid storyboard row text/duration via canvas command and declines binding-only proposals', async () => {
    const rows = [
      createStoryboardRow(1, {
        id: 'shot-1',
        shotSize: '中景',
        durationSeconds: 3,
        plotDescription: '神里绫华拔剑',
        imageGenerationPrompt: '',
        characters: [{ name: '神里绫华' }],
        assetBindings: [],
      }),
      createStoryboardRow(2, {
        id: 'shot-2',
        shotSize: '近景',
        durationSeconds: 12,
        plotDescription: '神里绫华收剑站定',
        imageGenerationPrompt: '近景，神里绫华收剑站定，冷色月光与雪花飘落',
      }),
    ];
    useCanvasStore.getState().setCanvasData([storyboardTableNode('table-apply', rows)], []);

    const initial = await inspect(
      { scope: 'nodes', nodeIds: ['table-apply'] },
      { bibleEntries: bibleFixtures, now: () => 3_000, id: () => 'report-apply' },
    );
    const promptFinding = initial.findings.find((item) => item.ruleId === 'prompt-quality.image-generation-prompt')!;
    const durationFinding = initial.findings.find((item) => item.ruleId === 'continuity.adjacent-duration')!;
    const bindingFinding = initial.findings.find((item) => item.ruleId === 'asset-consistency.character-bindings')!;

    const { proposals } = await proposeFix(
      { findingIds: [promptFinding.id, durationFinding.id, bindingFinding.id] },
      { bibleEntries: bibleFixtures },
    );

    const [promptProposal, durationProposal, bindingProposal] = proposals;
    expect((await applyFix(promptProposal)).ok).toBe(true);
    expect((await applyFix(durationProposal)).ok).toBe(true);

    const declined = await applyFix(bindingProposal);
    expect(declined.ok).toBe(false);
    expect(declined.applied).toBe(false);

    const after = await inspect(
      { scope: 'nodes', nodeIds: ['table-apply'] },
      { bibleEntries: bibleFixtures, now: () => 4_000, id: () => 'report-after' },
    );
    const remainingRules = new Set(after.findings.map((item) => item.ruleId));
    expect(remainingRules.has('prompt-quality.image-generation-prompt')).toBe(false);
    expect(remainingRules.has('continuity.adjacent-duration')).toBe(false);
    expect(remainingRules.has('asset-consistency.character-bindings')).toBe(true);
  });
});