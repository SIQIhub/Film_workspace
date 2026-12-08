import { useMemo, useState } from 'react';
import { CheckCircle2, Film, Radar, ShieldAlert, Sparkles, WandSparkles } from 'lucide-react';
import { UiButton, UiSelect } from '@/components/ui';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import type { ArtCritiqueReport } from '@/features/canvas/plugins/ai-art-critique/source/contracts';
import type { QaReport } from '@/features/qa/domain/types';
import {
  AIGC_QUALITY_GATE_THRESHOLD,
  evaluateCanvasAigcQualityGate,
  passGateAndSendToClipStudio,
  triggerTargetedInpaintRepair,
  type AigcGateDimensionKey,
  type AigcGateDimensionScore,
} from './aigcQualityGateModel';

function PentagonRadarSvg({ dimensions }: { dimensions: readonly AigcGateDimensionScore[] }) {
  const cx = 80;
  const cy = 80;
  const maxR = 56;

  const pointAt = (index: number, normalizedRadius: number): [number, number] => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / 5;
    return [
      Number((cx + Math.cos(angle) * maxR * normalizedRadius).toFixed(1)),
      Number((cy + Math.sin(angle) * maxR * normalizedRadius).toFixed(1)),
    ];
  };

  const ringPolygon = (r: number) =>
    [0, 1, 2, 3, 4]
      .map((idx) => pointAt(idx, r).join(','))
      .join(' ');

  const scorePolygon = dimensions
    .map((dim, idx) => pointAt(idx, dim.score).join(','))
    .join(' ');

  const thresholdPolygon = ringPolygon(AIGC_QUALITY_GATE_THRESHOLD);

  return (
    <svg
      viewBox="0 0 160 160"
      className="h-36 w-36 shrink-0"
      role="img"
      aria-label="5维AIGC审美与物理质检雷达图"
      data-testid="aigc-gate-radar-svg"
    >
      {[0.35, 0.68, 1].map((level) => (
        <polygon
          key={level}
          points={ringPolygon(level)}
          fill="none"
          stroke={level === 0.68 ? '#f59e0b' : 'currentColor'}
          strokeOpacity={level === 0.68 ? 0.65 : 0.16}
          strokeWidth={level === 0.68 ? 1.2 : 0.8}
          strokeDasharray={level === 0.68 ? '3 2' : undefined}
        />
      ))}

      {[0, 1, 2, 3, 4].map((idx) => {
        const [x, y] = pointAt(idx, 1);
        return (
          <line
            key={idx}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="currentColor"
            strokeOpacity={0.14}
            strokeWidth={0.8}
          />
        );
      })}

      <polygon
        points={thresholdPolygon}
        fill="none"
        stroke="#f59e0b"
        strokeOpacity={0.4}
        strokeWidth={1}
        strokeDasharray="3 2"
      />

      <polygon
        points={scorePolygon}
        fill="rgb(var(--accent-rgb))"
        fillOpacity={0.22}
        stroke="rgb(var(--accent-rgb))"
        strokeWidth={1.8}
      />

      {dimensions.map((dim, idx) => {
        const [x, y] = pointAt(idx, dim.score);
        return (
          <circle
            key={dim.key}
            cx={x}
            cy={y}
            r={3}
            fill={dim.passed ? 'rgb(var(--accent-rgb))' : 'rgb(var(--danger-rgb))'}
          />
        );
      })}
    </svg>
  );
}

export interface AigcQualityGatePanelProps {
  readonly nodes: readonly CanvasNode[];
  readonly initialTargetNodeId?: string | null;
  readonly qaReport?: QaReport | null;
  readonly artCritiqueReport?: ArtCritiqueReport | null;
  readonly manualOverrides?: Partial<Record<AigcGateDimensionKey, number>>;
  readonly compact?: boolean;
  readonly onActionComplete?: (action: 'repair' | 'send-to-clip') => void;
}

