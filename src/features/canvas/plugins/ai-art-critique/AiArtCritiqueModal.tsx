import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from 'antd';
import { X, Image as ImageIcon, FileText, CheckCircle2, LoaderCircle, RefreshCw, ScanEye } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AppModal } from '@/features/canvas/siqi/app-modal';
import { useChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { AigcQualityGatePanel } from '@/features/review/AigcQualityGatePanel';
import { useCanvasStore } from '@/stores/canvasStore';
import { pluginTheme as theme } from '../shared/theme';
import { usePluginMedia } from '../shared/useMedia';
import type { SourceNode } from '../shared/sourceNode';
import { cancelArtCritique, runArtCritique } from './execution';
import { repairIssueTarget, layoutArtCritiqueLabels, ART_CRITIQUE_CATEGORY_COLORS } from './source/annotation';
import { CritiqueOverlay, ArtCritiqueProgress, IssueDetailView, ReportSummary, OptionCard, FilterChip, IssueCard } from './source/ai-art-critique-report';
import { artCritiqueSourceFingerprint, artCritiqueStageLabel, artCritiqueCategoryLabel, type ArtCritiqueCategory, type ArtCritiqueNodeState, type ArtCritiquePipelineStage } from './source/contracts';
const CATEGORIES: ArtCritiqueCategory[] = ['composition', 'color', 'lighting', 'proportion', 'other'];
function Callout({ title, children }: { tone: string; title: string; children: ReactNode }) { return <div className="rounded-lg border p-3 text-xs" style={{ borderColor: theme.node.edge }} role="status"><strong>{title}</strong><div>{children}</div></div>; }
function EmptyState({ title, className = '' }: { title: string; className?: string; size?: string; icon?: unknown }) { return <div className={`p-5 text-center text-sm ${className}`} style={{ color: theme.node.muted }}>{title}</div>; }
export function AiArtCritiqueModal({ nodeId, input, inputError = '', state, enabled, selectedCritiqueModel, onModelChange, open, onClose }: { nodeId: string; input?: SourceNode; inputError?: string; state: ArtCritiqueNodeState; enabled: boolean; selectedCritiqueModel: string; onModelChange: (id: string) => void; open: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    const canvasNodes = useCanvasStore(s => (open ? s.nodes : EMPTY_CRITIQUE_NODES));
    const models = useChatModelCatalog().filter(model => model.supportsMultimodal && model.supportsTools);
    const currentFingerprint = input ? artCritiqueSourceFingerprint(input) : '';
    const stale = Boolean(state.report && (!currentFingerprint || state.report.sourceFingerprint !== currentFingerprint));
    const visibleState = stale && state.status !== 'running' ? { ...state, status: 'stale' as const } : state;
    const running = state.status === 'running';
    const preview = usePluginMedia(input?.metadata?.storageKey);
    const previewUrl = preview.url;
    const [previewError, setPreviewError] = useState('');
    const inputProblem = inputError || preview.error || previewError;
    const [localError, setLocalError] = useState('');
    const [filter, setFilter] = useState<ArtCritiqueCategory | 'all'>('all');
    const [view, setView] = useState<'overview' | 'detail'>('overview');
    const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
    const [hoveredIssueId, setHoveredIssueId] = useState<string | null>(null);
    const draftReportVisible = running && Boolean(state.report && state.report.sourceFingerprint === currentFingerprint);
    const issues = visibleState.report?.issues || [];
    const reportOptions = visibleState.report?.options || [];
    const repairedIssues = useMemo(() => issues.map(repairIssueTarget), [issues]);
    const visibleIssues = filter === 'all' ? repairedIssues : repairedIssues.filter(issue => issue.category === filter);
    const detailIssue = repairedIssues.find(issue => issue.id === selectedIssueId) || null;
    const detailIndex = detailIssue ? repairedIssues.findIndex(issue => issue.id === detailIssue.id) : -1;
    const hoveredIssue = repairedIssues.find(issue => issue.id === hoveredIssueId) || null;
    const focusedIssue = view === 'detail' ? detailIssue : hoveredIssue;
    const overlayIssues = running || stale || !focusedIssue ? [] : [focusedIssue];
    const labelPlacements = layoutArtCritiqueLabels(overlayIssues);
    const issueNumberById = new Map(repairedIssues.map((issue, index) => [issue.id, index + 1]));
    const progressStage: ArtCritiquePipelineStage = visibleState.analysisStage || 'preparing';
    const modelStatusColor = theme.node.muted;
    const modelInlineLabel = running ? '正在分析' : visibleState.report?.modelLabel || '';
    const close = () => onClose();
    const openIssue = (id: string) => { setSelectedIssueId(id); setHoveredIssueId(null); setView('detail'); };
    const backToOverview = () => { setSelectedIssueId(null); setHoveredIssueId(null); setView('overview'); };
    const runReview = async (resume = false) => { setLocalError(''); try { await runArtCritique(nodeId, resume); } catch (error) { setLocalError(error instanceof Error ? error.message : String(error)); } };
    return (
        <AppModal
            open={open}
            title={null}
            closable={false}
            width="min(1240px, calc(100vw - 32px))"
            centered
            destroyOnHidden={false}
            onCancel={close}
            footer={null}
            className="art-critique-modal canvas-plugin-surface"
            flush
        >
            <div className="flex h-[min(820px,calc(100dvh-32px))] max-h-[calc(100dvh-32px)] min-h-0 flex-col overflow-hidden rounded-[var(--r-lg)]" style={{ background: theme.node.panel, color: theme.node.text }}>
                <header className="flex shrink-0 items-center gap-3 border-b px-5 py-4" style={{ borderColor: theme.node.edge }}>
                    <span className="grid size-9 shrink-0 place-items-center rounded-[var(--r-md)]" style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}>
                        <ScanEye className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                            <h2 className="truncate text-base font-semibold">{t("canvasA.artCritique.title")}</h2>
                            {visibleState.report ? (
                                <span className="shrink-0 rounded-full px-2 py-0.5 text-[var(--fs-micro)] font-semibold" style={{ background: "color-mix(in oklch, var(--status-success) 12%, transparent)", color: "var(--status-success)" }}>
                                    {visibleState.report.issues.length ? t("canvasA.artCritique.issueCount", { count: visibleState.report.issues.length }) : reportOptions.length ? t("canvasA.artCritique.optionCount", { count: reportOptions.length }) : t("canvasA.artCritique.noKeyIssues")}
                                </span>
                            ) : null}
                        </div>
                        <div className="mt-0.5 truncate text-xs" style={{ color: theme.node.muted }}>
                            {t("canvasA.artCritique.subtitle", { title: input?.title || t("canvasA.artCritique.waitingInput") })}
                        </div>
                    </div>
                    <div className="hidden shrink-0 items-center gap-2 sm:flex">
                        <span className="text-xs" style={{ color: theme.node.muted }}>
                            {running
                                ? artCritiqueStageLabel(visibleState.analysisStage)
                                : visibleState.status === "completed" && !stale
                                  ? t("canvasA.artCritique.statusCompleted")
                                  : visibleState.status === "stale"
                                    ? t("canvasA.artCritique.statusStale")
                                    : visibleState.status === "failed"
                                      ? t("canvasA.artCritique.statusFailed")
                                      : t("canvasA.artCritique.statusIdle")}
                        </span>
                    </div>
                    <Button type="text" icon={<X size={16} />} onClick={close} aria-label={t("canvasA.artCritique.close")} />
                </header>

                <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,1.45fr)_minmax(360px,.85fr)]">
                    <section className="flex h-[min(48dvh,520px)] min-h-[300px] min-w-0 flex-col gap-3 border-b p-4 lg:h-auto lg:min-h-0 lg:border-b-0 lg:border-r" style={{ borderColor: theme.node.edge }}>
                        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[var(--r-lg)] border p-2" style={{ borderColor: theme.node.edge, background: theme.node.fill }}>
                            {previewUrl ? (
                                <img src={previewUrl} alt={input?.title || t("canvasA.artCritique.inputImage")} className="max-h-full max-w-full rounded-[var(--r-md)] object-contain shadow-[var(--shadow-md)]" draggable={false} onError={() => setPreviewError('图片原件加载失败，请检查素材')} />
                            ) : (
                                <EmptyState size="compact" icon={ImageIcon} title={inputProblem || (input ? t("canvasA.assetPreview.imageLoading") : t("canvasA.artCritique.noInput"))} />
                            )}
                            {overlayIssues.length && previewUrl ? <CritiqueOverlay issues={overlayIssues} issueNumberById={issueNumberById} selectedIssueId={overlayIssues[0]?.id || null} labelPlacements={labelPlacements} onSelect={openIssue} /> : null}
                        </div>
                        <div className="flex shrink-0 items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="truncate text-sm font-semibold">{input?.title || t("canvasA.artCritique.waitingInput")}</div>

                            </div>
                            {visibleState.report?.issues.length ? (
                                <span className="shrink-0 rounded-full px-2 py-1 text-[var(--fs-micro)] font-semibold" style={{ background: "color-mix(in oklch, var(--workspace-accent) 12%, transparent)", color: "var(--workspace-accent)" }}>
                                    {view === "detail" && detailIssue && detailIndex >= 0 ? t("canvasA.artCritique.issuePosition", { index: detailIndex + 1, total: repairedIssues.length }) : t("canvasA.artCritique.issueCount", { count: visibleState.report.issues.length })}
                                </span>
                            ) : null}
                        </div>
                    </section>

                    <aside className="min-h-0 flex-1 overflow-y-auto" data-canvas-wheel-scroll>
                        <div className="flex min-h-full flex-col gap-4 p-4">
                            
                            
                            {inputProblem && <div role="alert" className="text-xs" style={{ color: "var(--status-warning)" }}>{inputProblem}</div>}
                            {running || visibleState.status === "running" ? <ArtCritiqueProgress stage={progressStage} theme={theme} /> : null}
                            {draftReportVisible && visibleState.status === "running" && visibleState.report ? (
                                <Callout tone="info" title={t("canvasA.artCritique.draftTitle")}>
                                    {t("canvasA.artCritique.draftBody")}
                                </Callout>
                            ) : null}
                            {!enabled && !visibleState.report ? (
                                <Callout tone="warning" title={t("canvasA.artCritique.pluginDisabledTitle")}>
                                    {t("canvasA.artCritique.pluginDisabledBody")}
                                </Callout>
                            ) : null}
                            {visibleState.status === "stale" ? (
                                <Callout tone="warning" title={t("canvasA.artCritique.staleTitle")}>
                                    {t("canvasA.artCritique.staleBody")}
                                </Callout>
                            ) : null}
                            {localError || visibleState.errorMessage ? (
                                <Callout tone="error" title={t("canvasA.artCritique.failedTitle")}>
                                    {localError || visibleState.errorMessage}
                                </Callout>
                            ) : null}

                            {view === "detail" && detailIssue ? (
                                <IssueDetailView
                                    issue={detailIssue}
                                    issueIndex={detailIndex}
                                    total={repairedIssues.length}
                                    isDraft={draftReportVisible && visibleState.status === "running"}
                                    promptStatus={draftReportVisible && visibleState.status === "running" ? "pending" : detailIssue.editPrompt?.trim() ? "ready" : "unavailable"}
                                    theme={theme}
                                    onBack={backToOverview}
                                    onPrevious={() => detailIndex > 0 && setSelectedIssueId(repairedIssues[detailIndex - 1].id)}
                                    onNext={() => detailIndex >= 0 && detailIndex < repairedIssues.length - 1 && setSelectedIssueId(repairedIssues[detailIndex + 1].id)}
                                />
                            ) : (
                                <>
                                    {visibleState.report ? (
                                        <ReportSummary report={visibleState.report} theme={theme} isDraft={draftReportVisible && visibleState.status === "running"} />
                                    ) : (
                                        <EmptyState className="my-auto" size="compact" icon={FileText} title={t("canvasA.artCritique.noReport")} />
                                    )}

                                    {visibleState.report && !visibleState.report.issues.length ? (
                                        <div
                                            className="flex items-start gap-3 rounded-[var(--r-lg)] border px-3 py-3 text-sm"
                                            style={{ borderColor: "color-mix(in oklch, var(--status-success) 35%, transparent)", background: "color-mix(in oklch, var(--status-success) 8%, transparent)" }}
                                        >
                                            <CheckCircle2 className="mt-0.5 size-4 shrink-0" style={{ color: "var(--status-success)" }} aria-hidden="true" />
                                            <div>
                                                <div className="font-semibold">{t("canvasA.artCritique.noPriorityIssues")}</div>
                                                <div className="mt-1 text-xs leading-5" style={{ color: theme.node.muted }}>
                                                    {reportOptions.length ? t("canvasA.artCritique.optionsNotErrors", { count: reportOptions.length }) : t("canvasA.artCritique.noIssuesExplain")}
                                                </div>
                                            </div>
                                        </div>
                                    ) : null}

                                    {reportOptions.length ? (
                                        <section className="flex flex-col gap-2">
                                            <div className="flex items-center justify-between gap-3">
                                                <h3 className="m-0 text-sm font-semibold">{t("canvasA.artCritique.options")}</h3>
                                                <span className="text-xs" style={{ color: theme.node.muted }}>
                                                    {t("canvasA.artCritique.optionsNote")}
                                                </span>
                                            </div>
                                            <div className="flex flex-col gap-2">
                                                {reportOptions.map((option) => (
                                                    <OptionCard key={option.id} option={option} theme={theme} />
                                                ))}
                                            </div>
                                        </section>
                                    ) : null}

                                    {visibleState.report?.issues.length ? (
                                        <section className="flex flex-col gap-2">
                                            <div className="flex items-center justify-between gap-3">
                                                <h3 className="m-0 text-sm font-semibold">{t("canvasA.artCritique.keyIssues")}</h3>
                                                <span className="text-xs" style={{ color: theme.node.muted }}>
                                                    {t("canvasA.artCritique.visibleCount", { visible: visibleIssues.length, total: visibleState.report.issues.length })}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-1 overflow-x-auto pb-1" role="group" aria-label={t("canvasA.artCritique.filterLabel")}>
                                                <FilterChip label={t("canvasA.toolPicker.all")} active={filter === "all"} onClick={() => setFilter("all")} />
                                                {CATEGORIES.map((category) => (
                                                    <FilterChip key={category} label={artCritiqueCategoryLabel(category)} active={filter === category} color={ART_CRITIQUE_CATEGORY_COLORS[category]} onClick={() => setFilter(category)} />
                                                ))}
                                            </div>
                                            {visibleIssues.length ? (
                                                <div className="overflow-hidden rounded-[var(--r-lg)] border" style={{ borderColor: theme.node.edge, background: theme.node.panel }}>
                                                    {visibleIssues.map((issue, index) => (
                                                        <IssueCard key={issue.id} issue={issue} index={issueNumberById.get(issue.id) || index + 1} selected={false} theme={theme} onClick={() => openIssue(issue.id)} onHover={setHoveredIssueId} />
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="rounded-[var(--r-lg)] border border-dashed px-3 py-6 text-center text-xs" style={{ borderColor: theme.node.edge, color: theme.node.muted }}>
                                                    {t("canvasA.artCritique.filterEmpty")}
                                                </div>
                                            )}
                                        </section>
                                    ) : null}
                                </>
                            )}

                            <AigcQualityGatePanel
                                nodes={canvasNodes}
                                initialTargetNodeId={input?.id ?? null}
                                artCritiqueReport={visibleState.report ?? null}
                                compact
                                onActionComplete={() => close()}
                            />

                            <div className="sticky bottom-0 z-10 -mx-4 mt-auto flex flex-wrap items-center gap-2 border-t px-4 py-2" style={{ borderColor: theme.node.edge, background: theme.node.panel }}>
                                <div className="min-w-0 flex-1 basis-full truncate text-[var(--fs-micro)] sm:basis-auto" title={modelInlineLabel} style={{ color: modelStatusColor }}>
                                    {modelInlineLabel}
                                </div>
                                <select aria-label="审美分析模型" className="canvas-plugin-model" value={selectedCritiqueModel} disabled={running || !enabled} onChange={event => onModelChange(event.target.value)}>
                                    <option value="">选择视觉模型</option>
                                    {models.map(model => <option key={model.id} value={model.id} disabled={!model.usable}>{model.modelLabel}</option>)}
                                </select>
                                <div className="ml-auto flex shrink-0 items-center gap-2">
                                    {running ? (
                                        <Button type="text" size="small" onClick={() => cancelArtCritique(nodeId)}>
                                            {t("canvasA.artCritique.cancel")}
                                        </Button>
                                    ) : null}
                                    {!running && state.lastRunId && state.status !== "completed" && !stale && state.lastRunModel === selectedCritiqueModel ? <Button size="small" disabled={!input || !enabled || Boolean(inputProblem)} onClick={() => void runReview(true)}>{t("canvasA.artCritique.resume")}</Button> : null}
                                    <Button
                                        type="primary"
                                        size="small"
                                        className="shrink-0"
                                        icon={running ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                                        loading={running}
                                        disabled={running || !input || !enabled || !selectedCritiqueModel || Boolean(inputProblem)}
                                        onClick={() => void runReview()}
                                    >
                                        {visibleState.report ? t("canvasA.artCritique.rerun") : t("canvasA.artCritique.start")}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </aside>
                </div>
            </div>
        </AppModal>
    );
}
const EMPTY_CRITIQUE_NODES: never[] = [];
