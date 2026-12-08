import { useMemo, useState, type ReactNode } from 'react';
import { CheckSquare, Play, X } from 'lucide-react';

import { UiButton, UiSelect } from '@/components/ui';
import { ImageModelControls } from '../composer/ImageParams';
import { VideoModelControls } from '../composer/VideoParams';
import { useImageModelCatalog } from '../application/modelCatalog';
import { useVideoModelCatalog, type VideoModelConfigValue } from '../application/videoModelCatalog';
import { useChannelAudioModelCatalog } from '@/features/channels/application/audioModelCatalog';
import { inspectStoryboardGroup, resolveContainerKind } from '../domain/containerGroupInspector';
import { readContainerChildGenerationIds } from '../application/canvasCommandContainers';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_COMMAND_VERSION } from '../domain/canvasCommands';
import { isGroupNode, type CanvasNode, type GroupNodeData } from '../domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import type { ModelConfigValue } from '../ui/ModelConfigPicker';
import { startBatchGeneration } from '../siqi/batch/hostGeneration';

function collectNestedLeafChildren(groupId: string, nodes: CanvasNode[]): CanvasNode[] {
  const result: CanvasNode[] = [];
  const visit = (parentId: string, seen = new Set<string>()) => {
    if (seen.has(parentId)) return;
    seen.add(parentId);
    for (const n of nodes) {
      if (n.parentId !== parentId) continue;
      if (isGroupNode(n)) visit(n.id, seen);
      else result.push(n);
    }
  };
  visit(groupId);
  return result;
}

function selectedChildren(groupId: string, nodes: CanvasNode[]): CanvasNode[] {
  const children = collectNestedLeafChildren(groupId, nodes);
  const selected = children.filter((node) => node.selected);
  return selected.length ? selected : children;
}

export type BatchGroupToolbarVariant = 'asset' | 'storyboard';

export function resolveBatchOverlayVariant(node: CanvasNode): BatchGroupToolbarVariant | null {
  if (!isGroupNode(node) || node.data.batchGenerationOverlay !== true) return null;
  const explicit = node.data.batchGenerationOverlayKind;
  if (explicit === 'asset' || explicit === 'storyboard') return explicit;
  const kind = resolveContainerKind(node.data);
  if (kind === 'asset-organizer') return 'asset';
  if (kind === 'storyboard-group') return 'storyboard';
  return null;
}

function closeBatchOverlay(groupId: string) {
  useCanvasStore.getState().updateNodeData(groupId, {
    batchGenerationOverlay: false,
    batchGenerationOverlayKind: undefined,
  });
}

export function BatchGroupToolbarShell({ groupId, variant, children }: {
  groupId: string;
  variant: BatchGroupToolbarVariant;
  children: ReactNode;
}) {
  const nodes = useCanvasStore((state) => state.nodes);
  const group = nodes.find((node) => node.id === groupId);
  const selection = useMemo(() => (group ? selectedChildren(groupId, nodes) : []), [group, groupId, nodes]);
  const total = useMemo(() => collectNestedLeafChildren(groupId, nodes).length, [groupId, nodes]);
  return (
    <div className="canvas-chrome node-toolbar flex min-w-0 items-center gap-1" role="toolbar" aria-label={variant === 'asset' ? '批量资产生成' : '批量分镜生视频'}>
      <button type="button" className="canvas-action canvas-action--icon" aria-label="关闭批量生成栏" onClick={() => closeBatchOverlay(groupId)}>
        <X />
      </button>
      <span className="canvas-action" aria-live="polite">
        <CheckSquare className="inline size-3.5" />
        {`已选 ${selection.length}/${total}`}
      </span>
      {children}
    </div>
  );
}

