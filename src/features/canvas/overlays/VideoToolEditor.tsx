import { useEffect, useMemo, useRef, useState } from 'react';
import { App, Button } from 'antd';
import { CanvasVideoFrameDialog } from '../siqi/video/canvas-video-frame-dialog';
import { CanvasVideoSegmentDialog, type CanvasVideoSegmentParams } from '../siqi/video/canvas-video-segment-dialog';
import { CanvasVideoEnhanceDialog } from '../siqi/video/canvas-video-enhance-dialog';
import { CanvasVideoDepthDialog } from '../siqi/video/canvas-video-depth-dialog';
import { AppModal } from '../siqi/app-modal';
import { MediaEditDialog } from '../ui/MediaEditDialog';
import { useVideoModelCatalog } from '../application/videoModelCatalog';
import { extractVideoFrames, extractVideoAudioRange, createVideoReferenceDraft, requireVideoTarget, videoSourceGenerator } from '../application/videoToolbarOperations';
import { runNodeMediaEdit } from '../application/media';
import { generatedVideoVersions } from '../application/videoNodeResult';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { SiqiVideoPreview } from '../siqi/video/SiqiVideoPreview';
import type { VideoToolTarget } from './VideoTools';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { useGenerationHistoryStore } from '@/features/library/history/historyStore';
import { reuseParams } from '@/features/library/history/history';
import { reuseCanvasHistoryInProject } from '@/features/library/application/projectLibraryActions';
import { useVideoProcessingConfig } from '../siqi/video/video-processing-adapter';
import { executeVideoProcessing } from '../siqi/video/video-processing-execution';
import { adoptVideoVersion, deleteVideoVersion, extractVideoVersion } from '../application/videoVersionOperations';
import { resolveVideoNodeResult } from '../application/videoNodeResult';
import { videoReferenceDurationError } from '../siqi/video/video-reference-validation';

export default function VideoToolEditor({ target, onClose }: { target: VideoToolTarget; onClose(): void }) {
  const { message } = App.useApp();
  const catalog = useVideoModelCatalog();
  const processingConfig = useVideoProcessingConfig();
  const source = useCanvasStore(state => state.nodes.find(node => node.id === target.sourceId));
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const projectId = useProjectStore(state => state.currentProjectId);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (!source || projectId !== target.projectId) { abort.current?.abort(); onClose(); } }, [source, projectId, target.projectId, onClose]);
  const config = useMemo(() => {
    const generation = videoSourceGenerator(target.anchorId)?.data.modelConfig;
    return { model: generation?.entryId || '', videoModel: generation?.entryId, videoSeconds: generation?.duration,
      models: target.tool === 'remake' ? catalog.filter(row => row.inputSchema.images.enabled) : catalog };
  }, [catalog, target.tool, target.anchorId]);
  if (!source) return null;
  const node = { id: source.id, title: String(source.data.displayName || '视频'), metadata: { content: target.original,
    durationMs: typeof source.data.durationSeconds === 'number' ? source.data.durationSeconds * 1000 : undefined,
    naturalWidth: typeof source.data.naturalWidth === 'number' ? source.data.naturalWidth : undefined,
    naturalHeight: typeof source.data.naturalHeight === 'number' ? source.data.naturalHeight : undefined } };
  const run = async (work: (options: { signal: AbortSignal; onProgress(value: number): void; verifySource(): void }) => Promise<unknown>) => {
    if (abort.current) return;
    const controller = new AbortController(); abort.current = controller; setProgress(0); setError('');
    try { requireVideoTarget(target); await work({ signal: controller.signal, onProgress: setProgress, verifySource: () => { requireVideoTarget(target); } }); message.success('已创建结果'); onClose(); }
    catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { abort.current = null; setProgress(null); }
  };
  const segment = (params: CanvasVideoSegmentParams) => run(async options => {
    if (params.mode === 'audio') return extractVideoAudioRange(target, params.startMs / 1000, params.endMs / 1000, options);
    const entry = catalog.find(row => row.id === params.model);
    if (!entry) throw new Error('所选视频模型不可用');
    if (params.segments?.length !== 1) throw new Error('请选择一个参考片段');
    const issue = videoReferenceDurationError(entry, [params.endMs - params.startMs], entry.modes?.length ? params.operation : undefined);
    if (issue) throw new Error(issue);
    const inheritedConfig = videoSourceGenerator(target.anchorId)?.data.modelConfig;
    const result = await runNodeMediaEdit(target.sourceId, { kind: 'video.trim', startSeconds: params.startMs / 1000, endSeconds: params.endMs / 1000 }, options);
    requireVideoTarget(target);
    createVideoReferenceDraft(result.nodeIds[0], entry, params.prompt || (target.tool === 'remake' ? '保持参考视频中的动作和运镜，结合参考图片复刻镜头。' : '参考此片段生成新的连续镜头。'), params.operation, inheritedConfig);
  });
  const close = () => { abort.current?.abort(); onClose(); };
  return <>
    {target.tool === 'frames' && <CanvasVideoFrameDialog node={node} open onClose={close} onConfirm={params => void run(options => extractVideoFrames(target, params.timesMs, options))} />}
    {(target.tool === 'audio' || target.tool === 'segment' || target.tool === 'remake') && <CanvasVideoSegmentDialog node={node} open mode={target.tool === 'audio' ? 'audio' : 'video'} config={config} onClose={close} onConfirm={segment} />}
    {target.tool === 'crop' && <MediaEditDialog nodeId={target.sourceId} media="video" initialVideoTool="crop" source={target.original} onClose={close}
      onApply={async (operation, options) => { requireVideoTarget(target); const result = await runNodeMediaEdit(target.sourceId, operation, { ...options, verifySource: () => { requireVideoTarget(target); } }); return { count: result.nodeIds.length }; }} />}
    {target.tool === 'enhance' && <CanvasVideoEnhanceDialog node={node} open config={processingConfig} onClose={close} onConfirm={params => void run(options => executeVideoProcessing(target, { operation: 'enhance', params }, options))} />}
    {target.tool === 'depth' && <CanvasVideoDepthDialog node={node} open config={processingConfig} onClose={close} onConfirm={params => void run(options => executeVideoProcessing(target, { operation: 'depth', params }, options))} />}
    {target.tool === 'versions' && <VideoVersions target={target} onClose={close} />}
    {(progress !== null || error) && <AppModal className="canvas-themed-surface" open title={error ? '操作未完成' : '正在处理视频'} footer={<Button onClick={error ? () => setError('') : close}>{error ? '返回工具' : target.tool === 'enhance' || target.tool === 'depth' ? '停止等待' : '取消处理'}</Button>} onCancel={error ? () => setError('') : close} width={420}>
      {error ? <p role="alert">{error}</p> : <progress aria-label="视频处理进度" value={progress ?? 0} max={1} className="w-full" />}
    </AppModal>}
  </>;
}

