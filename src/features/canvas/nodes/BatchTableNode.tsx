import { memo, useEffect, useMemo, useState } from 'react';
import '../siqi/batch/batch.css';
import '../siqi/batch/batch-composer.css';
import { Handle, Position, useReactFlow, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { Rows3, Play, Square, Plus, Minus } from 'lucide-react';
import { Button } from 'antd';
import { useCanvasStore } from '@/stores/canvasStore';
import { getChannelJobAsync, subscribeChannelJob } from '@/features/channels/runtime/channelExecution';
import { useProjectStore } from '@/stores/projectStore';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { useCanvasUiStore } from '../state/canvasUiStore';
import { AssetPickerDialog } from '@/features/assets/ui/AssetPickerDialog';
import { CANVAS_NODE_TYPES } from '../domain/canvasNodes';
import { resolveNodeDisplayName } from '../domain/nodeDisplay';
import { NodeFrame, resolveNodeBox } from '../ui/NodeFrame';
import { SafeNodeToolbar } from '../ui/SafeNodeToolbar';
import { CanvasBatchTableNodeContent, SCRIPT_ASPECT_RATIOS } from '../siqi/batch/canvas-batch-table-node';
import { canvasThemes, useActiveTheme } from '../siqi/siqi-theme';
import { ImageModelControls } from '../composer/ImageParams';
import { useImageModelCatalog } from '../application/modelCatalog';
import { batchData, sourceBatchNode, sourceBatchEdge } from '../siqi/batch/hostGraph';
import { insertBatchRow, batchReferenceColumns, defaultBatchReferenceColumns, moveBatchReferenceCell, removeLastBatchReferenceColumn, reorderBatchReferenceColumns } from '../siqi/batch/canvas-batch-table';
import { patchBatchTable, fillBatchColumns, setBatchReference } from '../siqi/batch/hostActions';
import { createBatchStoryboard } from '../siqi/batch/hostStoryboard';
import { createBatchVideoDrafts } from '../siqi/batch/hostStoryboardVideos';
import { useVideoModelCatalog } from '../application/videoModelCatalog';
import { StoryboardAssetsCell } from '../siqi/batch/storyboard-assets-cell';
import { StoryboardAssetPickerModal } from '../siqi/batch/storyboard-asset-picker-modal';
import { normalizeStoryboardAssetBindings, type StoryboardAssetBinding } from '../siqi/batch/storyboard-assets';
import { SiqiComponentsProvider } from '../siqi/SiqiComponentsProvider';
import { createStoryboardRow, type StoryboardRow } from '../siqi/batch/storyboard-model';
import { importProjectMedia } from '@/features/workbench/application/importWorkbenchResult';
import { insertCharacterCards } from '@/features/characters/application/characterCanvasActions';
import { BatchVideoTable } from '../siqi/batch/BatchVideoTable';
import { isBatchVideoOperation } from '../siqi/batch/mediaKitBatch';
import { BatchStoryboardImport } from '../siqi/batch/BatchStoryboardImport';
import { startBatchGeneration, stopBatchGeneration, retryBatchItem, refreshBatchResults, resumeBatchGeneration } from '../siqi/batch/hostGeneration';
import { BatchGenerationSettingsDialog, applyBatchGenerationSettings } from '../siqi/batch/BatchGenerationSettingsDialog';
import { canvasEventBus } from '../application/canvasServices';
import { extractStyleNodeInfo, isStyleAnnotationNode, confirmAssetOrganize, syncStoryboardVisualStyleNode } from '../application/canvasProductionWorkflows';
import { stripLegacyRoleMarkup } from '../application/prompts/productionPrompts';
import { createPortal } from 'react-dom';
import { X as CloseIcon, ArrowRight as ArrowRightIcon } from 'lucide-react';
import { StoryboardScriptNodeView, StoryboardStylePreview, useStoryboardVisualStyles } from './StoryboardScriptNodeView';

export const BatchTableNode = memo(({ id, selected, width, height }: NodeProps) => {
  const nodes = useCanvasStore(state => state.nodes), edges = useCanvasStore(state => state.edges);
  const node = nodes.find(node => node.id === id)!, data = batchData(node)!;
  const theme = canvasThemes[useActiveTheme()], update = useCanvasStore(state => state.updateNodeData);
  const [error, setError] = useState('');
  const [cell, setCell] = useState<{ row: string; column: number } | null>(null);
  const [settings, setSettings] = useState<{ rows?: string[]; projectId: string | null } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [creatingScript, setCreatingScript] = useState(false);
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [scriptModalStyleOpen, setScriptModalStyleOpen] = useState(false);
  const [scriptModalActiveRowId, setScriptModalActiveRowId] = useState<string | null>(null);
  const [assetRow, setAssetRow] = useState<{ rowId: string; projectId: string | null } | null>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const catalog = useImageModelCatalog(), fallback = catalog.find(entry => entry.usable);
  const videoCatalog = useVideoModelCatalog();
  const modalStyleOptions = useStoryboardVisualStyles();
  const config = data.modelConfig || (fallback ? { entryId: fallback.id, ratio: 'auto', extraParams: {} } : null);
  const flow = useReactFlow(), internals = useUpdateNodeInternals();
  const characters = useCharacterLibraryStore(state => state.characters);
  const originalNodes = useMemo(() => nodes.map(node => sourceBatchNode(node, nodes, edges)), [nodes, edges, characters]);
  const originalEdges = useMemo(() => edges.map(sourceBatchEdge), [edges]);
  const dto = originalNodes.find(node => node.id === id)!;
  const fallbackTable = useMemo(() => ({
    operation: 'creative' as const,
    globalPrompt: '',
    referenceColumns: defaultBatchReferenceColumns(),
    textColumns: [],
    rows: [],
    storyboardRows: [],
  }), []);
  const batch = data.generationBatches?.at(-1), table = data.batchTable ?? fallbackTable;
  const videoMode = isBatchVideoOperation(table.operation);
  const locked = node.draggable === false || data.enabled === false;
  const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : cause == null ? '' : String(cause));
  const patch = (next: Parameters<typeof patchBatchTable>[1]) => { try { patchBatchTable(id, next); } catch (cause) { report(cause); } };
  const run = (rows?: string[]) => { setError(''); setSettings({ rows, projectId: useProjectStore.getState().currentProjectId }); };
  const bindings = (rowId: string) => normalizeStoryboardAssetBindings((table.storyboardRows?.find(row => row && typeof row === 'object' && 'id' in row && row.id === rowId) as Partial<StoryboardRow> | undefined)?.assetBindings);
  const saveBindings = (rowId: string, nextBindings: StoryboardAssetBinding[]) => {
    const current = useCanvasStore.getState().nodes.find(node => node.id === id), currentTable = batchData(current)?.batchTable;
    if (useProjectStore.getState().currentProjectId !== assetRow?.projectId || !currentTable?.rows.some(row => row.id === rowId) || current?.draggable === false || current?.data.enabled === false) throw new Error('分镜或画布已改变，请重新选择素材');
    const snapshots = currentTable.storyboardRows || [];
    const existing = snapshots.find(row => row && typeof row === 'object' && 'id' in row && row.id === rowId) as Partial<StoryboardRow> | undefined;
    const next = { ...createStoryboardRow(currentTable.rows.findIndex(row => row.id === rowId) + 1), ...existing, id: rowId, assetBindings: nextBindings };
    patchBatchTable(id, { storyboardRows: existing ? snapshots.map(row => row === existing ? next : row) : [...snapshots, next] });
  };
  const projectId = useProjectStore(state => state.currentProjectId);
  const orphanJobs = JSON.stringify((data.generationBatches || []).filter(batch => batch.mode === 'batch_video' && batch.projectId === projectId)
    .flatMap(batch => batch.items.filter(item => item.taskId && (item.costUncertain || ['waiting','running','submitting','queued'].includes(item.status))
      && !nodes.some(node => node.id === item.nodeId)).map(item => item.taskId)));
  useEffect(() => {
    let current = true;
    const refresh = () => { if (current && useProjectStore.getState().currentProjectId === projectId) refreshBatchResults(id); };
    const stops = (JSON.parse(orphanJobs) as string[]).map(job => {
      const stop = subscribeChannelJob(job, refresh);
      void getChannelJobAsync(job).then(refresh).catch(refresh);
      return stop;
    });
    return () => { current = false; stops.forEach(stop => stop()); };
  }, [id, projectId, orphanJobs]);
  useEffect(() => { refreshBatchResults(id); }, [nodes, id]);
  useEffect(() => canvasEventBus.subscribe('script-node/maximize', ({ nodeId }) => {
    if (nodeId === id) setScriptModalOpen(true);
  }), [id]);
  useEffect(() => () => useCanvasUiStore.getState().clearBatchScroll(id), [id]);
  useEffect(() => { internals(id); }, [id, internals, table.rows, table.referenceColumns, table.textColumns, scroll]);
  const isStoryboardScript = !videoMode && (table.contentKind === 'storyboard' || (!data.batchTable && String(data.displayName ?? '').includes('分镜脚本')));
  const scriptMinBox = isStoryboardScript && table.rows.length === 0
    ? { minWidth: 240, minHeight: 240 }
    : isStoryboardScript
      ? { minWidth: 720, minHeight: 480 }
      : { minWidth: 900, minHeight: 360 };
  const box = isStoryboardScript && table.rows.length === 0
    ? { width: Math.max(240, Math.min(width ?? 240, 420)), height: Math.max(240, Math.min(height ?? 240, 420)) }
    : isStoryboardScript
      ? { width: Math.max(720, width ?? 720), height: Math.max(480, height ?? 480) }
      : resolveNodeBox(CANVAS_NODE_TYPES.batchTable, width, height, scriptMinBox);
  const hasWaitingItems = Boolean(batch?.items.some(item => item.status === 'waiting'));
  const showBottomToolbar = !isStoryboardScript && (!videoMode || hasWaitingItems || Boolean(error));
  return <SiqiComponentsProvider>
    <NodeFrame type={CANVAS_NODE_TYPES.batchTable} title={resolveNodeDisplayName(node.type, data)} icon={<Rows3 />} selected={selected}
      onRename={displayName => update(id, { displayName })} {...box} resize={scriptMinBox}
      variant="media" className={isStoryboardScript ? undefined : 'node-frame--batch'} bodyClassName="siqi-batch-content">
      {videoMode ? <BatchVideoTable id={id} table={table} nodes={nodes} batches={data.generationBatches || []} disabled={locked || preparing} patch={patch}
        run={rows => { setError(''); setPreparing(true); void startBatchGeneration(id, rows).catch(report).finally(() => setPreparing(false)); }}
        retry={(batch, item) => { try { retryBatchItem(id, batch, item); } catch (cause) { report(cause); } }}
        report={report} focus={resultId => { useCanvasStore.getState().setSelectedNode(resultId); void flow.fitView({nodes:[{id:resultId}],duration:250,maxZoom:1}); }} /> : isStoryboardScript ? (
        <StoryboardScriptNodeView
          id={id}
          data={data}
          table={table}
          nodes={nodes}
          edges={edges}
          selected={Boolean(selected)}
          readOnly={locked}
          onPatchTable={patch}
          onPatchData={nextPatch => update(id, nextPatch)}
          onOpenFullscreen={() => setScriptModalOpen(true)}
          renderStoryboardAssets={rowId => <StoryboardAssetsCell nodes={nodes} edges={edges} bindings={bindings(rowId)} disabled={locked || creatingScript} onEdit={() => setAssetRow({ rowId, projectId: useProjectStore.getState().currentProjectId })} />}
          onReportError={report}
          errorMessage={error}
        />
      ) : <CanvasBatchTableNodeContent node={dto} nodes={originalNodes} connections={originalEdges} theme={theme} batch={batch} readOnly={locked}
        onPatchTable={patch}
        onAddRow={after => { const inserted = insertBatchRow(table, after); if (inserted) { patch({ rows: inserted.rows }); return inserted.row.id; } }}
        onRemoveRow={rowId => patch({ rows: table.rows.filter(row => row.id !== rowId) })}
        onUpdateRow={(rowId, change) => patch({ rows: table.rows.map(row => {
          if (row.id !== rowId) return row;
          const changed = { ...row, ...change, inputChanged: Boolean(row.outputNodeId) || row.inputChanged };
          if (table.contentKind === 'storyboard') {
            if (change.prompt !== undefined) changed.cells = { ...changed.cells, 'storyboard-videoMotionPrompt': change.prompt };
            else if (change.cells?.['storyboard-videoMotionPrompt'] !== undefined) changed.prompt = change.cells['storyboard-videoMotionPrompt'];
          }
          return changed;
        }) })}
        onFillRows={() => { try { fillBatchColumns(id); } catch (cause) { report(cause); } }} onGenerate={run}
        creatingStoryboard={creatingScript}
        onCreateStoryboard={() => { if (creatingScript) return; setError(''); setCreatingScript(true); void createBatchVideoDrafts(id, { catalog: videoCatalog }).catch(report).finally(() => setCreatingScript(false)); }}
        renderStoryboardAssets={table.contentKind === 'storyboard' ? rowId => <StoryboardAssetsCell nodes={nodes} edges={edges} bindings={bindings(rowId)} disabled={locked || creatingScript} onEdit={() => setAssetRow({ rowId, projectId: useProjectStore.getState().currentProjectId })} /> : undefined}
        onRetryItem={(batchId, itemId) => { try { retryBatchItem(id, batchId, itemId); } catch (cause) { report(cause); } }}
        onAddReferenceColumn={() => { const columns = batchReferenceColumns(table); if (columns.length < 10) patch({ referenceColumns: [...columns, { id: crypto.randomUUID(), label: `参考图 ${columns.length + 1}` }] }); }}
        onRemoveReferenceColumn={() => { const next = removeLastBatchReferenceColumn(table); if (next) patch(next); }}
        onReorderReferenceColumns={(from, to) => patch(reorderBatchReferenceColumns(table, from, to))}
        onMoveReferenceCell={(row, column, target, targetColumn) => patch(moveBatchReferenceCell(table, row, column, target, targetColumn))}
        onPickReference={(row, column) => setCell({ row, column })}
        onUploadReference={(row, column, file) => void setBatchReference(id, row, column, file).catch(report)}
        onRemoveReference={(row, column) => void setBatchReference(id, row, column, null).catch(report)}
        onScrollChange={next => { setScroll(next); useCanvasUiStore.getState().setBatchScroll(id, next); }}
        onFocusOutput={resultId => { useCanvasStore.getState().setSelectedNode(resultId); void flow.fitView({ nodes: [{ id: resultId }], duration: 250, maxZoom: 1 }); }}
        scriptOverview={{
          visualStyle: typeof data.visualStyle === 'string' ? data.visualStyle : '',
          aspectRatio: typeof data.aspectRatio === 'string' ? data.aspectRatio : '',
          musicStyle: typeof data.musicStyle === 'string' ? data.musicStyle : '',
          requirements: typeof data.requirements === 'string' ? data.requirements : '',
        }}
        onPatchScriptOverview={patchOverview => update(id, patchOverview)} />}
      {!videoMode && !isStoryboardScript && (table.textColumns || []).map((column, index) => <Handle key={column.id} type="target" id={`batch-text:${column.id}`} position={Position.Left}
        aria-label={`${column.label}连线点`} style={{ top: 140 + (batchReferenceColumns(table).length + index) * 40, left: -18 }} />)}
    </NodeFrame>
    {showBottomToolbar && <SafeNodeToolbar nodeId={id} position={Position.Bottom} isVisible={selected} offset={16} isComposer>
      <div className="node-composer node-composer--media node-composer--batch" style={{ minHeight: 0 }}>
        {(!videoMode || hasWaitingItems) && <div className="node-composer__bar" style={{ borderTop: 0 }}>
          {!videoMode && <div className="node-composer__params">
            <ImageModelControls catalog={catalog} value={config} nodeId={id} iconOnly onChange={modelConfig => update(id, { modelConfig })} />
            <BatchStoryboardImport nodeId={id} disabled={locked} />
            {table.contentKind === 'storyboard' && <Button size="small" disabled={locked || creatingScript} onClick={() => { try { createBatchStoryboard(id); } catch (cause) { report(cause); } }}>创建分镜图</Button>}
            <Button size="small" icon={<Plus size={14} />} disabled={locked || (table.textColumns?.length || 0) >= 4}
              onClick={() => patch({ textColumns: [...(table.textColumns || []), { id: crypto.randomUUID(), label: `文字 ${(table.textColumns?.length || 0) + 1}` }] })}>文字列</Button>
            <Button size="small" aria-label="减少文字列" icon={<Minus size={14} />} disabled={locked || !table.textColumns?.length} onClick={() => patch({ textColumns: table.textColumns?.slice(0, -1) })} />
          </div>}
          {hasWaitingItems && <>
            <Button icon={<Play size={14} />} disabled={locked} onClick={() => resumeBatchGeneration(id)}>继续等待项</Button>
            <Button icon={<Square size={14} />} onClick={() => stopBatchGeneration(id)}>停止剩余任务</Button>
          </>}
        </div>}
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      </div>
    </SafeNodeToolbar>}
    {cell && <AssetPickerDialog source="canvas" accept={['image']} remaining={{ image: 1 }} onClose={() => setCell(null)}
      onPick={assets => { if (assets[0]) void setBatchReference(id, cell.row, cell.column, assets[0]).catch(report); }} />}
    {settings && <BatchGenerationSettingsDialog data={data} nodeId={id} busy={preparing} error={error} onClose={() => setSettings(null)}
      onConfirm={confirmed => {
        if (preparing) return;
        setPreparing(true);
        void (async () => {
          applyBatchGenerationSettings(id, confirmed, settings.projectId);
          await startBatchGeneration(id, settings.rows);
          setSettings(null);
        })().catch(report).finally(() => setPreparing(false));
      }} />}
    {assetRow && <StoryboardAssetPickerModal nodes={nodes} edges={edges} bindings={bindings(assetRow.rowId)} shotNumber={table.rows.findIndex(row => row.id === assetRow.rowId) + 1}
      onClose={() => setAssetRow(null)} onSave={value => saveBindings(assetRow.rowId, value)}
      onImport={async assets => {
        if (!assetRow.projectId || useProjectStore.getState().currentProjectId !== assetRow.projectId) throw new Error('画布已改变');
        const imported = [];
        for (const asset of assets) {
          if (useProjectStore.getState().currentProjectId !== assetRow.projectId) throw new Error('画布已改变');
          const nodeId = await importProjectMedia({ kind: asset.kind, source: asset.source }, { name: asset.name, assetMetadata: asset.metadata, assetId: asset.id, origin: asset.origin }, assetRow.projectId);
          const importedNode = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
          if (importedNode) imported.push(importedNode);
        }
        return imported;
      }} onImportCharacters={async values => {
        if (useProjectStore.getState().currentProjectId !== assetRow.projectId) throw new Error('画布已改变');
        const ids = await insertCharacterCards(values);
        return useCanvasStore.getState().nodes.filter(node => ids.includes(node.id));
      }} />}
    {scriptModalOpen && typeof document !== 'undefined' && createPortal((() => {
      const connectedStyle = edges.filter(edge => edge.target === id).map(edge => nodes.find(node => node.id === edge.source)).find(isStyleAnnotationNode);
      const currentVisualStyle = connectedStyle ? extractStyleNodeInfo(connectedStyle).styleLabel : String(data.visualStyle ?? '').trim();
      const currentStyle = modalStyleOptions.find(style => connectedStyle?.data.visualStyleMaterialId ? style.id === connectedStyle.data.visualStyleMaterialId : style.name === currentVisualStyle);
      const currentAspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio ? data.aspectRatio : '16:9';
      const currentMusicStyle = typeof data.musicStyle === 'string' ? data.musicStyle : '';
      const totalSeconds = table.rows.reduce<number>((sum, row) => {
        const raw = String(row.cells?.['storyboard-durationSeconds'] ?? '6').replace(/[^\d.]/g, '');
        const n = Number(raw);
        return sum + (Number.isFinite(n) && n > 0 ? Math.round(n) : 6);
      }, 0);
      return (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="分镜脚本编辑"
          data-testid="storyboard-script-fullscreen-modal"
          className="nodrag nopan fixed inset-0 z-[1300] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => { setScriptModalStyleOpen(false); setScriptModalOpen(false); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              setScriptModalStyleOpen(false);
              setScriptModalOpen(false);
            }
          }}
        >
          <div
            className="relative flex h-[min(92vh,880px)] w-[min(96vw,1440px)] flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#16171a] text-[#e6e6e6] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.07] px-5">
              <span className="text-[14px] font-semibold text-white">分镜脚本编辑</span>
              <button
                type="button"
                aria-label="关闭分镜脚本编辑"
                className="grid size-7 place-items-center rounded-lg text-[#949494] transition-colors hover:bg-white/10 hover:text-white"
                onClick={() => { setScriptModalStyleOpen(false); setScriptModalOpen(false); }}
              >
                <CloseIcon className="size-4" />
              </button>
            </div>

            {/* Meta controls: Row 1 画面风格 + 画面比例, Row 2 音乐风格 (matches Fig 4 & Fig 5) */}
            <div className="relative flex shrink-0 flex-col gap-2.5 border-b border-white/[0.07] px-5 py-3">
              <div className="flex items-center gap-3">
                <div className="flex h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#1d1e22] px-3">
                  <span className="shrink-0 text-xs text-[#8e8e93]">画面风格</span>
                  {currentVisualStyle ? (
                    <span className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/12 bg-[#2a2b30] pl-1.5 pr-1 text-xs font-medium text-white">
                      <StoryboardStylePreview style={currentStyle} className="size-4 rounded-[3px] object-cover" />
                      <span>{currentVisualStyle}</span>
                      <button
                        type="button"
                        aria-label="清除全屏画面风格"
                        className="grid size-4 place-items-center rounded text-white/60 hover:bg-white/15 hover:text-white"
                        onClick={() => update(id, { visualStyle: '' })}
                      >
                        <CloseIcon className="size-3" />
                      </button>
                    </span>
                  ) : null}
                  <button
                    type="button"
                    data-testid="fullscreen-open-style-grid"
                    aria-label="选择画面风格"
                    className="grid size-6 place-items-center rounded-md text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white"
                    onClick={() => setScriptModalStyleOpen((v) => !v)}
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>

                <div className="flex h-9 shrink-0 items-center gap-2">
                  <span className="text-xs text-[#8e8e93]">画面比例</span>
                  <select
                    aria-label="全屏画面比例"
                    value={currentAspectRatio}
                    onChange={(event) => update(id, { aspectRatio: event.target.value })}
                    className="h-9 w-[124px] rounded-lg border border-white/[0.08] bg-[#1d1e22] px-2.5 text-xs text-white outline-none focus:border-white/25"
                  >
                    {SCRIPT_ASPECT_RATIOS.map((ratio) => (
                      <option key={ratio.value} value={ratio.value}>{ratio.label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex h-9 items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#1d1e22] px-3">
                <span className="shrink-0 text-xs text-[#8e8e93]">音乐风格</span>
                <input
                  aria-label="全屏音乐风格"
                  value={currentMusicStyle}
                  onChange={(event) => update(id, { musicStyle: event.target.value })}
                  placeholder="输入音乐风格"
                  className="h-full min-w-0 flex-1 bg-transparent text-xs text-white outline-none placeholder:text-[#636369]"
                />
              </div>

              {/* Visual style grid popover (live from MaterialLibraryStore + syncs 画风节点) */}
              {scriptModalStyleOpen ? (
                <div
                  data-testid="fullscreen-style-grid-popover"
                  className="absolute left-5 top-[50px] z-30 w-[400px] rounded-2xl border border-white/12 bg-[#232429] p-3 shadow-2xl"
                >
                  <div className="grid grid-cols-4 gap-2.5">
                    {modalStyleOptions.map((style) => {
                      const active = currentVisualStyle === style.name;
                      return (
                        <button
                          key={style.id}
                          type="button"
                          className={`group flex flex-col items-center gap-1.5 rounded-xl p-1 text-center transition-all ${
                            active ? 'bg-[#00c1cd]/15 ring-1 ring-[#00c1cd]' : 'hover:bg-white/[0.06]'
                          }`}
                          onClick={() => {
                            syncStoryboardVisualStyleNode(id, style.name, style.prompt, style.id);
                            setScriptModalStyleOpen(false);
                          }}
                        >
                          <div className="relative aspect-[3/4] w-full overflow-hidden rounded-lg border border-white/10 bg-black">
                            <StoryboardStylePreview style={style} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
                          </div>
                          <span className="w-full truncate text-[11px] font-medium text-[#e6e6e6]">{style.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>

            {/* 7-column table (matches Fig 4: NO 8th prompt column, NO raw {{role:...}} markup) */}
            <div className="thin-scrollbar min-h-0 flex-1 overflow-auto px-5 py-2">
              <div className="min-w-[1040px]">
                <div
                  className="sticky top-0 z-10 grid h-10 items-center gap-4 border-b border-white/[0.08] bg-[#16171a] px-3 text-xs font-medium text-[#8e8e93]"
                  style={{ gridTemplateColumns: '52px 64px minmax(260px, 2.1fr) minmax(130px, 1fr) minmax(180px, 1.35fr) minmax(160px, 1.25fr) minmax(150px, 1.15fr)' }}
                >
                  <span>分镜号</span>
                  <span>时长</span>
                  <span>剧情描述</span>
                  <span>光影氛围</span>
                  <span>运镜</span>
                  <span>台词/旁白</span>
                  <span>音乐音效</span>
                </div>

                {table.rows.map((row, index) => {
                  const isActive = (scriptModalActiveRowId ?? table.rows[0]?.id) === row.id;
                  const updateCell = (cellKey: string, value: string) => patch({
                    rows: table.rows.map((candidate) => (
                      candidate.id === row.id
                        ? { ...candidate, cells: { ...candidate.cells, [cellKey]: value } }
                        : candidate
                    )),
                  });
                  const durationText = String(row.cells?.['storyboard-durationSeconds'] ?? '6').replace(/s$/i, '');
                  const plotText = stripLegacyRoleMarkup(String(row.cells?.['storyboard-plotDescription'] ?? ''));
                  const lightingText = stripLegacyRoleMarkup(String(row.cells?.['storyboard-lightingAndAtmosphere'] ?? row.cells?.['storyboard-shotSize'] ?? ''));
                  const motionText = stripLegacyRoleMarkup(String(row.cells?.['storyboard-motion'] ?? row.cells?.['storyboard-camera'] ?? ''));
                  const dialogueText = stripLegacyRoleMarkup(String(row.cells?.['storyboard-dialogue'] ?? ''));
                  const audioText = stripLegacyRoleMarkup(String(row.cells?.['storyboard-audioEffects'] ?? ''));
                  return (
                    <div
                      key={row.id}
                      onClick={() => setScriptModalActiveRowId(row.id)}
                      className={`grid items-start gap-4 border-b border-white/[0.06] px-3 py-3 text-xs leading-5 transition-colors ${
                        isActive ? 'bg-white/[0.045] shadow-[inset_3px_0_0_#00c1cd]' : 'hover:bg-white/[0.025]'
                      }`}
                      style={{ gridTemplateColumns: '52px 64px minmax(260px, 2.1fr) minmax(130px, 1fr) minmax(180px, 1.35fr) minmax(160px, 1.25fr) minmax(150px, 1.15fr)' }}
                    >
                      <span className="pt-1 font-mono text-xs font-medium tabular-nums text-[#949494]">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <input
                        aria-label={`全屏分镜 ${index + 1} 时长`}
                        value={`${durationText || '6'}s`}
                        onChange={(event) => updateCell('storyboard-durationSeconds', event.target.value.replace(/[^\d.]/g, '') || '6')}
                        className="h-7 w-14 rounded-md bg-transparent px-1.5 font-mono text-xs tabular-nums text-[#e6e6e6] outline-none focus:bg-white/[0.06] focus:ring-1 focus:ring-[#00c1cd]/60"
                      />
                      <textarea
                        aria-label={`全屏分镜 ${index + 1} 剧情描述`}
                        value={plotText}
                        onChange={(event) => updateCell('storyboard-plotDescription', event.target.value)}
                        placeholder="输入剧情描述"
                        rows={Math.max(3, Math.min(8, Math.ceil(plotText.length / 26)))}
                        className="thin-scrollbar w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-xs leading-5 text-[#e6e6e6] outline-none placeholder:text-[#555] focus:bg-white/[0.05] focus:ring-1 focus:ring-[#00c1cd]/50"
                      />
                      <textarea
                        aria-label={`全屏分镜 ${index + 1} 光影氛围`}
                        value={lightingText}
                        onChange={(event) => updateCell('storyboard-lightingAndAtmosphere', event.target.value)}
                        placeholder="景别与光影氛围"
                        rows={Math.max(3, Math.min(8, Math.ceil(lightingText.length / 14)))}
                        className="thin-scrollbar w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-xs leading-5 text-[#d4d4d8] outline-none placeholder:text-[#555] focus:bg-white/[0.05] focus:ring-1 focus:ring-[#00c1cd]/50"
                      />
                      <textarea
                        aria-label={`全屏分镜 ${index + 1} 运镜`}
                        value={motionText}
                        onChange={(event) => updateCell('storyboard-motion', event.target.value)}
                        placeholder="运镜方式"
                        rows={Math.max(3, Math.min(8, Math.ceil(motionText.length / 18)))}
                        className="thin-scrollbar w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-xs leading-5 text-[#d4d4d8] outline-none placeholder:text-[#555] focus:bg-white/[0.05] focus:ring-1 focus:ring-[#00c1cd]/50"
                      />
                      <textarea
                        aria-label={`全屏分镜 ${index + 1} 台词旁白`}
                        value={dialogueText}
                        onChange={(event) => updateCell('storyboard-dialogue', event.target.value)}
                        placeholder="台词或旁白"
                        rows={Math.max(3, Math.min(8, Math.ceil(dialogueText.length / 16)))}
                        className="thin-scrollbar w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-xs leading-5 text-[#d4d4d8] outline-none placeholder:text-[#555] focus:bg-white/[0.05] focus:ring-1 focus:ring-[#00c1cd]/50"
                      />
                      <textarea
                        aria-label={`全屏分镜 ${index + 1} 音乐音效`}
                        value={audioText}
                        onChange={(event) => updateCell('storyboard-audioEffects', event.target.value)}
                        placeholder="音乐与音效"
                        rows={Math.max(3, Math.min(8, Math.ceil(audioText.length / 16)))}
                        className="thin-scrollbar w-full resize-none rounded-md bg-transparent px-1.5 py-1 text-xs leading-5 text-[#d4d4d8] outline-none placeholder:text-[#555] focus:bg-white/[0.05] focus:ring-1 focus:ring-[#00c1cd]/50"
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Footer (matches Fig 4: left + 添加镜头, center summary, right ONLY 下一步：资产整理 →) */}
            <div className="flex h-14 shrink-0 items-center justify-between border-t border-white/[0.07] px-5">
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[#d4d4d8] transition-colors hover:bg-white/10 hover:text-white"
                onClick={() => {
                  const inserted = insertBatchRow(table);
                  if (inserted) patch({ rows: inserted.rows });
                }}
              >
                <Plus className="size-3.5" />
                <span>添加镜头</span>
              </button>

              <span className="text-xs tabular-nums text-[#8e8e93]" data-testid="script-modal-summary">
                {`镜头数: ${table.rows.length}    总时长: ${totalSeconds}s`}
              </span>

              <button
                type="button"
                data-testid="script-modal-next-asset-organize"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-[#111216] transition-opacity hover:opacity-90"
                onClick={() => {
                  void confirmAssetOrganize(id)?.catch(report);
                  setScriptModalStyleOpen(false);
                  setScriptModalOpen(false);
                }}
              >
                <span>下一步：资产整理</span>
                <ArrowRightIcon className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      );
    })(), document.body)}
  </SiqiComponentsProvider>;
});

