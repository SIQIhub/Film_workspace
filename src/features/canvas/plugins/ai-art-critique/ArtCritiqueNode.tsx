import { useEffect, useMemo, useState } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { ScanEye } from 'lucide-react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { NodeFrame } from '../../ui/NodeFrame';
import { SafeNodeToolbar } from '../../ui/SafeNodeToolbar';
import type { CanvasNodeType } from '../../domain/canvasNodes';
import { isPluginEnabled, usePluginRegistryRevision } from '../registry';
import { pluginInputs } from '../shared/graph';
import { usePluginMedia } from '../shared/useMedia';
import type { CanvasPluginNodeData } from '../types';
import { ArtCritiqueNodeContent, artCritiqueInputError } from './SourceNodeContent';
import { AiArtCritiqueModal } from './AiArtCritiqueModal';
import { artCritiqueSourceFingerprint, createDefaultArtCritiqueState } from './source/contracts';
import { isArtCritiqueRunning } from './execution';
import { registerArtCritiqueTranslations } from './translations';

export function ArtCritiqueNode({ id, data: raw, selected = false, width, height }: NodeProps) {
  const data = raw as CanvasPluginNodeData;
  const nodes = useCanvasStore(state => state.nodes); const edges = useCanvasStore(state => state.edges);
  usePluginRegistryRevision();
  const inputs = useMemo(() => pluginInputs(id, nodes, edges).filter(input => input.type === 'image'), [id, nodes, edges]);
  const input = inputs.length === 1 ? inputs[0] : undefined;
  const state = data.artCritique ?? createDefaultArtCritiqueState();
  const enabled = data.enabled !== false && data.pluginEnabled !== false && isPluginEnabled('ai-art-critique');
  const preview = usePluginMedia(input?.metadata?.storageKey);
  const [previewError, setPreviewError] = useState('');
  useEffect(() => setPreviewError(''), [preview.source]);
  const connectedCount = new Set(edges.filter(edge => edge.target === id && edge.data?.provenance !== 'generationResult').map(edge => edge.source)).size;
  const inputError = artCritiqueInputError(connectedCount, inputs.length, preview.error || previewError);
  const [open, setOpen] = useState(false);
  const models = useChatModelCatalog().filter(model => model.supportsMultimodal && model.supportsTools);
  const stale = Boolean(state.report && (!input || state.report.sourceFingerprint !== artCritiqueSourceFingerprint(input)));
  useEffect(() => registerArtCritiqueTranslations(), []);
  useEffect(() => {
    if (state.status === 'running' && !isArtCritiqueRunning(id)) useCanvasStore.getState().updateNodeData(id, { artCritique: { ...state, status: 'failed', errorCode: 'interrupted', errorMessage: '上次分析已中断，已完成阶段保留，不会自动提交' } });
    else if (stale && state.status !== 'running' && state.status !== 'stale') useCanvasStore.getState().updateNodeData(id, { artCritique: { ...state, status: 'stale' } });
  }, [id, state, stale]);
  const setModel = (pluginModelId: string) => useCanvasStore.getState().updateNodeData(id, { pluginModelId });
  return <>
    <NodeFrame type={'ai-art-critique' as CanvasNodeType} title={data.displayName || 'AI 审美批改'} icon={<ScanEye />} selected={selected} width={width || 560} height={height || 420} resize={{ minWidth: 320, minHeight: 260 }} variant="media" onRename={displayName => useCanvasStore.getState().updateNodeData(id, { displayName })}>
      <div className="canvas-plugin-surface h-full w-full">
        <ArtCritiqueNodeContent node={{ id, type: 'ai-art-critique', metadata: { artCritique: state } }} imageInputs={inputs} enabled={enabled} preview={preview.url} inputError={inputError} onPreviewError={() => setPreviewError('图片加载失败，请检查素材')} openArtCritique={() => setOpen(true)} />
      </div>
    </NodeFrame>
    {selected && <SafeNodeToolbar nodeId={id} isVisible position={Position.Bottom} offset={16} isComposer>
      <div className="canvas-plugin-surface canvas-plugin-controls nodrag nopan" onPointerDown={event => event.stopPropagation()}>
        <select className="canvas-plugin-model" aria-label="审美分析模型" value={data.pluginModelId || ''} disabled={!enabled || state.status === 'running'} onChange={event => setModel(event.target.value)}>
          <option value="">选择视觉模型</option>{models.map(model => <option key={model.id} value={model.id} disabled={!model.usable}>{model.modelLabel}</option>)}
        </select>
      </div>
    </SafeNodeToolbar>}
    {open && <AiArtCritiqueModal key={`${id}:${input?.metadata?.storageKey || ''}`} nodeId={id} input={input} inputError={inputError} state={state} enabled={enabled} selectedCritiqueModel={data.pluginModelId || ''} onModelChange={setModel} open onClose={() => setOpen(false)} />}
  </>;
}
