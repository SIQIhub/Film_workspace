import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { AlertTriangle, CheckCircle2, Film, Loader2, Settings2 } from 'lucide-react';
import { getMediaKitStatus } from '@/commands/mediakit';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { MEDIAKIT_SECRET_REF } from '@/features/mediakit/credential';
import { openSettingsDialog } from '@/features/settings/settingsEvents';
import { secretStore } from '@/features/secrets/secretStore';
import { UiButton, UiCheckbox, UiSelect } from '@/components/ui';
import { Handle, Position } from '@xyflow/react';
import { MEDIAKIT_TOOLS, mediaKitTool } from '@/features/mediakit/catalog';
import { MediaKitOptionsForm, pickMediaKitFiles } from '@/features/mediakit/MediaKitTools';
import { resolveMediaKitTarget } from '@/features/mediakit/execution';
import { useProjectStore } from '@/stores/projectStore';
import type { CanvasNode } from '../../domain/canvasNodes';
import { resolveNodeDisplayName } from '../../domain/nodeDisplay';
import { appendVideoRows, isBatchVideoOperation } from './mediaKitBatch';
import { importBatchMedia } from './hostActions';
import type { BatchVideoOperation, CanvasBatchTableData, CanvasBatchRow, CanvasGenerationBatch } from './types';