export function AigcQualityGatePanel({
  nodes,
  initialTargetNodeId = null,
  qaReport = null,
  artCritiqueReport = null,
  manualOverrides,
  compact = false,
  onActionComplete,
}: AigcQualityGatePanelProps) {
  const [selectedTargetId, setSelectedTargetId] = useState<string>(initialTargetNodeId ?? '');
  const [feedback, setFeedback] = useState<string>('');
  const [sendingToClip, setSendingToClip] = useState(false);

  const inspectableNodes = useMemo(
    () =>
      nodes.filter(
        (n) =>
          !n.hidden &&
          (n.type === CANVAS_NODE_TYPES.exportImage ||
            n.type === CANVAS_NODE_TYPES.imageEdit ||
            n.type === CANVAS_NODE_TYPES.upload ||
            n.type === CANVAS_NODE_TYPES.video ||
            n.type === CANVAS_NODE_TYPES.aiVideo),
      ),
    [nodes],
  );

  const evaluation = useMemo(
    () =>
      evaluateCanvasAigcQualityGate({
        nodes,
        targetNodeId: selectedTargetId || initialTargetNodeId || null,
        qaReport,
        artCritiqueReport,
        overrides: manualOverrides,
      }),
    [nodes, selectedTargetId, initialTargetNodeId, qaReport, artCritiqueReport, manualOverrides],
  );

  const handleRepair = () => {
    triggerTargetedInpaintRepair(evaluation);
    setFeedback('已将低于 0.68 阈值的定向修复提示词与目标节点注入右侧创作助手输入框。');
    onActionComplete?.('repair');
  };

  const handleSendToClip = async () => {
    setSendingToClip(true);
    try {
      const res = await passGateAndSendToClipStudio(evaluation);
      setFeedback(`门禁放行完成：已同步至剪辑台（当前时间线共 ${res.totalTrackClips} 个镜头片段）。`);
      onActionComplete?.('send-to-clip');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingToClip(false);
    }
  };

  return (
    <section
      className="rounded-2xl border border-[var(--line-strong)] bg-surface/90 p-3.5 text-xs"
      data-testid="aigc-quality-gate-panel"
      aria-label="0.68 art-critique 与 evaluate-aigc 质检门禁"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Radar className="h-4 w-4 text-accent" aria-hidden="true" />
          <span className="font-semibold text-text-dark">
            0.68 审美与 AIGC 质检门禁
          </span>
          <span className="rounded bg-[var(--hover)] px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
            {evaluation.evaluated ? '已对齐规则与视觉证据' : '待多模态审片'}
          </span>
        </div>

        <span
          data-testid="aigc-gate-verdict-badge"
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${
            evaluation.passed
              ? 'border-success/40 bg-success/12 text-success'
              : 'border-warning/45 bg-warning/14 text-warning'
          }`}
        >
          {evaluation.passed ? (
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
          )}
          <span>
            {evaluation.compositeScore.toFixed(2)} / {AIGC_QUALITY_GATE_THRESHOLD}
            {evaluation.passed ? ' · 达标放行' : ' · 待修复'}
          </span>
        </span>
      </div>

      {inspectableNodes.length > 0 && !initialTargetNodeId ? (
        <div className="mt-2.5 flex items-center gap-2">
          <span className="shrink-0 text-[11px] text-text-muted">评估对象</span>
          <UiSelect
            aria-label="选择 0.68 门禁评估节点"
            value={selectedTargetId}
            className="h-7 min-w-0 flex-1 text-[11px]"
            onChange={(e) => setSelectedTargetId(e.target.value)}
          >
            <option value="">整项目序列 ({inspectableNodes.length} 个媒体节点)</option>
            {inspectableNodes.map((n) => (
              <option key={n.id} value={n.id}>
                {String(n.data?.displayName || n.id)}
              </option>
            ))}
          </UiSelect>
        </div>
      ) : null}

      <div className={`mt-3 flex ${compact ? 'flex-col' : 'flex-col sm:flex-row'} items-center gap-3`}>
        <PentagonRadarSvg dimensions={evaluation.dimensions} />

        <div className="w-full min-w-0 flex-1 space-y-2">
          {evaluation.dimensions.map((dim) => (
            <div key={dim.key} className="space-y-0.5" data-testid={`gate-dim-${dim.key}`}>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-text-dark">{dim.label}</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    dim.passed ? 'text-accent' : 'text-danger'
                  }`}
                >
                  {dim.score.toFixed(2)}
                </span>
              </div>
              <div className="relative h-2 w-full overflow-hidden rounded-full bg-[var(--hover)]">
                <div
                  className={`h-full rounded-full transition-all ${
                    dim.passed ? 'bg-accent' : 'bg-danger'
                  }`}
                  style={{ width: `${Math.round(dim.score * 100)}%` }}
                />
                <span
                  aria-hidden="true"
                  title="0.68 质检门禁阈值线"
                  className="absolute inset-y-0 w-0.5 bg-warning"
                  style={{ left: '68%' }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {evaluation.failingDimensions.length > 0 ? (
        <div className="mt-2.5 rounded-lg border border-warning/30 bg-warning/[0.08] px-2.5 py-1.5 text-[11px] text-warning">
          <Sparkles className="mr-1 inline h-3 w-3" aria-hidden="true" />
          未达 0.68 维度：
          {evaluation.failingDimensions.map((d) => `${d.label} (${d.score.toFixed(2)})`).join('、')}
        </div>
      ) : null}

      <div className="mt-3 grid grid-cols-2 gap-2">
        <UiButton
          type="button"
          variant="secondary"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={handleRepair}
        >
          <WandSparkles className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
          定向重绘修复
        </UiButton>

        <UiButton
          type="button"
          variant="primary"
          size="sm"
          loading={sendingToClip}
          className="h-8 gap-1.5 text-xs"
          onClick={() => void handleSendToClip()}
        >
          <Film className="h-3.5 w-3.5" aria-hidden="true" />
          通过并送入剪辑台
        </UiButton>
      </div>

      {feedback ? (
        <p role="status" className="mt-2 text-[11px] leading-4 text-accent">
          {feedback}
        </p>
      ) : null}
    </section>
  );
}
