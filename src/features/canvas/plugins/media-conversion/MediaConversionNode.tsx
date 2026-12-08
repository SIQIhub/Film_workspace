import { useEffect, useMemo, useState } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { ArrowRightLeft, Download, Image as ImageIcon, LoaderCircle, Square } from 'lucide-react';
import { useCanvasStore } from '@/stores/canvasStore';
import { NodeFrame } from '../../ui/NodeFrame';
import { SafeNodeToolbar } from '../../ui/SafeNodeToolbar';
import type { CanvasNodeType } from '../../domain/canvasNodes';
import type { CanvasPluginNodeData } from '../types';
import { isPluginEnabled, usePluginRegistryRevision } from '../registry';
import { pluginTheme as theme } from '../shared/theme';
import { usePluginMedia } from '../shared/useMedia';
import { pluginInputs } from '../shared/graph';
import { createDefaultMediaConversionState, mediaConversionSourceFingerprint } from './contracts';
import { cancelMediaConversion, changeConversionOperation, isConversionRunning, runMediaConversion } from './execution';
import { OperationPicker, PreviewToggle, StatusBadge } from './SourceContent';
import { reconnectLocalConversionRuntime } from './runtime/sessionBridge';

export function MediaConversionNode({ id, data: raw, selected = false, width, height }: NodeProps) {
  const data = raw as CanvasPluginNodeData;
  const nodes = useCanvasStore(state => state.nodes);
  const edges = useCanvasStore(state => state.edges);
  usePluginRegistryRevision();
  const inputs = useMemo(() => pluginInputs(id, nodes, edges), [id, nodes, edges]);
  const input = inputs[0];
  const state = data.mediaConversion ?? createDefaultMediaConversionState();
  const fingerprint = input ? mediaConversionSourceFingerprint(input) : '';
  const stale = state.status === 'completed' && (inputs.length !== 1 || state.sourceFingerprint !== fingerprint);
  const status = stale ? 'stale' : state.status;
  const original = usePluginMedia(input?.metadata?.storageKey);
  const result = usePluginMedia(state.resultStorageKey);
  const [showResult, setShowResult] = useState(true);
  const [notice, setNotice] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const enabled = data.enabled !== false && data.pluginEnabled !== false && isPluginEnabled('media-conversion');
  const displayResult = showResult && result.url && ['completed', 'stale'].includes(status);
  useEffect(() => {
    if (state.status === 'completed' && state.resultStorageKey) setShowResult(true);
  }, [state.runId, state.status, state.resultStorageKey]);
  useEffect(() => {
    if (stale || (state.status === 'processing' && !isConversionRunning(id))) {
      useCanvasStore.getState().updateNodeData(id, { imageUrl: null, mediaConversion: { ...state, status: state.resultStorageKey ? 'stale' : 'idle', ...(stale ? {} : { errorCode: 'interrupted', errorMessage: '上次转换已中断，可重新执行' }) } });
    }
  }, [id, stale, state]);
  const execute = () => { setNotice(''); void runMediaConversion(id).catch(error => setNotice(error instanceof Error ? error.message : String(error))); };
  return <>
    <NodeFrame type={'media-conversion' as CanvasNodeType} title={data.displayName || '媒体转换'} icon={<ArrowRightLeft />} selected={selected}
      width={width || 480} height={height || 320} resize={{ minWidth: 320, minHeight: 220 }} variant="media"
      onRename={displayName => useCanvasStore.getState().updateNodeData(id, { displayName })} badges={<span className="canvas-plugin-surface"><StatusBadge status={status} /></span>}>
      <div className="canvas-plugin-surface relative h-full w-full overflow-hidden rounded-[inherit]">
        {displayResult ? <img src={result.url} alt="转换结果" className="h-full w-full object-contain" draggable={false} />
          : original.url ? input?.type === 'video' ? <video src={original.url} controls className="nodrag h-full w-full object-contain" /> : <img src={original.url} alt="原素材" className="h-full w-full object-contain" draggable={false} />
            : <div className="grid h-full place-items-center text-text-subtle"><ImageIcon size={30} /></div>}
      </div>
    </NodeFrame>
    {selected && <SafeNodeToolbar nodeId={id} isVisible position={Position.Bottom} offset={16} isComposer>
      <div className="canvas-plugin-surface canvas-plugin-controls nodrag nopan" onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
        {result.url && <div className="flex gap-1">
          <PreviewToggle theme={theme} pressed={!showResult} label="原素材" onClick={() => setShowResult(false)} />
          <PreviewToggle theme={theme} pressed={showResult} label={status === 'stale' ? '上次结果' : '结果'} onClick={() => setShowResult(true)} />
          <a href={result.url} download={`${data.displayName || '转换结果'}-${state.operation}.png`} aria-label="下载转换结果" className="grid w-8 place-items-center"><Download size={16} /></a>
        </div>}
        <OperationPicker theme={theme} nodeId={id} value={state.operation} disabled={!enabled || status === 'processing'} onSelect={operation => { setNotice(''); changeConversionOperation(id, operation); setShowResult(false); }} />
        <div className="flex gap-2">
          <button type="button" className="canvas-plugin-primary" disabled={!enabled || inputs.length !== 1 || status === 'processing'} onClick={execute}>
            {status === 'processing' && <LoaderCircle size={16} className="animate-spin" />}{status === 'processing' ? '处理中' : state.resultStorageKey ? '重新转换' : '开始转换'}
          </button>
          {status === 'processing' && <button type="button" className="canvas-action" onClick={() => cancelMediaConversion(id)} aria-label="停止转换"><Square size={15} /></button>}
        </div>
        {(!enabled || notice || state.errorMessage || original.error || status === 'stale') && <div className="text-xs text-text-muted" role="status">{!enabled ? '插件或节点未启用' : notice || original.error || state.errorMessage || '输入已变化，结果待更新'}</div>}
        {enabled && status === 'unavailable' && ['lineart', 'depth', 'pose'].includes(state.operation) && <button type="button" disabled={reconnecting} onClick={() => { setReconnecting(true); void reconnectLocalConversionRuntime().then(result => setNotice(result.connection === 'connected' ? '连接已建立，可重新转换' : result.error)).catch(error => setNotice(String(error))).finally(() => setReconnecting(false)); }}>{reconnecting ? '连接中' : '重试连接'}</button>}
      </div>
    </SafeNodeToolbar>}
  </>;
}
