import { loadBibleEntries } from '@/features/bible/bibleRepository';
import { normalizeStoryboardAssetBindings } from '@/features/canvas/siqi/batch/storyboard-assets';
import { mapBatchStoryboardRows } from '@/features/canvas/siqi/batch/hostStoryboard';
import type { StoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import type { CanvasBatchTableData } from '@/features/canvas/siqi/batch/types';
import type { BibleEntry } from '@/features/bible/types';
import type { QaDimension, QaFinding, QaRuleId } from '../domain/types';

export interface QaRuleContext {
  nodeId: string;
  table: CanvasBatchTableData;
  rows: StoryboardRow[];
  bibleEntries?: BibleEntry[];
}

export interface QaRule {
  id: QaRuleId;
  dimension: QaDimension;
  run(ctx: QaRuleContext): QaFinding[];
}

const SHOT_SIZE_RANK: Record<string, number> = {
  大远景: 0,
  远景: 1,
  全景: 2,
  中景: 3,
  中近景: 4,
  近景: 5,
  特写: 6,
  大特写: 7,
};

function shotSizeRank(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (Object.hasOwn(SHOT_SIZE_RANK, trimmed)) return SHOT_SIZE_RANK[trimmed];
  const normalized = trimmed.replace(/\s+/g, '');
  return Object.hasOwn(SHOT_SIZE_RANK, normalized) ? SHOT_SIZE_RANK[normalized] : undefined;
}

function findingId(ruleId: QaRuleId, nodeId: string, rowId: string, suffix: string): string {
  return `${ruleId}:${nodeId}:${rowId}:${suffix}`;
}

function tokenizeHandoff(text: string): string[] {
  return text
    .split(/[\s,.;:!?，。；：！？、\-_/]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function plotMentionsBible(plot: string, entries: readonly BibleEntry[]): boolean {
  const haystack = plot.toLocaleLowerCase();
  return entries.some((entry) => {
    const title = entry.title.trim().toLocaleLowerCase();
    if (title && haystack.includes(title)) return true;
    return entry.tags.some((tag) => {
      const token = tag.trim().toLocaleLowerCase();
      return token.length >= 2 && haystack.includes(token);
    });
  });
}

function rowMentionsCharacters(row: StoryboardRow): boolean {
  if (Array.isArray(row.characters) && row.characters.length > 0) return true;
  const combined = `${row.plotDescription} ${row.dialogue}`;
  return /角色|人物|主角|配角|他|她|登场/.test(combined);
}

const continuityShotSizeRule: QaRule = {
  id: 'continuity.adjacent-shot-size',
  dimension: 'continuity',
  run(ctx) {
    const findings: QaFinding[] = [];
    for (let index = 0; index < ctx.rows.length - 1; index += 1) {
      const left = ctx.rows[index];
      const right = ctx.rows[index + 1];
      const leftRank = shotSizeRank(left.shotSize);
      const rightRank = shotSizeRank(right.shotSize);
      if (leftRank === undefined || rightRank === undefined) continue;
      const jump = Math.abs(rightRank - leftRank);
      if (jump >= 3) {
        findings.push({
          id: findingId('continuity.adjacent-shot-size', ctx.nodeId, right.id, `${index}`),
          ruleId: 'continuity.adjacent-shot-size',
          dimension: 'continuity',
          severity: 'warning',
          message: `镜头 ${left.shotNumber}→${right.shotNumber} 景别从「${left.shotSize || '未知'}」跳到「${right.shotSize || '未知'}」（跨度 ${jump}），可能造成跳切感。`,
          nodeId: ctx.nodeId,
          rowId: right.id,
          shotNumber: right.shotNumber,
          evidence: { previousShotSize: left.shotSize, nextShotSize: right.shotSize, rankJump: jump },
        });
      }
    }
    return findings;
  },
};

const continuityDurationRule: QaRule = {
  id: 'continuity.adjacent-duration',
  dimension: 'continuity',
  run(ctx) {
    const findings: QaFinding[] = [];
    for (let index = 0; index < ctx.rows.length - 1; index += 1) {
      const left = ctx.rows[index];
      const right = ctx.rows[index + 1];
      const delta = Math.abs((right.durationSeconds || 0) - (left.durationSeconds || 0));
      const ratio = left.durationSeconds > 0 ? right.durationSeconds / left.durationSeconds : undefined;
      if (delta >= 5 || (ratio !== undefined && (ratio >= 2.5 || ratio <= 0.4))) {
        findings.push({
          id: findingId('continuity.adjacent-duration', ctx.nodeId, right.id, `${index}`),
          ruleId: 'continuity.adjacent-duration',
          dimension: 'continuity',
          severity: 'warning',
          message: `镜头 ${left.shotNumber}→${right.shotNumber} 时长从 ${left.durationSeconds}s 变为 ${right.durationSeconds}s，节奏跳变较大。`,
          nodeId: ctx.nodeId,
          rowId: right.id,
          shotNumber: right.shotNumber,
          evidence: { previousDurationSeconds: left.durationSeconds, nextDurationSeconds: right.durationSeconds, deltaSeconds: delta },
        });
      }
    }
    return findings;
  },
};

const continuityPlotHandoffRule: QaRule = {
  id: 'continuity.adjacent-plot-handoff',
  dimension: 'continuity',
  run(ctx) {
    const findings: QaFinding[] = [];
    for (let index = 0; index < ctx.rows.length - 1; index += 1) {
      const left = ctx.rows[index];
      const right = ctx.rows[index + 1];
      const handoff = left.continuityOut.trim();
      const nextPlot = right.plotDescription.trim();
      if (!handoff || !nextPlot) continue;
      const tokens = tokenizeHandoff(handoff);
      const linked = tokens.some((token) => nextPlot.includes(token));
      if (!linked) {
        findings.push({
          id: findingId('continuity.adjacent-plot-handoff', ctx.nodeId, right.id, `${index}`),
          ruleId: 'continuity.adjacent-plot-handoff',
          dimension: 'continuity',
          severity: 'info',
          message: `镜头 ${left.shotNumber} 的衔接「${handoff}」在镜头 ${right.shotNumber} 画面描述中未体现。`,
          nodeId: ctx.nodeId,
          rowId: right.id,
          shotNumber: right.shotNumber,
          evidence: { continuityOut: handoff, nextPlotPreview: nextPlot.slice(0, 120) },
        });
      }
    }
    return findings;
  },
};

const promptQualityRule: QaRule = {
  id: 'prompt-quality.image-generation-prompt',
  dimension: 'prompt-quality',
  run(ctx) {
    return ctx.rows.flatMap((row) => {
      const prompt = row.imageGenerationPrompt.trim();
      if (prompt.length >= 12) return [];
      return [{
        id: findingId('prompt-quality.image-generation-prompt', ctx.nodeId, row.id, 'prompt'),
        ruleId: 'prompt-quality.image-generation-prompt' as const,
        dimension: 'prompt-quality' as const,
        severity: prompt.length === 0 ? 'warning' as const : 'info' as const,
        message: prompt.length === 0
          ? `镜头 ${row.shotNumber} 缺少首帧生图提示词（imageGenerationPrompt）。`
          : `镜头 ${row.shotNumber} 首帧提示词过短（${prompt.length} 字），可能不足以稳定出图。`,
        nodeId: ctx.nodeId,
        rowId: row.id,
        shotNumber: row.shotNumber,
        evidence: { promptLength: prompt.length },
      }];
    });
  },
};

const bibleAlignmentRule: QaRule = {
  id: 'bible-alignment.plot-keywords',
  dimension: 'bible-alignment',
  run(ctx) {
    const entries = ctx.bibleEntries ?? loadBibleEntries();
    if (!entries.length) return [];
    return ctx.rows.flatMap((row) => {
      const plot = row.plotDescription.trim();
      if (plot.length < 8) return [];
      if (plotMentionsBible(plot, entries)) return [];
      return [{
        id: findingId('bible-alignment.plot-keywords', ctx.nodeId, row.id, 'bible'),
        ruleId: 'bible-alignment.plot-keywords' as const,
        dimension: 'bible-alignment' as const,
        severity: 'info' as const,
        message: `镜头 ${row.shotNumber} 剧情未引用已登记 bible 条目标题或标签（共 ${entries.length} 条）。`,
        nodeId: ctx.nodeId,
        rowId: row.id,
        shotNumber: row.shotNumber,
        evidence: { plotPreview: plot.slice(0, 120) },
      }];
    });
  },
};

const assetConsistencyRule: QaRule = {
  id: 'asset-consistency.character-bindings',
  dimension: 'asset-consistency',
  run(ctx) {
    return ctx.rows.flatMap((row) => {
      if (!rowMentionsCharacters(row)) return [];
      const bindings = normalizeStoryboardAssetBindings(row.assetBindings);
      const hasCharacter = bindings.some((binding) => binding.role === 'character');
      if (hasCharacter) return [];
      return [{
        id: findingId('asset-consistency.character-bindings', ctx.nodeId, row.id, 'asset'),
        ruleId: 'asset-consistency.character-bindings' as const,
        dimension: 'asset-consistency' as const,
        severity: 'warning' as const,
        message: `镜头 ${row.shotNumber} 文案涉及角色但未绑定 character 资产（assetBindings 为空或未含角色）。`,
        nodeId: ctx.nodeId,
        rowId: row.id,
        shotNumber: row.shotNumber,
        evidence: { bindingCount: bindings.length },
      }];
    });
  },
};

const RULES: readonly QaRule[] = [
  continuityShotSizeRule,
  continuityDurationRule,
  continuityPlotHandoffRule,
  promptQualityRule,
  bibleAlignmentRule,
  assetConsistencyRule,
];

export function listQaRules(): readonly QaRule[] {
  return RULES;
}

export function rulesForDimensions(dimensions: readonly QaDimension[]): QaRule[] {
  const wanted = new Set(dimensions);
  return RULES.filter((rule) => wanted.has(rule.dimension));
}

export function runQaRules(context: QaRuleContext, dimensions: readonly QaDimension[]): QaFinding[] {
  const rules = rulesForDimensions(dimensions);
  return rules.flatMap((rule) => rule.run(context));
}

export function storyboardRowsFromTable(_nodeId: string, table: CanvasBatchTableData): StoryboardRow[] {
  if (table.contentKind !== 'storyboard' && !table.storyboardRows?.length) return [];
  try {
    return mapBatchStoryboardRows(table);
  } catch {
    return [];
  }
}