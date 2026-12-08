import { useMemo } from 'react';
import { useInternalNode, useStore, useViewport } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { CanvasEmotionWorkspace } from '../siqi/canvas-emotion-workspace';
import type { CanvasImageEmotionPayload } from '../siqi/canvas-node-emotion-panel';
import { readMediaBlob } from '../application/media/resources';
import { expressionInputForNode } from '../application/imageEmotionEdit';
import { commitImageChildren } from '../application/imageCreativePresets';
import { canvasNodeFactory } from '../application/canvasServices';
import { CANVAS_NODE_TYPES } from '../domain/canvasNodes';
import { submitNodeGeneration } from '../application/generation';
import { showErrorDialog } from '../application/errorDialog';
import { assertCreativeTarget, type CreativeEditTarget } from './ImageCreativeTools';
import { detectAspectRatio } from '../application/imageData';
import { useImageToolSource } from '../siqi/use-image-tool-source';
import { UiModal } from '@/components/ui';

export function MigratedEmotionWorkspace({ target, source, onClose }: { target: CreativeEditTarget; source: string; onClose(): void }) {
  const node = useInternalNode(target.anchorId);
  const { x, y, zoom } = useViewport();
  const container = useStore(state => state.domNode);
  const containerRef = useMemo(() => ({ current: container }), [container]);
  const viewport = useMemo(() => ({ x, y, k: zoom }), [x, y, zoom]);
  const { size, error } = useImageToolSource(source);
  if (!size) return <UiModal isOpen onClose={onClose} title="表情调整"><p role={error ? 'alert' : 'status'}>{error || '正在读取原图…'}</p></UiModal>;
  if (!node || !container) return null;
  const apply = async (payload: CanvasImageEmotionPayload) => {
    assertCreativeTarget(target);
    const { inputs, config } = expressionInputForNode(target.anchorId);
    if (inputs.capacity < 2) throw new Error('表情编辑需要能够接收两张参考图的图片模型。');
    const [regionSource, faceSource, mask] = await Promise.all([
      persistAssetBlob(await readMediaBlob(payload.sourceDataUrl)),
      persistAssetBlob(await readMediaBlob(payload.characterDataUrl)),
      inputs.maskKey ? persistAssetBlob(await readMediaBlob(payload.maskDataUrl)) : undefined,
    ]);
    const portraitRatio = await detectAspectRatio(payload.characterDataUrl);
    assertCreativeTarget(target);
    const graph = useCanvasStore.getState();
    const [regionPosition, facePosition, draftPosition] = graph.findNodePositions(target.sourceId, 3, 384, 288);
    const region = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload, regionPosition, {
      displayName: '表情编辑区域', imageUrl: regionSource, aspectRatio: payload.editRegion.width + ':' + payload.editRegion.height,
    });
    const face = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.upload, facePosition, {
      displayName: payload.characterName, imageUrl: faceSource, aspectRatio: portraitRatio,
    });
    const draft = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.imageEdit, draftPosition, {
      displayName: '表情 · ' + payload.label, prompt: payload.prompt, modelConfig: config, channelModeId: inputs.modeId,
      imageEmotionComposite: { original: target.original, region: payload.editRegion, faceBox: payload.faceBox },
      ...(inputs.sourceKey ? { referenceSlots: {
        [inputs.sourceKey]: [regionSource, faceSource], ...(inputs.maskKey && mask ? { [inputs.maskKey]: [mask] } : {}),
      } } : {}),
    });
    commitImageChildren(target.sourceId, [region, face, draft], draft.id, [
      { source: region.id, target: draft.id }, { source: face.id, target: draft.id },
    ], [region, face]);
    onClose();
    const result = await submitNodeGeneration(draft.id);
    if (!result.ok && result.reason !== 'failed') await showErrorDialog(result.message, '表情调整');
  };
  return <CanvasEmotionWorkspace node={{ id: target.anchorId, position: node.internals.positionAbsolute,
    width: node.measured.width ?? node.width ?? 384, height: node.measured.height ?? node.height ?? 288,
    metadata: { content: source, naturalWidth: size.width, naturalHeight: size.height } }}
    viewport={viewport} containerRef={containerRef} onClose={onClose} onConfirm={apply} />;
}