const statuses = {waiting: '等待', submitting: '提交中', queued: '已排队', running: '处理中', succeeded: '已完成', failed: '失败', cancelled: '已取消'};
export function BatchVideoTable({id, table, nodes, batches, disabled, patch, run, retry, focus, report}: {
  id: string; table: CanvasBatchTableData; nodes: CanvasNode[]; batches: CanvasGenerationBatch[]; disabled: boolean;
  patch(value: Partial<CanvasBatchTableData>): void; run(ids?: string[]): void; retry(batch: string, item: string): void;
  focus(id: string): void; report(error: unknown): void;
}) {
  const operation = table.operation as BatchVideoOperation, tool = mediaKitTool(operation);
  const role = tool.extra === 'image' || tool.extra === 'audio' ? tool.extra : undefined;
  const label = role === 'image' ? '目标人脸图片' : '配音';
  const project = useProjectStore(state => state.currentProjectId);
  const busy = batches.some(batch => batch.projectId === project && batch.items.some(item => ['waiting','running','queued','submitting'].includes(item.status)));
  const [envStatus, setEnvStatus] = useState<{ ready: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      try {
        const [cli, hasKey] = await Promise.all([
          getMediaKitStatus(),
          secretStore.has(MEDIAKIT_SECRET_REF),
        ]);
        if (cancelled) return;
        if (!cli.installed) {
          setEnvStatus({ ready: false, text: '尚未安装 AI MediaKit CLI 组件，请在设置中一键安装后再提交云端任务' });
        } else if (!hasKey) {
          setEnvStatus({ ready: false, text: '尚未配置火山引擎 MediaKit API Key，请在设置中保存密钥后再执行' });
        } else {
          setEnvStatus({ ready: true, text: `AI MediaKit CLI 已就绪 (${cli.version || 'v0.2.2'})` });
        }
      } catch {
        // Non-fatal in test/web environments
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const changeRow = (id: string, change: Partial<CanvasBatchRow>) => patch({rows: table.rows.map(row => row.id === id ? {...row, ...change} : row)});
  const candidates = (kind: 'image' | 'audio' | 'video') => nodes.flatMap(node => {
    try { resolveMediaKitTarget(node.id, kind); return [<option key={node.id} value={node.id}>{resolveNodeDisplayName(node.type, node.data)} · {node.id.slice(-6)}</option>]; }
    catch { return []; }
  });
  const videos = candidates('video'), extras = role && candidates(role);
  const pick = async (kind: 'image' | 'audio' | 'video', rowId?: string) => {
    if (!project) return;
    try { importBatchMedia(id, project, operation, kind, await pickMediaKitFiles(kind, kind === 'video', operation), rowId); } catch (cause) { report(cause); }
  };
  const move = (index: number, delta: number) => {
    const rows = [...table.rows];
    [rows[index], rows[index + delta]] = [rows[index + delta], rows[index]];
    patch({rows});
  };
  const hasRecoverableBatchItems = batches.some(b => b.projectId === project && b.mode === 'batch_video' && b.items.length > 0);
  const isRowExecutable = (row: CanvasBatchRow) => {
    if (!row.enabled) return false;
    const hasVideo = Boolean(row.mediaKitVideoNodeId);
    if (!hasVideo && !hasRecoverableBatchItems) return false;
    if (role && !(row.mediaKitExtras?.[role] || table.mediaKitCommon?.[role]) && !hasRecoverableBatchItems) return false;
    return true;
  };
  return <div data-canvas-batch-table className="batch-video-table nodrag nowheel flex h-full flex-col gap-3 overflow-auto p-3 text-sm">
    <Handle id="batch-video" type="target" position={Position.Left} aria-label="连接视频并加入任务行" />
    {envStatus && !envStatus.ready && (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-warning/35 bg-warning/10 px-3 py-2 text-xs text-warning">
        <span className="inline-flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{envStatus.text}</span>
        </span>
        <UiButton size="sm" variant="secondary" icon={<Settings2 className="h-3.5 w-3.5" />} onClick={() => openSettingsDialog({ category: 'mediakit' })}>
          去配置 MediaKit
        </UiButton>
      </div>
    )}
    <fieldset disabled={disabled} className="batch-video-table__controls rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--field-bg)] p-2.5">
      <label>批量任务 <UiSelect aria-label="批量任务" disabled={disabled} value={operation === 'erase-video-subtitle-pro' ? 'erase-video-subtitle' : operation} onChange={e => {
        const value = e.target.value;
        if (value === 'creative' || value === 'try_on' || isBatchVideoOperation(value)) patch({operation: value, mediaKitValues: undefined});
      }}><option value="try_on">批量换装</option><option value="creative">创意生图</option>{MEDIAKIT_TOOLS.filter(t => t.batch).map(t => <option value={t.id} key={t.id}>{t.label}</option>)}</UiSelect></label>
      {operation.startsWith('erase-video-subtitle') && <label>擦除版本 <UiSelect aria-label="擦除版本" disabled={disabled} value={operation} onChange={e => patch({operation: e.target.value as BatchVideoOperation, mediaKitValues: undefined})}><option value="erase-video-subtitle">标准版</option><option value="erase-video-subtitle-pro">专业版</option></UiSelect></label>}
      <label>并发数 <UiSelect aria-label="并发数" disabled={disabled} value={table.concurrency} onChange={e => patch({concurrency:Number(e.target.value)})}>{Array.from({length:10}, (_,i) => <option key={i+1}>{i+1}</option>)}</UiSelect></label>
      <UiButton size="sm" onClick={() => void pick('video')}>导入多个视频</UiButton><UiButton size="sm" onClick={() => patch({rows:appendVideoRows(table.rows,[''])})}>添加行</UiButton>
      <UiButton size="sm" variant="primary" disabled={disabled || busy || !table.rows.some(isRowExecutable)} onClick={() => run()}>执行启用行</UiButton>
    </fieldset>
    <MediaKitOptionsForm toolId={operation} values={table.mediaKitValues || tool.defaults} onChange={mediaKitValues => patch({mediaKitValues})} disabled={disabled} />
    {role && <div className="batch-video-table__controls rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--field-bg)] p-2.5"><label>共用{label} <UiSelect aria-label={'共用' + label} disabled={disabled} value={table.mediaKitCommon?.[role] || ''} onChange={e => patch({mediaKitCommon:{...table.mediaKitCommon,[role]:e.target.value}})}><option value="">选择画布素材</option>{extras}</UiSelect></label> <UiButton size="sm" disabled={disabled} onClick={() => void pick(role)}>导入{label}</UiButton></div>}
    <div className="min-h-0 flex-1 overflow-auto rounded-[var(--r-md)] border border-[var(--line)] bg-surface">
    <table className="w-full border-collapse text-left"><thead className="sticky top-0 z-10 bg-elevated text-xs text-text-muted"><tr><th className="w-14 px-3 py-2.5">启用</th><th className="px-3 py-2.5">原视频</th>{role && <th className="px-3 py-2.5">{label}</th>}<th className="w-56 px-3 py-2.5">操作</th><th className="px-3 py-2.5">最近任务</th></tr></thead>
    <tbody className="divide-y divide-[var(--line)]">{table.rows.map((row,index) => {
      const batch = [...batches].reverse().find(b => b.projectId === project && b.mode === 'batch_video' && b.items.some(i => i.rowId === row.id));
      const item = batch?.items.find(i => i.rowId === row.id);
      const result = item && nodes.find(n => n.id === item.nodeId);
      const videoNode = row.mediaKitVideoNodeId ? nodes.find(n => n.id === row.mediaKitVideoNodeId) : undefined;
      const vData = (videoNode?.data ?? {}) as Record<string, unknown>;
      const thumbUrl = typeof vData.thumbnailUrl === 'string' && vData.thumbnailUrl ? vData.thumbnailUrl : undefined;
      const videoUrl = (typeof vData.localVideoUrl === 'string' && vData.localVideoUrl) || (typeof vData.videoUrl === 'string' && vData.videoUrl) || '';
      const durSec = typeof vData.durationSeconds === 'number' && vData.durationSeconds > 0 ? Math.round(vData.durationSeconds) : null;
      const natW = typeof vData.naturalWidth === 'number' ? vData.naturalWidth : 0;
      const natH = typeof vData.naturalHeight === 'number' ? vData.naturalHeight : 0;
      const shortSide = Math.min(natW, natH);
      const longSide = Math.max(natW, natH);
      const over2KForSubtitle = operation.startsWith('erase-video-subtitle') && shortSide > 0 && (shortSide > 1440 || longSide > 2560);
      return <tr key={row.id} className="transition-colors hover:bg-[var(--hover)]"><td className="px-3 py-2.5"><UiCheckbox disabled={disabled} aria-label={`启用第 ${index+1} 行`} checked={row.enabled} onCheckedChange={enabled => changeRow(row.id,{enabled})} /></td>
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="relative flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded border border-[var(--line)] bg-[var(--field-bg)]">
            {thumbUrl ? (
              <AssetMedia source={thumbUrl} kind="image" alt="" className="h-full w-full object-cover" />
            ) : videoUrl ? (
              <AssetMedia source={videoUrl} kind="video" alt="" className="h-full w-full object-cover" />
            ) : (
              <Film className="h-4 w-4 text-text-subtle" />
            )}
            {durSec ? <span className="absolute bottom-0.5 right-0.5 rounded bg-black/70 px-1 font-mono text-[9px] text-white">{durSec}s</span> : null}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <UiSelect aria-label="原视频" disabled={disabled} value={row.mediaKitVideoNodeId || ''} onChange={e => changeRow(row.id,{mediaKitVideoNodeId:e.target.value,mediaKitVideoEdgeId:undefined})}><option value="">选择画布视频</option>{videos}</UiSelect>
            {over2KForSubtitle ? (
              <span className="block text-[11px] text-danger">当前视频分辨率 ({natW}×{natH}) 超过 2K 上限，字幕擦除仅支持 ≤2K 原片</span>
            ) : natW > 0 && natH > 0 ? (
              <span className="block font-mono text-[10px] text-text-subtle">{natW}×{natH}</span>
            ) : null}
          </div>
        </div>
      </td>
      {role && <td className="px-3 py-2.5"><div className="flex items-center gap-1.5"><UiSelect aria-label={label} disabled={disabled} value={row.mediaKitExtras?.[role] || ''} onChange={e => changeRow(row.id,{mediaKitExtras:{...row.mediaKitExtras,[role]:e.target.value}})}><option value="">沿用共用素材</option>{extras}</UiSelect> <UiButton size="sm" disabled={disabled} onClick={() => void pick(role,row.id)}>导入</UiButton></div></td>}
      <td className="px-3 py-2.5"><div className="batch-video-table__actions"><UiButton size="sm" disabled={disabled || index === 0} onClick={() => move(index,-1)}>上移</UiButton><UiButton size="sm" disabled={disabled || index === table.rows.length-1} onClick={() => move(index,1)}>下移</UiButton><UiButton size="sm" disabled={disabled} onClick={() => patch({rows:table.rows.filter(r => r.id !== row.id)})}>删除</UiButton><UiButton size="sm" disabled={disabled || busy || !isRowExecutable(row)} onClick={() => run([row.id])}>执行</UiButton></div></td>
      <td className="px-3 py-2.5">{item ? <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
          item.status === 'succeeded' ? 'bg-success/12 text-success'
          : item.status === 'failed' ? 'bg-danger/12 text-danger'
          : 'bg-accent/12 text-accent'
        }`}>
          {['waiting','submitting','queued','running'].includes(item.status) ? <Loader2 className="h-3 w-3 animate-spin" /> : item.status === 'succeeded' ? <CheckCircle2 className="h-3 w-3" /> : null}
          {statuses[item.status]}
        </span>
        {item.errorDetails ? <span className="text-danger">{item.errorDetails}</span> : null}
        {result && <UiButton size="sm" onClick={() => focus(result.id)}>查看结果</UiButton>}
        {item.taskId && <UiButton size="sm" onClick={() => void import('@/features/library/ui/GenerationDetailsDialog').then(({openGenerationDetails}) => openGenerationDetails({jobId:item.taskId})).catch(report)}>查看原任务</UiButton>}
        {item.status === 'failed' && item.costUncertain && item.taskId && <UiButton size="sm" disabled={disabled} onClick={() => {
          if (!result && batch && project) {
            void import('./hostGeneration').then(({recoverDetachedBatchJob}) => recoverDetachedBatchJob(project,id,batch.id,item)).catch(report);
            return;
          }
          if (!result) return;
          void import('../../application/generationRecovery').then(({recoverPersistedGenerationResult}) => recoverPersistedGenerationResult({jobId:item.taskId!,nodeIds:[result.id]})).catch(report);
        }}>取回原任务</UiButton>} {item.status === 'failed' && !item.costUncertain && <UiButton size="sm" disabled={disabled || busy} onClick={() => retry(batch!.id,item.id)}>重试</UiButton>}
      </div> : <span className="text-xs text-text-subtle">{row.mediaKitVideoNodeId ? '就绪待执行' : '未选择原视频'}</span>}</td></tr>;
    })}</tbody></table>
    </div>
  </div>;
}
