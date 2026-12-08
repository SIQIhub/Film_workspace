import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { UiModal } from '@/components/ui';
import { useCanvasStore } from '@/stores/canvasStore';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { resolveModelMode } from '@/features/channels/application/modelModes';
import { showErrorDialog } from '../application/errorDialog';
import { detectAspectRatio } from '../application/imageData';
import { imageToDataUrl } from '../siqi/image-source';
import { cropDataUrl, splitDataUrl, upscaleDataUrl } from '../siqi/canvas-image-data';
import { CanvasNodeLayerDecompositionDialog } from '../siqi/canvas-node-layer-decomposition-dialog';
import { extractCanvasImageLayers } from '../application/imageLayerExtraction';
import { ImageCropDialog } from '../siqi/image-crop-dialog';
import { CanvasNodeSplitDialog } from '../siqi/canvas-node-split-dialog';
import { CanvasNodeUpscaleDialog } from '../siqi/canvas-node-upscale-dialog';
import { CanvasNodeAnnotationDialog } from '../siqi/canvas-node-annotation-dialog';
import { CanvasNodeRegionEditDialog } from '../siqi/canvas-node-region-edit-dialog';
import { CanvasNodeImageEditDialog } from '../siqi/canvas-node-image-edit-dialog';
import { buildCanvasTextEditPrompt, CanvasNodeTextEditDialog } from '../siqi/canvas-node-text-edit-dialog';
import { buildRegionEditPrompt } from '../siqi/image-region-edit';
import { canvasNodeFactory } from '../application/canvasServices';
import { commitImageChildren, createImageToolDraft } from '../application/imageCreativePresets';
import { readCreativeImageText } from '../application/imageCreativeEdits';
import { expressionInputForNode } from '../application/imageEmotionEdit';
import { submitNodeGeneration } from '../application/generation';
import { useImageModelCatalog } from '../application/modelCatalog';
import { useChatModelCatalog } from '../application/chatModelCatalog';
import { readMediaBlob } from '../application/media/resources';
import { CANVAS_NODE_TYPES, isImageEditNode, type ImageEditNodeData } from '../domain/canvasNodes';
import { assertCreativeTarget, type CreativeEditTarget } from './ImageCreativeTools';

const EmotionWorkspace = lazy(() => import('./MigratedEmotionWorkspace').then(module => ({ default: module.MigratedEmotionWorkspace })));
type Config = ImageEditNodeData['modelConfig'];

function transparentOutputConfig(config: Config, modeId?: string): Config {
  if (!config) return config;
  const native = resolveNativeChannelModel(config.entryId);
  if (!native) return config;
  const params = resolveModelMode(native.model, modeId).params;
  for (const param of params) {
    const explicitAlpha = /^(transparent[_-]?background|background[_-]?transparent)$/i.test(param.key);
    const background = /^(background|background[_-]?type)$/i.test(param.key);
    if (!explicitAlpha && !background) continue;
    const value = param.type === 'enum'
      ? param.options?.find(option => option.value === 'transparent' || (explicitAlpha && (option.value === true || option.value === 'true')))?.value
      : explicitAlpha && param.type === 'boolean' ? true : param.type === 'text' ? (explicitAlpha ? 'true' : 'transparent') : undefined;
    if (value !== undefined) return { ...config, extraParams: { ...config.extraParams, [param.key]: value } };
  }
  return config;
}

