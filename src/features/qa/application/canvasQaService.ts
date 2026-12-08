import { CANVAS_NODE_TYPES, isEmptySceneAsset, type CanvasEdge, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { CANVAS_COMMAND_VERSION, type StoryboardTableRowInput } from '@/features/canvas/domain/canvasCommands';
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasBatchTableData } from '@/features/canvas/siqi/batch/types';
import { selectableStoryboardAssets, storyboardAssetTitle } from '@/features/canvas/siqi/batch/storyboard-assets';
import type { StoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import { ensureBibleStore, loadBibleEntries } from '@/features/bible/bibleRepository';
import { suggestAssetBindings } from '@/features/bible/asset-binding-advisor';
import type { BibleEntry } from '@/features/bible/types';
import {
  QA_DIMENSIONS,
  type QaApplyFixResult,
  type QaBibleAlignmentCandidate,
  type QaDimension,
  type QaFinding,
  type QaFixProposal,
  type QaGetReportInput,
  type QaInspectInput,
  type QaProposeFixInput,
  type QaProposeFixResult,
  type QaReport,
  type QaSuggestedBindingCandidate,
  summarizeQaFindings,
} from '../domain/types';
import {
  ensureQaReportStore,
  findLatestQaReportForNode,
  getQaReportById,
  listQaReports,
  upsertQaReport,
} from './qaReportRepository';
import { runQaRules, storyboardRowsFromTable } from './qaRuleRegistry';

export interface QaInspectDeps {
  nodes?: readonly CanvasNode[];
  bibleEntries?: readonly BibleEntry[];
  now?: () => number;
  id?: () => string;
}

export interface QaProposeFixDeps {
  reports?: readonly QaReport[];
  nodes?: readonly CanvasNode[];
  edges?: readonly CanvasEdge[];
  bibleEntries?: readonly BibleEntry[];
}

function defaultId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `qa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function batchTableData(node: CanvasNode): CanvasBatchTableData | undefined {
  const batchTable = node.data?.batchTable;
  return batchTable && typeof batchTable === 'object' ? batchTable as CanvasBatchTableData : undefined;
}

function isStoryboardBatchTable(node: CanvasNode): boolean {
  if (node.type !== CANVAS_NODE_TYPES.batchTable) return false;
  const table = batchTableData(node);
  if (!table) return false;
  return table.contentKind === 'storyboard' || Boolean(table.storyboardRows?.length);
}

function resolveInspectNodes(input: QaInspectInput, nodes: readonly CanvasNode[]): CanvasNode[] {
  const storyboardTables = nodes.filter(isStoryboardBatchTable);
  if (input.scope === 'nodes') {
    const requested = new Set((input.nodeIds ?? []).filter(Boolean));
    if (!requested.size) return [];
    const matchedTables = storyboardTables.filter((node) => requested.has(node.id));
    const matchedStandalone = nodes.filter(
      (node) => !node.hidden && requested.has(node.id) && !isStoryboardBatchTable(node),
    );
    return [...matchedTables, ...matchedStandalone];
  }
  const faceTaggedAssets = nodes.filter((node) => {
    if (node.hidden || isStoryboardBatchTable(node)) return false;
    const raw = node.data as Record<string, unknown>;
    if (raw.assetType !== 'character' && !isEmptySceneAsset(raw)) return false;
    return typeof raw.detectedFaceCount === 'number' || Boolean(raw.qaFaceIssue || raw.qaFaceCheckError);
  });
  return [...storyboardTables, ...faceTaggedAssets];
}

function inspectStandaloneCanvasNode(node: CanvasNode, dimensions: readonly QaDimension[]): QaFinding[] {
  const findings: QaFinding[] = [];
  const raw = node.data as Record<string, unknown>;
  const label = String(raw.displayName || node.id.slice(0, 6));

  if (dimensions.includes('prompt-quality') && (node.type === CANVAS_NODE_TYPES.imageEdit || node.type === CANVAS_NODE_TYPES.aiVideo)) {
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    if (prompt.length > 0 && prompt.length < 8) {
      findings.push({
        id: `prompt-quality.image-generation-prompt:${node.id}:standalone:0`,
        ruleId: 'prompt-quality.image-generation-prompt',
        dimension: 'prompt-quality',
        severity: 'warning',
        message: `节点「${label}」的生成提示词过短（${prompt.length} 字），建议补充景别、主体特征与光影描述。`,
        nodeId: node.id,
        rowId: node.id,
        shotNumber: 1,
        evidence: { promptLength: prompt.length, promptPreview: prompt },
      });
    }
  }

  const assetType = raw.assetType;
  const detectedFaceCount = typeof raw.detectedFaceCount === 'number' ? raw.detectedFaceCount : undefined;
  const qaFaceIssue = typeof raw.qaFaceIssue === 'string' && raw.qaFaceIssue.trim() ? raw.qaFaceIssue.trim() : null;

  if ((assetType === 'character' || isEmptySceneAsset(raw)) && dimensions.includes('asset-consistency') && typeof raw.qaFaceCheckError === 'string') {
    findings.push({
      id: `asset-consistency.face-check:${node.id}`, ruleId: 'asset-consistency.character-bindings',
      dimension: 'asset-consistency', severity: 'warning', message: raw.qaFaceCheckError,
      nodeId: node.id, rowId: node.id, shotNumber: 1, evidence: { assetType },
    });
  } else if (assetType === 'character' && raw.voiceOnly !== true && (qaFaceIssue || detectedFaceCount === 0)) {
    if (dimensions.includes('asset-consistency')) {
      findings.push({
        id: `asset-consistency.character-face:${node.id}:standalone:0`,
        ruleId: 'asset-consistency.character-bindings',
        dimension: 'asset-consistency',
        severity: 'error',
        message: qaFaceIssue || `角色资产「${label}」未检测到清晰人脸，建议重抽角色设定图。`,
        nodeId: node.id,
        rowId: node.id,
        shotNumber: 1,
        evidence: { assetType: 'character', detectedFaceCount: detectedFaceCount ?? 0, qaFaceIssue },
      });
    }
  } else if (isEmptySceneAsset(raw) && (qaFaceIssue || (typeof detectedFaceCount === 'number' && detectedFaceCount > 0))) {
    const targetDim: QaDimension | null = dimensions.includes('asset-consistency')
      ? 'asset-consistency'
      : dimensions.includes('prompt-quality')
        ? 'prompt-quality'
        : null;
    if (targetDim) {
      findings.push({
        id: `asset-consistency.scene-empty:${node.id}:standalone:0`,
        ruleId: 'prompt-quality.image-generation-prompt',
        dimension: targetDim,
        severity: 'warning',
        message: qaFaceIssue || `无人空镜场景「${label}」检测到人物穿帮（detectedFaceCount=${detectedFaceCount ?? 1}），建议重抽纯净空镜。`,
        nodeId: node.id,
        rowId: node.id,
        shotNumber: 1,
        evidence: { assetType: 'scene', detectedFaceCount: detectedFaceCount ?? 1, qaFaceIssue },
      });
    }
  }

  return findings;
}

function normalizeDimensions(dimensions?: readonly QaDimension[]): QaDimension[] {
  if (!dimensions?.length) return [...QA_DIMENSIONS];
  const allowed = new Set(QA_DIMENSIONS);
  return dimensions.filter((dimension): dimension is QaDimension => allowed.has(dimension));
}

export async function inspect(input: QaInspectInput, deps: QaInspectDeps = {}): Promise<QaReport> {
  if (typeof indexedDB !== 'undefined') {
    await ensureQaReportStore().catch(() => undefined);
    if (!deps.bibleEntries) await ensureBibleStore().catch(() => undefined);
  }
  const nodes = deps.nodes ?? useCanvasStore.getState().nodes;
  const dimensions = normalizeDimensions(input.dimensions);
  const targets = resolveInspectNodes(input, nodes);
  const findings = targets.flatMap((node) => {
    const table = batchTableData(node);
    if (!table) return inspectStandaloneCanvasNode(node, dimensions);
    const rows = storyboardRowsFromTable(node.id, table);
    if (!rows.length) return [];
    return runQaRules({
      nodeId: node.id,
      table,
      rows,
      bibleEntries: deps.bibleEntries ? [...deps.bibleEntries] : undefined,
    }, dimensions);
  });
  const report: QaReport = {
    id: deps.id?.() ?? defaultId(),
    createdAt: deps.now?.() ?? Date.now(),
    scope: input.scope,
    nodeIds: targets.map((node) => node.id),
    dimensions,
    findings,
    summary: summarizeQaFindings(findings),
  };
  try {
    upsertQaReport(report);
  } catch {
    // ignore storage errors in headless environments without IndexedDB
  }
  return report;
}

export async function getReport(input: QaGetReportInput): Promise<QaReport | null> {
  await ensureQaReportStore();
  if (input.reportId) {
    return getQaReportById(input.reportId) ?? null;
  }
  if (input.nodeId) {
    return findLatestQaReportForNode(input.nodeId) ?? null;
  }
  return null;
}

const SHOT_SIZE_ORDER = ['大远景', '远景', '全景', '中景', '中近景', '近景', '特写', '大特写'] as const;

function lookupShotSizeRank(value: string): number | undefined {
  const normalized = value.trim().replace(/\s+/g, '');
  const index = SHOT_SIZE_ORDER.indexOf(normalized as (typeof SHOT_SIZE_ORDER)[number]);
  return index >= 0 ? index : undefined;
}

function recommendedBridgeShotSize(previousShotSize: string, nextShotSize: string): string {
  const leftRank = lookupShotSizeRank(previousShotSize);
  const rightRank = lookupShotSizeRank(nextShotSize);
  if (leftRank === undefined || rightRank === undefined) return '中景';
  const midpoint = Math.round((leftRank + rightRank) / 2);
  return SHOT_SIZE_ORDER[Math.max(0, Math.min(SHOT_SIZE_ORDER.length - 1, midpoint))] ?? '中景';
}

function computeSmoothDurationSeconds(prev: number, curr: number): number {
  if (!(prev > 0)) return Math.max(1, Math.min(Math.round(curr || 4), 4));
  const lower = Math.max(1, Math.ceil(prev - 4), Math.ceil(prev * 0.45));
  const upper = Math.max(lower, Math.min(Math.floor(prev + 4), Math.floor(prev * 2.4)));
  if (curr < lower) return lower;
  if (curr > upper) return upper;
  return Math.max(1, Math.round((prev + curr) / 2));
}

function buildSuggestedImagePrompt(row?: StoryboardRow): string {
  const framing = [row?.shotSize?.trim(), row?.camera?.trim()].filter(Boolean).join('，') || '中景平视';
  const plot = row?.plotDescription?.trim() || '';
  const existingPrompt = row?.imageGenerationPrompt?.trim() || '';
  const characterNames = Array.isArray(row?.characters)
    ? row.characters
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>;
            const label = rec.name ?? rec.characterName ?? rec.label;
            return typeof label === 'string' ? label.trim() : '';
          }
          return '';
        })
        .filter((name) => Boolean(name) && !plot.includes(name))
    : [];
  const subject = plot || existingPrompt || '主体姿态与场景空间关系清晰明确';
  const characterClause = characterNames.length ? `角色：${characterNames.join('、')}` : '';
  const existingClause = existingPrompt && plot && !plot.includes(existingPrompt) ? `画面要素：${existingPrompt}` : '';
  const atmosphere = row?.lightingAndAtmosphere?.trim() || '自然电影布光，景深层次清晰，高细节分镜首帧构图';
  return [framing, characterClause, subject, existingClause, atmosphere].filter(Boolean).join('，');
}

function collectCharacterBindingCandidates(
  plotText: string,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  bibleEntries: readonly BibleEntry[],
): QaSuggestedBindingCandidate[] {
  const candidates: QaSuggestedBindingCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const assetNode of selectableStoryboardAssets(nodes, edges, [], '', 'character')) {
    const key = `node:${assetNode.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    candidates.push({
      role: 'character',
      nodeId: assetNode.id,
      label: storyboardAssetTitle(assetNode),
      reason: '画布已就绪角色资产节点，可绑定至分镜行 assetBindings（role=character）',
    });
  }

  const entryById = new Map(bibleEntries.map((entry) => [entry.id, entry]));
  for (const suggestion of suggestAssetBindings(plotText, bibleEntries, 4)) {
    const entry = entryById.get(suggestion.entryId);
    const key = `bible:${suggestion.entryId}`;
    if (!entry || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const role = suggestion.role === 'character' || suggestion.role === 'environment' || suggestion.role === 'prop'
      ? suggestion.role
      : 'style';
    candidates.push({
      role,
      bibleEntryId: entry.id,
      label: entry.title,
      reason: suggestion.reason,
    });
  }

  if (!candidates.some((item) => item.role === 'character')) {
    for (const entry of bibleEntries.filter((candidate) => candidate.kind === 'character').slice(0, 3)) {
      const key = `bible:${entry.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      candidates.push({
        role: 'character',
        bibleEntryId: entry.id,
        label: entry.title,
        reason: `世界观已登记角色条目“${entry.title}”，建议关联对应角色参考卡`,
      });
    }
  }

  return candidates.slice(0, 6);
}

function collectBibleAlignmentCandidates(bibleEntries: readonly BibleEntry[]): QaBibleAlignmentCandidate[] {
  const priority: Record<BibleEntry['kind'], number> = {
    character: 0,
    scene: 1,
    world: 2,
    prop: 3,
    other: 4,
  };
  return [...bibleEntries]
    .sort((left, right) => priority[left.kind] - priority[right.kind] || left.title.localeCompare(right.title))
    .slice(0, 4)
    .map((entry) => ({
      entryId: entry.id,
      kind: entry.kind,
      title: entry.title,
      tags: entry.tags.slice(0, 5),
    }));
}

function buildProposalForFinding(
  finding: QaFinding,
  reportId: string | undefined,
  ctx: {
    nodes: readonly CanvasNode[];
    edges: readonly CanvasEdge[];
    bibleEntries: readonly BibleEntry[];
  },
): QaFixProposal {
  const node = finding.nodeId ? ctx.nodes.find((candidate) => candidate.id === finding.nodeId) : undefined;
  const table = node ? batchTableData(node) : undefined;
  const rows = node && table ? storyboardRowsFromTable(node.id, table) : [];
  const rowIndex = rows.findIndex((candidate) => (
    (finding.rowId && candidate.id === finding.rowId)
    || (!finding.rowId && finding.shotNumber != null && candidate.shotNumber === finding.shotNumber)
  ));
  const row = rowIndex >= 0 ? rows[rowIndex] : undefined;
  const previousRow = rowIndex > 0 ? rows[rowIndex - 1] : undefined;
  const shotLabel = row?.shotNumber ?? finding.shotNumber ?? '目标';
  const target = {
    ...(finding.nodeId ? { nodeId: finding.nodeId } : {}),
    ...(row?.id ? { rowId: row.id } : finding.rowId ? { rowId: finding.rowId } : {}),
    ...((row?.shotNumber ?? finding.shotNumber) != null ? { shotNumber: row?.shotNumber ?? finding.shotNumber } : {}),
  };
  const proposalId = `fix:${finding.id}`;

  switch (finding.ruleId) {
    case 'prompt-quality.image-generation-prompt': {
      const suggestedPrompt = buildSuggestedImagePrompt(row);
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'prompt-edit',
        title: `补全镜头 ${shotLabel} 首帧生图提示词`,
        summary: '根据本镜景别、机位、剧情与氛围组装完整首帧生图提示词（仅生成文本修改提案，不自动提交生图）。',
        rationale: '过短或缺失的 imageGenerationPrompt 容易导致首帧构图、主体姿态与光线漂移。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        proposedText: suggestedPrompt,
        ...(node && row ? {
          rowPatch: {
            nodeId: node.id,
            rowId: row.id,
            shotNumber: row.shotNumber,
            fields: { imageGenerationPrompt: suggestedPrompt },
          },
          followUpToolHint: {
            toolName: 'canvas_command',
            commandType: 'storyboard.table.update',
            note: '需用户确认/审批后，用 storyboard.table.update 更新目标行的 imageGenerationPrompt；禁止自动调用 generation.submit。',
          },
        } : {}),
      };
    }

    case 'bible-alignment.plot-keywords': {
      const bibleCandidates = collectBibleAlignmentCandidates(ctx.bibleEntries);
      const basePlot = row?.plotDescription?.trim()
        || (typeof finding.evidence?.plotPreview === 'string' ? finding.evidence.plotPreview.trim() : '')
        || '本镜画面动作';
      const anchorLabels = bibleCandidates
        .map((entry) => entry.title.trim() || entry.tags[0]?.trim() || '')
        .filter(Boolean)
        .slice(0, 2);
      const alignedPlot = anchorLabels.length
        ? `${basePlot}（设定锚点：${anchorLabels.join('、')}）`
        : basePlot;
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'prompt-edit',
        title: `对齐镜头 ${shotLabel} 的世界观设定关键词`,
        summary: anchorLabels.length
          ? `建议在画面描述中显式补入已登记设定关键词（${anchorLabels.join('、')}），保持术语一致。`
          : '建议将镜头剧情描述对齐至项目世界观（bible）中的标准角色、场景或道具名称。',
        rationale: '显式引用 bible 条目标题或标签有助于后续提示词生成与资产检索保持同一设定口径。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        proposedText: alignedPlot,
        bibleCandidates,
        ...(node && row && anchorLabels.length ? {
          rowPatch: {
            nodeId: node.id,
            rowId: row.id,
            shotNumber: row.shotNumber,
            fields: { plotDescription: alignedPlot },
          },
          followUpToolHint: {
            toolName: 'canvas_command',
            commandType: 'storyboard.table.update',
            note: '需用户确认/审批后，用 storyboard.table.update 写回对齐后的 plotDescription。',
          },
        } : {}),
      };
    }

    case 'asset-consistency.character-bindings': {
      const plotContext = [row?.plotDescription, row?.dialogue, finding.message].filter(Boolean).join(' ');
      const bindingCandidates = collectCharacterBindingCandidates(plotContext, ctx.nodes, ctx.edges, ctx.bibleEntries);
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'add-binding',
        title: `为镜头 ${shotLabel} 补充角色参考资产绑定`,
        summary: bindingCandidates.length
          ? `发现 ${bindingCandidates.length} 个候选角色/设定参考（${bindingCandidates.map((item) => item.label).join('、')}），建议经确认后绑定至该分镜行。`
          : '当前画布暂无已就绪角色参考卡，建议先创建或连接角色资产卡（role=character）后再绑定到分镜行。',
        rationale: '涉及角色的镜头未绑定 character 参考资产时，跨镜头人物五官与服饰一致性难以保障。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        bindingCandidates,
        followUpToolHint: {
          toolName: 'canvas_command',
          commandType: 'edge.connect',
          note: '请先向用户确认目标角色参考节点，再经审批连接参考资产或在分镜表中绑定角色，不自动重生成。',
        },
      };
    }

    case 'continuity.adjacent-shot-size': {
      const previousShotSize = typeof finding.evidence?.previousShotSize === 'string' && finding.evidence.previousShotSize.trim()
        ? finding.evidence.previousShotSize.trim()
        : (previousRow?.shotSize?.trim() || '远景');
      const nextShotSize = typeof finding.evidence?.nextShotSize === 'string' && finding.evidence.nextShotSize.trim()
        ? finding.evidence.nextShotSize.trim()
        : (row?.shotSize?.trim() || '特写');
      const bridgeShotSize = recommendedBridgeShotSize(previousShotSize, nextShotSize);
      const suggestedBridgePrompt = `过渡桥接镜头（${bridgeShotSize}）：承接上一镜「${previousShotSize}」空间关系，平滑过渡至下一镜「${nextShotSize}」主体焦点，保持轴线与光线一致。`;
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'bridge',
        title: `为镜头 ${shotLabel} 规划「${bridgeShotSize}」景别过渡桥接`,
        summary: `相邻镜头从「${previousShotSize}」跳至「${nextShotSize}」跨度较大，建议插入「${bridgeShotSize}」桥接镜头或柔化景别落差。`,
        rationale: '跨 3 级以上的景别硬切容易造成空间方位断裂，补充中间景别或动作动势桥接可缓解跳切感。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        proposedText: suggestedBridgePrompt,
        bridgeHint: {
          previousShotSize,
          nextShotSize,
          recommendedBridgeShotSize: bridgeShotSize,
          suggestedBridgePrompt,
        },
        followUpToolHint: {
          toolName: 'canvas_command',
          commandType: 'storyboard.table.update',
          note: '由用户确认采用“插入桥接分镜行”或“调整当前镜景别”后，再经审批执行 storyboard.table.update。',
        },
      };
    }

    case 'continuity.adjacent-plot-handoff': {
      const handoff = typeof finding.evidence?.continuityOut === 'string' && finding.evidence.continuityOut.trim()
        ? finding.evidence.continuityOut.trim()
        : (previousRow?.continuityOut?.trim() || '上一镜动作延续');
      const currentPlot = row?.plotDescription?.trim()
        || (typeof finding.evidence?.nextPlotPreview === 'string' ? finding.evidence.nextPlotPreview.trim() : '');
      const bridgedPlot = currentPlot ? `承接「${handoff}」，${currentPlot}` : `承接「${handoff}」进入本镜动作`;
      const suggestedBridgePrompt = `衔接桥接：承接上一镜「${handoff}」的视线与动作动势，自然落入本镜画面。`;
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'bridge',
        title: `补齐镜头 ${shotLabel} 对上一镜「${handoff}」的衔接描述`,
        summary: `建议在本镜画面描述中显式承接上一镜的「${handoff}」衔接线索，保证动作与镜头动势连贯。`,
        rationale: '上一镜声明的 continuityOut 未在下一镜描述中呼应时，生图/生视频容易丢失衔接动势。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        proposedText: bridgedPlot,
        bridgeHint: {
          continuityHandoff: handoff,
          suggestedBridgePrompt,
        },
        ...(node && row ? {
          rowPatch: {
            nodeId: node.id,
            rowId: row.id,
            shotNumber: row.shotNumber,
            fields: { plotDescription: bridgedPlot },
          },
          followUpToolHint: {
            toolName: 'canvas_command',
            commandType: 'storyboard.table.update',
            note: '需用户确认/审批后，用 storyboard.table.update 更新目标行的 plotDescription。',
          },
        } : {}),
      };
    }

    case 'continuity.adjacent-duration': {
      const previousDurationSeconds = typeof finding.evidence?.previousDurationSeconds === 'number'
        ? finding.evidence.previousDurationSeconds
        : (previousRow?.durationSeconds ?? 4);
      const currentDurationSeconds = typeof finding.evidence?.nextDurationSeconds === 'number'
        ? finding.evidence.nextDurationSeconds
        : (row?.durationSeconds ?? 6);
      const recommendedDurationSeconds = computeSmoothDurationSeconds(previousDurationSeconds, currentDurationSeconds);
      return {
        id: proposalId,
        findingId: finding.id,
        ...(reportId ? { reportId } : {}),
        ruleId: finding.ruleId,
        dimension: finding.dimension,
        kind: 'trim',
        title: `修剪/平滑镜头 ${shotLabel} 时长节奏（${currentDurationSeconds}s → ${recommendedDurationSeconds}s）`,
        summary: `上一镜时长为 ${previousDurationSeconds}s，建议将本镜计划时长由 ${currentDurationSeconds}s 调整为 ${recommendedDurationSeconds}s 以平抑节奏突变。`,
        rationale: '相邻镜头时长落差过大易破坏叙事呼吸感，可先调整分镜计划时长或在剪辑轨修剪片段，无需付费重新生成。',
        target,
        requiresApproval: true,
        triggersPaidGeneration: false,
        trimHint: {
          previousDurationSeconds,
          currentDurationSeconds,
          recommendedDurationSeconds,
        },
        ...(node && row ? {
          rowPatch: {
            nodeId: node.id,
            rowId: row.id,
            shotNumber: row.shotNumber,
            fields: { durationSeconds: recommendedDurationSeconds },
          },
          followUpToolHint: {
            toolName: 'canvas_command',
            commandType: 'storyboard.table.update',
            note: '需用户确认/审批后，用 storyboard.table.update 更新目标行的 durationSeconds。',
          },
        } : {}),
      };
    }
  }
}

/**
 * Generate structured, non-destructive fix proposals for one or more QA findings.
 * Never mutates canvas state and never triggers paid generation.
 */
export async function proposeFix(
  input: QaProposeFixInput,
  deps: QaProposeFixDeps = {},
): Promise<QaProposeFixResult> {
  const requestedIds = Array.from(new Set([
    ...(typeof input.findingId === 'string' && input.findingId.trim() ? [input.findingId.trim()] : []),
    ...(Array.isArray(input.findingIds)
      ? input.findingIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
      : []),
  ]));
  if (!requestedIds.length) {
    throw new Error('qa.proposeFix requires findingId or non-empty findingIds.');
  }

  await ensureQaReportStore();
  if (!deps.bibleEntries) await ensureBibleStore().catch(() => undefined);

  const storedReports = input.reportId
    ? (() => {
        const match = getQaReportById(input.reportId);
        return match ? [match] : [];
      })()
    : listQaReports();
  const candidateReports: QaReport[] = deps.reports?.length
    ? [
        ...(input.reportId ? deps.reports.filter((report) => report.id === input.reportId) : deps.reports),
        ...storedReports,
      ]
    : storedReports;

  const canvasState = useCanvasStore.getState();
  const ctx = {
    nodes: deps.nodes ?? canvasState.nodes,
    edges: deps.edges ?? canvasState.edges,
    bibleEntries: deps.bibleEntries ? [...deps.bibleEntries] : loadBibleEntries(),
  };

  const proposals: QaFixProposal[] = [];
  const notFoundFindingIds: string[] = [];

  for (const findingId of requestedIds) {
    let matchedFinding: QaFinding | undefined;
    let matchedReportId: string | undefined;
    for (const report of candidateReports) {
      const found = report.findings.find((item) => item.id === findingId);
      if (found) {
        matchedFinding = found;
        matchedReportId = report.id;
        break;
      }
    }
    if (!matchedFinding) {
      notFoundFindingIds.push(findingId);
      continue;
    }
    proposals.push(buildProposalForFinding(matchedFinding, matchedReportId, ctx));
  }

  return { proposals, notFoundFindingIds };
}

export function canApplyFix(proposal: QaFixProposal): boolean {
  return Boolean(proposal.rowPatch && proposal.triggersPaidGeneration === false);
}

/**
 * Apply a user-confirmed safe non-paid storyboard row patch through `canvasCommandRegistry`
 * (`storyboard.table.update`, UI origin). Never calls paid generation or channel submission.
 */
export async function applyFix(proposal: QaFixProposal): Promise<QaApplyFixResult> {
  if (!proposal.rowPatch || proposal.triggersPaidGeneration !== false) {
    return {
      ok: false,
      applied: false,
      error: '该修复提案需人工或经 Agent 审批逐步处理，不支持一键写入。',
    };
  }
  const { nodeId, rowId, fields } = proposal.rowPatch;
  const node = useCanvasStore.getState().nodes.find((candidate) => candidate.id === nodeId);
  const table = node ? batchTableData(node) : undefined;
  if (!node || !table) {
    return { ok: false, applied: false, error: `分镜表节点 ${nodeId} 不存在。` };
  }
  const rows = storyboardRowsFromTable(node.id, table);
  if (!rows.some((row) => row.id === rowId)) {
    return { ok: false, applied: false, error: `分镜行 ${rowId} 不存在。` };
  }

  const updatedRows: StoryboardTableRowInput[] = rows.map((row) => ({
    id: row.id,
    shotNumber: row.shotNumber,
    plotDescription: row.id === rowId && fields.plotDescription !== undefined ? fields.plotDescription : row.plotDescription,
    imageGenerationPrompt: row.id === rowId && fields.imageGenerationPrompt !== undefined ? fields.imageGenerationPrompt : row.imageGenerationPrompt,
    videoMotionPrompt: row.id === rowId && fields.videoMotionPrompt !== undefined ? fields.videoMotionPrompt : row.videoMotionPrompt,
    dialogue: row.dialogue,
    shotSize: row.id === rowId && fields.shotSize !== undefined ? fields.shotSize : row.shotSize,
    camera: row.camera,
    motion: row.motion,
    durationSeconds: row.id === rowId && fields.durationSeconds !== undefined ? fields.durationSeconds : row.durationSeconds,
    ...(row.imagePromptTemplateVariables ? { imagePromptTemplateVariables: row.imagePromptTemplateVariables } : {}),
  }));

  const { canvasCommandRegistry } = await import('@/features/canvas/application/canvasCommandService');
  const result = await canvasCommandRegistry.executeApproved(
    {
      type: 'storyboard.table.update',
      version: CANVAS_COMMAND_VERSION,
      input: { nodeId, rows: updatedRows },
    },
    canvasCommandRegistry.getRevision(),
    'ui',
  );
  if (!result.ok) {
    return { ok: false, applied: false, error: result.error.message };
  }
  return {
    ok: true,
    applied: true,
    nodeId,
    rowId,
    revisionAfter: result.revisionAfter,
  };
}