function VideoVersions({ target, onClose }: { target: VideoToolTarget; onClose(): void }) {
  const anchorId = target.anchorId;
  const { message } = App.useApp();
  const nodes = useCanvasStore(state => state.nodes); const edges = useCanvasStore(state => state.edges);
  const records = useGenerationHistoryStore(state => state.records);
  const projectId = useProjectStore(state => state.currentProjectId);
  const versions = generatedVideoVersions(anchorId, nodes, edges);
  const [selected, setSelected] = useState(versions.ready.at(-1)?.id || '');
  const current = versions.ready.find(row => row.id === selected);
  const owner = resolveVideoNodeResult(anchorId, nodes, edges);
  const anchor = nodes.find(node => node.id === anchorId);
  const locked = Boolean(anchor?.data.imagePositionLocked || anchor?.draggable === false || anchor?.data.isGenerating || versions.latest?.data.isGenerating || anchor?.data.fileUpload);
  const apply = (action: typeof adoptVideoVersion | typeof deleteVideoVersion | typeof extractVideoVersion, close = true) => {
    if (!current) return;
    try { action(target, current.id, current.data.localVideoUrl || current.data.videoUrl || ''); if (close) onClose(); else setSelected(owner?.id || ''); }
    catch (cause) { message.error(cause instanceof Error ? cause.message : String(cause)); }
  };
  const record = current && records.find(row => row.projectId === projectId && row.nodeId === anchorId && (row.resultNodeIds?.includes(current.id) || row.jobIds?.includes(current.data.generationLastJobId || current.data.generationJobId || '')));
  const reuse = async () => {
    try { if (!record || !projectId) return; const draft = reuseParams(record); if (draft.surface !== 'canvas') return; await reuseCanvasHistoryInProject(draft, projectId); onClose(); }
    catch (cause) { message.error(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <AppModal className="canvas-themed-surface" open title="视频历史版本" width={800} onCancel={onClose} footer={<>
    {record && <Button onClick={() => void reuse()}>复用此版本参数</Button>}
    <Button disabled={!current} onClick={() => apply(extractVideoVersion)}>提取为独立节点</Button>
    <Button danger disabled={!current || locked || current.id === owner?.id} onClick={() => apply(deleteVideoVersion, false)}>删除此版本</Button>
    <Button disabled={!current || locked || current.id === owner?.id} onClick={() => apply(adoptVideoVersion)}>使用此版本</Button></>}>
    <div style={{ height: 340 }}>{current && <SiqiVideoPreview key={current.id} data={current.data} />}</div>
    <div className="flex gap-2 overflow-x-auto py-3">{versions.ready.map((row, index) => <VideoVersionTile key={row.id} source={row.data.thumbnailUrl || ''} selected={selected === row.id} label={`V${index + 1}`} onClick={() => setSelected(row.id)} />)}</div>
    {current?.data.sourcePrompt && <p className="text-sm">{current.data.sourcePrompt}</p>}
  </AppModal>;
}
function VideoVersionTile({ source, selected, label, onClick }: { source: string; selected: boolean; label: string; onClick(): void }) {
  const url = useAssetDisplaySource(source).url;
  return <button type="button" aria-pressed={selected} onClick={onClick} className="shrink-0 rounded border p-2" style={{ borderColor: selected ? 'var(--canvas-node-text)' : 'var(--canvas-node-border)' }}>{url && <img src={url} className="h-16 w-24 object-contain" alt="" />}<span>{label}</span></button>;
}