export function MigratedImageDialog({ target, onClose }: { target: CreativeEditTarget; onClose(): void }) {
  const { anchorId, original, sourceId, tool, title } = target;
  const savedConfig = useCanvasStore(state => {
    const node = state.nodes.find(item => item.id === anchorId);
    return isImageEditNode(node) ? node.data.modelConfig : undefined;
  });
  const first = useImageModelCatalog().find(entry => entry.usable);
  const config: Config = useMemo(() => target.modelConfig ?? savedConfig ?? (first && { entryId: first.id, ratio: 'auto', extraParams: {} }), [first, savedConfig, target.modelConfig]);
  const model = useChatModelCatalog().find(entry => entry.usable && entry.supportsMultimodal);
  const [source, setSource] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let disposed = false;
    void imageToDataUrl({ url: original }).then(url => { if (!disposed) setSource(url); })
      .catch(cause => { if (!disposed) setLoadError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { disposed = true; active.current = false; };
  }, [original]);

  const check = () => {
    if (!active.current) throw new DOMException('图片工具已关闭', 'AbortError');
    assertCreativeTarget(target);
  };
  const run = async (perform: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      check();
      await perform();
      if (active.current) onClose();
    } catch (cause) {
      if (active.current) await showErrorDialog(cause instanceof Error ? cause.message : String(cause), title);
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  };
  const output = async (items: { dataUrl: string; label: string }[]) => {
    const state = useCanvasStore.getState();
    const positions = state.findNodePositions(sourceId, items.length, 384, 288);
    const nodes = [];
    for (const [i, item] of items.entries()) {
      const aspectRatio = await detectAspectRatio(item.dataUrl);
      const imageUrl = await persistAssetBlob(await readMediaBlob(item.dataUrl));
      check();
      nodes.push(canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, positions[i], {
        imageUrl, aspectRatio, displayName: item.label, resultKind: 'generic',
      }));
    }
    commitImageChildren(sourceId, nodes, nodes[0].id);
  };
  const generate = async (prompt: string, selectedConfig: Config, guideData?: string, maskData?: string, metadata?: Partial<ImageEditNodeData>, count?: number) => {
    const { inputs, config: resolvedConfig } = expressionInputForNode(anchorId, selectedConfig);
    if (tool === 'annotation' && inputs.capacity < 2) throw new Error('标注编辑需要支持两张参考图的模型。');
    const guide = guideData && inputs.capacity >= 2 ? { imageUrl: guideData.startsWith('asset-media:') ? guideData : await persistAssetBlob(await readMediaBlob(guideData)),
      aspectRatio: await detectAspectRatio(await imageToDataUrl({ url: guideData })) } : undefined;
    const mask = inputs.maskKey && maskData
      ? maskData.startsWith('asset-media:') ? maskData : await persistAssetBlob(await readMediaBlob(maskData))
      : undefined;
    check();
    const id = createImageToolDraft(sourceId, {
      displayName: title, ...metadata, prompt, imageBatchCount: count,
      modelConfig: tool === 'removeBackground' ? transparentOutputConfig(resolvedConfig, inputs.modeId) : resolvedConfig, channelModeId: inputs.modeId,
      ...(inputs.sourceKey ? { referenceSlots: {
        [inputs.sourceKey]: guide ? [original, guide.imageUrl] : [original],
        ...(mask && inputs.maskKey ? { [inputs.maskKey]: [mask] } : {}),
      } } : {}),
    }, guide);
    onClose();
    const submitted = await submitNodeGeneration(id, { count });
    if (!submitted.ok && submitted.reason !== 'failed') await showErrorDialog(submitted.message, title);
  };
  const close = () => { if (!running.current) onClose(); };
  if (!source) return <UiModal isOpen title={title} onClose={close}><p role={loadError ? 'alert' : 'status'}>{loadError || '正在读取原图…'}</p></UiModal>;
  const common = { open: true, dataUrl: source, onClose: close };

  if (tool === 'emotion') return <Suspense fallback={null}><EmotionWorkspace target={target} source={source} onClose={onClose} /></Suspense>;
  if (tool === 'layers') return <CanvasNodeLayerDecompositionDialog {...common} anchorId={anchorId} config={config}
    onConfirm={payload => void run(async () => {
      const { inputs, config: layerModel } = expressionInputForNode(anchorId, payload.generationConfig);
      const layers = await extractCanvasImageLayers(original, payload.plannerModel, check, payload.prompt);
      check();
      if (layers.length < 2) throw new Error('没有可以拆分的前景与背景');
      const state = useCanvasStore.getState();
      const positions = state.findNodePositions(sourceId, layers.length + 1, 384, 288);
      const batch = crypto.randomUUID();
      const nodes = layers.map((layer, i) => canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, positions[i], {
        displayName: layer.label, imageUrl: layer.imageUrl, aspectRatio: layer.aspectRatio, resultKind: 'generic',
        imageLayerSourceId: sourceId, imageLayerSetId: batch, imageLayerIndex: i,
        batchId: batch, batchIndex: i, batchTotal: layers.length, batchPrimary: i === 0, batchCollapsed: true,
      }));
      const prompt = [payload.prompt, '请输出一张完整的不透明背景图，移除已提取的前景（' +
        layers.slice(1).map(layer => layer.label).join('、') + '），自然补全被遮挡的内容。保留未被遮挡的背景像素及原始构图。'].join('\n');
      const background = layers[0].imageUrl;
      const repair = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, positions[layers.length], {
        imageLayerSourceId: sourceId, imageLayerSetId: batch, imageLayerIndex: 0,
        displayName: '修补背景', prompt, modelConfig: layerModel, channelModeId: inputs.modeId,
        ...(inputs.sourceKey ? { referenceSlots: {
          [inputs.sourceKey]: inputs.capacity >= 2 ? [original, background] : [original],
          ...(inputs.maskKey ? { [inputs.maskKey]: [background] } : {}),
        } } : {}),
      });
      commitImageChildren(sourceId, [...nodes, repair], repair.id,
        inputs.capacity >= 2 ? [{ source: nodes[0].id, target: repair.id }] : []);
      onClose();
      const result = await submitNodeGeneration(repair.id);
      if (!result.ok && result.reason !== 'failed') await showErrorDialog(result.message, '修补背景');
    })} />;
  if (tool === 'crop') return <ImageCropDialog {...common} confirmLoading={busy}
    onConfirm={rect => void run(async () => output([{ dataUrl: await cropDataUrl(source, rect), label: title }]))} />;
  if (tool === 'split') return <CanvasNodeSplitDialog {...common}
    onConfirm={grid => void run(async () => output((await splitDataUrl(source, grid)).map(tile => ({
      dataUrl: tile.dataUrl, label: title + ' ' + (tile.row + 1) + '-' + (tile.column + 1),
    }))))} />;
  if (tool === 'resize') return <CanvasNodeUpscaleDialog {...common}
    onConfirm={params => void run(async () => output([{ dataUrl: await upscaleDataUrl(source, params), label: title }]))} />;
  if (tool === 'annotate' || tool === 'annotation') return <CanvasNodeAnnotationDialog {...common} image={{ url: source }} editMode={tool === 'annotation'}
    onConfirm={value => void run(async () => typeof value === 'string' ? output([{ dataUrl: value, label: title }])
      : generate('根据第二张参考图中的彩色标注，只修改被标记的区域；第一张图是原图，保持未标记区域、构图、主体和细节完全不变。标注线和标记本身不要出现在最终图片中。请完成自然、无缝的图片编辑。', config, value.annotatedDataUrl))} />;
  if (tool === 'text') return <CanvasNodeTextEditDialog {...common} modelName={model?.modelLabel}
    onDetect={async () => { check(); if (!model) throw new Error('请配置视觉文字模型'); return readCreativeImageText(original, model.id); }}
    onConfirm={({ lines }) => void run(() => generate(buildCanvasTextEditPrompt(lines), config))} />;
  if (tool === 'region') return <CanvasNodeRegionEditDialog {...common} image={{ url: source }} config={config} anchorId={anchorId}
    onConfirm={payload => void run(async () => {
      const { inputs } = expressionInputForNode(anchorId, payload.generationConfig);
      const prompt = buildRegionEditPrompt({ ...payload, annotatedReference: inputs.capacity >= 2, mask: Boolean(inputs.maskKey) });
      await generate(prompt, payload.generationConfig, payload.annotatedDataUrl, payload.maskDataUrl, {
        imageEditAnnotations: { ownerId: sourceId, items: payload.regions.map(region => ({ ...region, id: String(region.index), type: 'rect', color: '#2f7cf6', lineWidth: 2 })) },
      }, payload.count);
    })} />;
  return <CanvasNodeImageEditDialog {...common} anchorId={anchorId} config={config} preset={tool === 'removeBackground' ? 'remove-background' : undefined}
    onConfirm={({ prompt, generationConfig }) => void run(() => generate(prompt, generationConfig))} />;
}
