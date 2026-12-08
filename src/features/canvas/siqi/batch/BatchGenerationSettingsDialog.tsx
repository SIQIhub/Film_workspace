import { useState } from 'react';
import { Button } from 'antd';
import { Play } from 'lucide-react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { ImageModelControls } from '../../composer/ImageParams';
import { useImageModelCatalog } from '../../application/modelCatalog';
import type { ModelConfigValue } from '../../ui/ModelConfigPicker';
import type { NativeImageModeDraft } from '../../composer/useNativeImageMode';
import { AppModal } from '../app-modal';
import { CanvasCameraControlPopover } from '../canvas-camera-control-popover';
import { canvasThemes, useActiveTheme } from '../siqi-theme';
import { batchData } from './hostGraph';
import type { BatchTableNodeData } from './types';

export interface BatchGenerationSettings extends NativeImageModeDraft {
  modelConfig?: ModelConfigValue;
  cameraControl?: Parameters<typeof CanvasCameraControlPopover>[0]['cameraControl'];
}

/** Apply the confirmed draft once; editing and cancelling never touch the host graph. */
export function applyBatchGenerationSettings(nodeId: string, settings: BatchGenerationSettings, projectId: string | null) {
  const state = useCanvasStore.getState();
  const node = state.nodes.find(item => item.id === nodeId), data = batchData(node);
  if (useProjectStore.getState().currentProjectId !== projectId) throw new Error('画布已切换，请重新打开设置');
  if (!node || !data) throw new Error('批量表已不存在');
  if (node.draggable === false || data.enabled === false) throw new Error('节点已锁定或停用');
  const patch = structuredClone(settings);
  if (Object.entries(patch).every(([key, value]) => JSON.stringify(data[key]) === JSON.stringify(value))) return;
  const nodes = state.nodes.map(item => item.id === nodeId ? { ...item, data: { ...item.data, ...patch } } : item);
  if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges: state.edges, selectedNodeId: state.selectedNodeId }) === null) {
    throw new Error('画布已更新，请重试');
  }
}

/** Source: SIQI batch-generation-settings-dialog.tsx, local config until onConfirm. */
export function BatchGenerationSettingsDialog({ nodeId, data, busy, error, onClose, onConfirm }: {
  nodeId: string; data: BatchTableNodeData; busy: boolean; error: string;
  onClose(): void; onConfirm(settings: BatchGenerationSettings): void;
}) {
  const theme = canvasThemes[useActiveTheme()], catalog = useImageModelCatalog();
  const [draft, setDraft] = useState<BatchGenerationSettings>(() => structuredClone({
    modelConfig: data.modelConfig,
    channelModeId: data.channelModeId,
    referenceSlots: data.referenceSlots as Record<string, string[]> | undefined,
    cameraControl: data.cameraControl as BatchGenerationSettings['cameraControl'],
  }));
  const fallback = catalog.find(entry => entry.usable);
  const config = draft.modelConfig || (fallback ? { entryId: fallback.id, ratio: 'auto', extraParams: {} } : null);
  return <AppModal open onCancel={busy ? undefined : onClose} closable={!busy} mask={{ closable: !busy }} keyboard={!busy} footer={null} centered width={480} title="批量生成设置">
    <div className="flex flex-col gap-4 py-2">
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
        <div className="flex items-center gap-2"><ImageModelControls catalog={catalog} value={config} nodeId={nodeId}
          onChange={modelConfig => setDraft(current => ({ ...current, modelConfig }))}
          modeDraft={{ value: draft, onChange: patch => setDraft(current => ({ ...current, ...patch })) }} /></div>
        <div className="mt-4 flex items-center justify-between border-t pt-3" style={{ borderColor: theme.node.stroke }}>
          <span>摄像机控制</span><CanvasCameraControlPopover theme={theme} compact cameraControl={draft.cameraControl}
            onCameraControlChange={cameraControl => setDraft(current => ({ ...current, cameraControl }))} />
        </div>
      </fieldset>
      <div className="mt-2 flex justify-end gap-2"><Button disabled={busy} onClick={onClose}>取消</Button><Button type="primary" loading={busy} icon={<Play size={16} />}
        onClick={() => { if (!busy) onConfirm({ ...draft, modelConfig: config ?? undefined }); }}>开始生成</Button></div>
    </div>
  </AppModal>;
}
