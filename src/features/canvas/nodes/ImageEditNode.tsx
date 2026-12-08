import { memo, useEffect, useLayoutEffect, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { AlertTriangle, Bug, CheckSquare, Loader2, RefreshCw, Sparkles, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cancelNodeGeneration, submitNodeGeneration } from '@/features/canvas/application/generation';
import { CANVAS_NODE_TYPES, type ImageEditNodeData } from '@/features/canvas/domain/canvasNodes';
import { readGenerationConfiguration } from '@/features/canvas/domain/generationConfiguration';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { useImageModelCatalog, type CatalogEntry } from '@/features/canvas/application/modelCatalog';
import { resolveClipboardImageFile } from '@/features/canvas/clipboard/usePasteBridge';
import { NodeComposer } from '@/features/canvas/composer/NodeComposer';
import { ImageModelControls } from '@/features/canvas/composer/ImageParams';
import { PayloadPreviewDialog } from '@/features/canvas/composer/PayloadPreviewDialog';
import { pasteImageAsReference } from '@/features/canvas/composer/pasteReference';
import { useImageGenerationCount } from '@/features/canvas/composer/useImageGenerationCount';
import type { ModelConfigValue } from '@/features/canvas/ui/ModelConfigPicker';
import { usePromptDraft, type PromptDraft } from '@/features/canvas/composer/usePromptDraft';
import { CanvasCameraControlPopover } from '@/features/canvas/siqi/canvas-camera-control-popover';
import { GeneratorFace } from '@/features/canvas/ui/GeneratorFace';
import { BatchStackControl } from '@/features/canvas/ui/BatchStackControl';
import { CanvasNodeImage } from '@/features/canvas/ui/CanvasNodeImage';
import { useImageNodeResult, type ImageResultOwner } from '@/features/canvas/application/imageNodeResult';
import { useCanvasImageThumbnail } from '@/features/canvas/application/useCanvasImageThumbnail';
import { fitImageResultBox } from '@/features/canvas/application/imageNodeSizing';
import { MEDIA_GENERATOR_RESIZE, NodeFrame, resolveNodeBox, type NodeFrameStatus } from '@/features/canvas/ui/NodeFrame';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { getCanvasHistoryReuseOptions } from '@/features/library/application/projectLibraryActions';
import { InPlaceGridCropOverlay } from '@/features/canvas/overlays/InPlaceMediaOverlays';

type ImageEditNodeProps = NodeProps & {
  id: string;
  data: ImageEditNodeData;
  selected?: boolean;
};

function useLiveElapsedLabel(startedAt: number | null | undefined, active: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);
  if (!active || !startedAt) return '00:00';
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** Image generator: renders in-place status, versioned media, and composer controls. */
export const ImageEditNode = memo(({ id, data, selected = false, width, height, dragging, parentId }: ImageEditNodeProps) => {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const parentBatchOverlay = useCanvasStore((state) => {
    if (!parentId) return false;
    const p = state.nodes.find((n) => n.id === parentId);
    return Boolean(p && p.type === CANVAS_NODE_TYPES.group && p.data.batchGenerationOverlay === true);
  });
  const showPayloadPreview = useSettingsStore((state) => state.showNodePayloadPreview);
  const catalog = useImageModelCatalog();
  const draft = usePromptDraft(id, 'prompt', data.prompt ?? '');
  const restoredCount = getCanvasHistoryReuseOptions(data)?.count;
  const [count, setCount] = useState(() => restoredCount ?? 1);
  useEffect(() => { setCount(restoredCount ?? 1); }, [restoredCount]);
  const [payloadOpen, setPayloadOpen] = useState(false);
  const imageOwner = useImageNodeResult(id);

  const isGenerating = data.isGenerating === true;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const generationError = typeof (data as Record<string, unknown>).generationError === 'string'
    && String((data as Record<string, unknown>).generationError).trim()
    ? String((data as Record<string, unknown>).generationError).trim()
    : null;
  const qaFaceIssue = typeof (data as Record<string, unknown>).qaFaceIssue === 'string'
    && String((data as Record<string, unknown>).qaFaceIssue).trim()
    ? String((data as Record<string, unknown>).qaFaceIssue).trim()
    : null;
  const elapsedLabel = useLiveElapsedLabel(startedAt, isGenerating);

  const frameStatus: NodeFrameStatus | undefined = isGenerating
    ? { kind: 'generating', startedAt }
    : generationError
      ? { kind: 'error', label: generationError }
      : undefined;

  const resultBatch = imageOwner
    && typeof imageOwner.data.batchId === 'string'
    && imageOwner.data.batchId
    && typeof imageOwner.data.batchIndex === 'number'
    && typeof imageOwner.data.batchTotal === 'number'
    && imageOwner.data.batchTotal > 1
    ? {
      nodeId: imageOwner.id,
      batchId: imageOwner.data.batchId,
      index: imageOwner.data.batchIndex + 1,
      total: imageOwner.data.batchTotal,
      collapsed: imageOwner.data.batchCollapsed === true,
    }
    : null;
  const storedBox = resolveNodeBox(CANVAS_NODE_TYPES.imageEdit, width, height, imageOwner ? {} : MEDIA_GENERATOR_RESIZE);
  const box = imageOwner?.data.aspectRatio && !data.imagePositionLocked && !dragging
    ? fitImageResultBox(imageOwner.data.aspectRatio, storedBox, MEDIA_GENERATOR_RESIZE) : storedBox;
  useLayoutEffect(() => {
    if (box.width === storedBox.width && box.height === storedBox.height) return;
    useCanvasStore.setState(state => ({ nodes: state.nodes.map(node => node.id === id
      ? { ...node, ...box, measured: { ...node.measured, ...box }, style: { ...node.style, ...box } } : node), revision: state.revision + 1 }));
  }, [id, box.width, box.height, storedBox.width, storedBox.height]);

  const firstUsable = catalog.find((entry) => entry.usable);
  const modelConfig = data.modelConfig
    ?? (firstUsable ? { entryId: firstUsable.id, ratio: firstUsable.supportedRatios[0] ?? 'auto', extraParams: {} } : null);
  const ratio = readGenerationConfiguration({ modelConfig }).aspectRatio;

  return (
    <>
      <NodeFrame
        type={CANVAS_NODE_TYPES.imageEdit}
        selected={selected}
        icon={<Sparkles />}
        className="node-frame--media-generator"
        title={resolveNodeDisplayName(CANVAS_NODE_TYPES.imageEdit, data)}
        onRename={(displayName) => updateNodeData(id, { displayName })}
        meta={ratio && ratio !== 'auto' ? ratio : undefined}
        status={frameStatus}
        badges={(
          <>
            {resultBatch ? (
              <BatchStackControl
                nodeId={resultBatch.nodeId}
                batchId={resultBatch.batchId}
                index={resultBatch.index}
                total={resultBatch.total}
                collapsed={resultBatch.collapsed}
                selected={Boolean(selected)}
              />
            ) : null}
          </>
        )}
        actions={(
          <>
            {parentBatchOverlay ? (
              <button
                type="button"
                className="nodrag text-[#00c1cd]"
                aria-label="勾选参与批量生成"
                onClick={(event) => {
                  event.stopPropagation();
                  useCanvasStore.setState((s) => ({
                    nodes: s.nodes.map((n) => (n.id === id ? { ...n, selected: !n.selected } : n)),
                  }));
                }}
              >
                {selected ? <CheckSquare /> : <Square />}
              </button>
            ) : null}
            {showPayloadPreview ? (
              <button
                type="button"
                className="nodrag"
                aria-label={t('node.imageEdit.payloadDebug')}
                title={t('node.imageEdit.payloadDebug')}
                onClick={(event) => {
                  event.stopPropagation();
                  setPayloadOpen(true);
                }}
              >
                <Bug />
              </button>
            ) : null}
          </>
        )}
        variant="media"
        {...box}
        resize={{ ...MEDIA_GENERATOR_RESIZE, minWidth: Math.min(MEDIA_GENERATOR_RESIZE.minWidth, box.width), minHeight: Math.min(MEDIA_GENERATOR_RESIZE.minHeight, box.height) }}
      >
        <div className="relative h-full w-full">
          {imageOwner ? (
            <>
              <ImageResultPreview key={imageOwner.id} owner={imageOwner} {...box} />
              <InPlaceGridCropOverlay nodeId={id} imageUrl={imageOwner.data.imageUrl} />
              {qaFaceIssue && !isGenerating ? (
                <span
                  data-testid="image-node-qa-face-badge"
                  className="pointer-events-none absolute bottom-2 left-2 z-20 inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-black/75 px-2 py-0.5 text-[11px] text-amber-300 backdrop-blur-sm"
                >
                  <AlertTriangle className="size-3 shrink-0" />
                  <span>{qaFaceIssue}</span>
                </span>
              ) : null}
            </>
          ) : (
            <GeneratorFace
              kind="image"
              generating={isGenerating}
              badge={data.assetType === 'scene' ? '场景' : data.assetType === 'prop' ? '道具' : null}
              caption={
                isGenerating
                  ? '画面生成中...'
                  : data.assetType === 'scene' && data.prompt?.trim()
                    ? '场景生成提示词已产出，点击查看'
                    : data.assetType === 'prop' && data.prompt?.trim()
                      ? '道具生成提示词已产出，点击查看'
                      : undefined
              }
            />
          )}

          {isGenerating ? (
            <div
              data-testid="image-node-generating-overlay"
              className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/65 p-4 text-center backdrop-blur-[2px]"
            >
              <Loader2 className="size-6 animate-spin text-[#00c1cd]" />
              <span className="text-xs font-medium text-white">画面生成中...</span>
              <span className="font-mono text-[11px] tabular-nums text-[#7ce8ef]">{elapsedLabel}</span>
              <button type="button" className="pointer-events-auto nodrag rounded px-2 py-1 text-xs text-white hover:bg-white/15"
                onClick={(event) => { event.stopPropagation(); cancelNodeGeneration(id); }}>取消</button>
            </div>
          ) : generationError ? (
            <div
              data-testid="image-node-error-banner"
              className="nodrag absolute inset-x-2.5 bottom-2.5 z-30 flex items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-[#221416]/95 px-3 py-2 text-xs text-red-200 shadow-lg backdrop-blur-md"
            >
              <span className="line-clamp-2 flex-1 text-[11px]" title={generationError}>{generationError}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
                onClick={(event) => {
                  event.stopPropagation();
                  void submitNodeGeneration(id);
                }}
              >
                <RefreshCw className="size-3" />
                <span>{data.generationJobId || data.generationRetryResultUrl ? '查询原任务' : '重试'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </NodeFrame>
      {(selected || payloadOpen) && <ImageEditComposer id={id} data={data} selected={selected} draft={draft} catalog={catalog}
        modelConfig={modelConfig} fallbackCount={count} onFallbackCount={setCount}
        payloadOpen={payloadOpen} onClosePreview={() => setPayloadOpen(false)} />}
    </>
  );
});

ImageEditNode.displayName = 'ImageEditNode';

function ImageResultPreview({ owner, width, height }: { owner: ImageResultOwner; width: number; height: number }) {
  const { t } = useTranslation();
  const image = useCanvasImageThumbnail({
    imageUrl: owner.data.imageUrl, previewImageUrl: owner.data.previewImageUrl, width, height,
  });
  return <CanvasNodeImage src={image.src} fallbackSrcs={image.fallbackSrcs} pending={image.pending}
    alt={t('node.imageNode.generatedAlt')} viewerSourceUrl={image.viewerSrc} draggable={false} className="h-full w-full object-contain" />;
}

/** Mount graph-dependent controls only for the active node, preserving large-canvas culling. */
function ImageEditComposer({ id, data, selected, draft, catalog, modelConfig, fallbackCount, onFallbackCount, payloadOpen, onClosePreview }: {
  id: string; data: ImageEditNodeData; selected: boolean; draft: PromptDraft; catalog: readonly CatalogEntry[];
  modelConfig: ModelConfigValue | null; fallbackCount: number; onFallbackCount(count: number): void;
  payloadOpen: boolean; onClosePreview(): void;
}) {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore(state => state.updateNodeData);
  const [cameraOpen, setCameraOpen] = useState(false);
  const changeModel = (next: ModelConfigValue) => updateNodeData(id, { modelConfig: next,
    ...(next.entryId !== modelConfig?.entryId ? { channelModeId: undefined, referenceSlots: undefined } : {}) });
  const batch = useImageGenerationCount(id, modelConfig, data.imageBatchCount ?? fallbackCount, changeModel, next => {
    updateNodeData(id, { imageBatchCount: next });
    onFallbackCount(next);
  });
  return <>
      <NodeComposer
        nodeId={id}
        open={selected}
        draft={draft}
        blockedReason={!modelConfig ? '请先添加可用的图片模型渠道' : catalog.find(entry => entry.id === modelConfig.entryId)?.notReadyReason}
        placeholder={t('node.imageEdit.promptPlaceholder')}
        slashCommands={[{ id: 'camera', label: t('cameraControl.title'), focusEditor: false, run: () => setCameraOpen(true) }]}
        onPasteImage={(file) => pasteImageAsReference(id, file)}
        resolvePastedImage={(event) => resolveClipboardImageFile(event.nativeEvent)}
        requestOptions={() => ({ count: batch.requestCount })}
        params={(
          <>
            <ImageModelControls iconOnly batch={batch.requestCount === undefined ? undefined : batch} nodeId={id} catalog={catalog} value={modelConfig} onChange={changeModel} />
            <CanvasCameraControlPopover compact open={cameraOpen} onOpenChange={setCameraOpen}
              cameraControl={data.cameraControl} onCameraControlChange={cameraControl => updateNodeData(id, { cameraControl })} />
          </>
        )}
      />
      <PayloadPreviewDialog
        nodeId={id}
        open={payloadOpen}
        options={{ ...(getCanvasHistoryReuseOptions(data) ?? {}), count: batch.requestCount }}
        onClose={onClosePreview}
      />
  </>;
}
