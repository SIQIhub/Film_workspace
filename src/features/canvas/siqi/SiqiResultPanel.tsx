import { useEffect } from 'react';
import type { CanvasNode } from '../domain/canvasNodes';
import type { AssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { showErrorDialog } from '../application/errorDialog';
import { AppModal } from './app-modal';
import { buildAnglePrompt } from './canvas-angle-prompt';
import { CanvasNodeAnglePanel } from './canvas-node-angle-dialog';
import { CanvasNodeLightingPanel } from './canvas-node-lighting-dialog';
import { CanvasPanoramaConfigModal } from './canvas-panorama-config-modal';
import './siqi-result-panel.css';

type ResultTool = 'multiAngle' | 'lighting' | 'panorama';

interface Props {
  kind: ResultTool;
  source: string;
  display: AssetDisplaySource;
  nodes: CanvasNode[];
  anchor: DOMRect;
  onClose(): void;
  onCopyPrompt(prompt: string): void;
  onSubmit(tool: { id: ResultTool; prompt: string; params: Record<string, unknown> }): void;
}

export function SiqiResultPanel({ kind, source, display, nodes, anchor, onClose, onCopyPrompt, onSubmit }: Props) {
  useEffect(() => {
    if (kind !== 'panorama' && display.error) {
      onClose();
      void showErrorDialog(display.error, '无法读取原图');
    }
  }, [kind, display.error, onClose]);

  if (kind === 'panorama') {
    return <CanvasPanoramaConfigModal open onCancel={onClose} nodes={nodes} previewImageUrl={source} onCopyPrompt={onCopyPrompt}
      onConfirm={(prompt, config) => onSubmit({ id: kind, prompt, params: {
        sourceMode: config.sourceMode === 'ai' ? 'text' : 'image',
        projection: config.projection, smartBase: config.smartBase, directImageUrl: config.directImageUrl,
        referenceImages: config.referenceImages.map(image => image.url),
      } })} />;
  }
  if (!display.url) return null;
  if (kind === 'lighting') {
    return <AppModal flush open centered wrapClassName="siqi-components canvas-themed-surface siqi-result-panel" title={null} closable={false} footer={null} width={720} onCancel={onClose}>
      <CanvasNodeLightingPanel dataUrl={display.url} onClose={onClose} onConfirm={(options, prompt) => onSubmit({
        id: kind, prompt, params: { ...options, referenceImages: [source] },
      })} />
    </AppModal>;
  }
  return <div className="siqi-components canvas-themed-surface siqi-result-panel" style={{ position: 'fixed', left: anchor.left, top: anchor.bottom + 6, width: 640 }}>
    <CanvasNodeAnglePanel dataUrl={display.url} onClose={onClose} onConfirm={params => onSubmit({
      id: kind, prompt: buildAnglePrompt(params), params: { ...params, referenceImages: [source] },
    })} />
  </div>;
}