export function AssetBatchGenerationToolbar({ groupId, data }: { groupId: string; data: GroupNodeData }) {
  const imageCatalog = useImageModelCatalog();
  const voiceCatalog = useChannelAudioModelCatalog();
  const [modelConfig, setModelConfig] = useState<ModelConfigValue | null>(() => {
    const raw = data.assetBatchModelConfig as ModelConfigValue | null | undefined;
    return raw && typeof raw.entryId === 'string' && typeof raw.ratio === 'string' ? raw : null;
  });
  const [voiceModelId, setVoiceModelId] = useState<string>(() => (
    typeof data.assetBatchVoiceModelId === 'string' ? data.assetBatchVoiceModelId : (voiceCatalog.find((entry) => entry.usable)?.id ?? '')
  ));
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    setBusy(true);
    try {
      useCanvasStore.getState().updateNodeData(groupId, {
        assetBatchModelConfig: modelConfig ?? undefined,
        assetBatchVoiceModelId: voiceModelId || undefined,
      });
      const stateNodes = useCanvasStore.getState().nodes;
      const eligibleIds = readContainerChildGenerationIds(stateNodes, groupId);
      if (!eligibleIds.length) throw new Error('资产整理组内没有待生成的有效提示词节点');
      const result = await canvasCommandRegistry.execute({
        type: 'generation.submit',
        version: CANVAS_COMMAND_VERSION,
        input: {
          organizerNodeId: groupId,
          ...(modelConfig ? { overrides: { modelId: modelConfig.entryId, aspectRatio: modelConfig.ratio } } : {}),
        },
      }, 'ui');
      if (!result.ok) throw new Error(result.error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <BatchGroupToolbarShell groupId={groupId} variant="asset">
      <ParamsRow>
        <ImageModelControls catalog={imageCatalog} value={modelConfig} nodeId={groupId} onChange={setModelConfig} iconOnly />
        <UiSelect aria-label="声音模型" value={voiceModelId} onChange={(event) => setVoiceModelId(event.target.value)}>
          <option value="">声音模型</option>
          {voiceCatalog.map((entry) => (
            <option key={entry.id} value={entry.id} disabled={!entry.usable}>{entry.modelLabel}</option>
          ))}
        </UiSelect>
      </ParamsRow>
      <UiButton variant="primary" size="sm" disabled={busy} icon={<Play size={14} />} onClick={() => void generate()}>生成</UiButton>
    </BatchGroupToolbarShell>
  );
}

export function StoryboardBatchGenerationToolbar({ groupId }: { groupId: string }) {
  const videoCatalog = useVideoModelCatalog();
  const nodes = useCanvasStore((state) => state.nodes);
  const inspection = inspectStoryboardGroup(nodes, groupId);
  const tableNode = nodes.find((node) => inspection.linkedBatchTableIds.includes(node.id));
  const tableData = tableNode?.data;
  const [modelConfig, setModelConfig] = useState<VideoModelConfigValue | null>(() => {
    const raw = tableData?.modelConfig as VideoModelConfigValue | null | undefined;
    return raw && typeof raw.entryId === 'string' ? raw : null;
  });
  const directEligibleIds = useMemo(
    () => readContainerChildGenerationIds(nodes, groupId),
    [groupId, nodes],
  );
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    setBusy(true);
    try {
      const tableId = inspection.linkedBatchTableIds[0];
      if (directEligibleIds.length > 0) {
        if (modelConfig) {
          for (const childId of directEligibleIds) {
            useCanvasStore.getState().updateNodeData(childId, { modelConfig });
          }
        }
        const res = await canvasCommandRegistry.execute({
          type: 'generation.submit',
          version: CANVAS_COMMAND_VERSION,
          input: { storyboardGroupNodeId: groupId },
        }, 'ui');
        if (!res.ok) throw new Error(res.error.message);
        return;
      }
      if (!tableId) throw new Error('分镜组内没有可生成的分镜镜头或关联批量表');
      if (tableNode && modelConfig) {
        useCanvasStore.getState().updateNodeData(tableId, { modelConfig });
      }
      await startBatchGeneration(tableId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <BatchGroupToolbarShell groupId={groupId} variant="storyboard">
      <ParamsRow>
        <VideoModelControls catalog={videoCatalog} value={modelConfig ?? undefined} imageCount={0} onChange={(next) => setModelConfig(next)} />
      </ParamsRow>
      <UiButton variant="primary" size="sm" disabled={busy || (!directEligibleIds.length && !inspection.linkedBatchTableIds.length)} icon={<Play size={14} />} onClick={() => void generate()}>生成</UiButton>
    </BatchGroupToolbarShell>
  );
}

function ParamsRow({ children }: { children: ReactNode }) {
  return <div className="node-composer__params flex min-w-0 items-center gap-1">{children}</div>;
}

export function BatchGroupToolbars({ node }: { node: CanvasNode }) {
  const variant = resolveBatchOverlayVariant(node);
  if (!variant) return null;
  if (variant === 'asset') return <AssetBatchGenerationToolbar groupId={node.id} data={node.data as GroupNodeData} />;
  return <StoryboardBatchGenerationToolbar groupId={node.id} />;
}