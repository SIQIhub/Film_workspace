import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCanvasStore } from '@/stores/canvasStore';
import { generatedImageVersions } from '../application/imageNodeResult';
import { UiButton, UiModal } from '@/components/ui';
import { CanvasMediaVersionModal, type CanvasMediaVersion } from '../siqi/canvas-media-version-modal';
import { canvasNodeFactory } from '../application/canvasServices';
import { commitImageChildren } from '../application/imageCreativePresets';
import { showErrorDialog } from '../application/errorDialog';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { CanvasNineGridPicker } from '../siqi/canvas-nine-grid-picker';
import { applyToolbarPreset } from '../overlays/SiqiImageToolbarMenus';
import { imageVersions, removeImageVersion, requireImageTarget, restoreImageVersion, selectGeneratedImageVersion, type ImageActionTarget } from '../application/imageToolbarOperations';
import { runNodeMediaEdit } from '../application/media';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../domain/canvasNodes';

export function ImageResultToolsPanel({ kind, anchorId, target, node, onClose }: {
  kind: 'imagePresets' | 'imageResize' | 'imageVersions'; anchorId: string; target: ImageActionTarget; node: CanvasNode; onClose(): void;
}) {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const display = useAssetDisplaySource(target.source);
  const run = async (apply: () => unknown) => {
    setBusy(true);
    setError('');
    try { requireImageTarget(anchorId, target); await apply(); onClose(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  if (kind === 'imagePresets') return <div className="siqi-components">
    <CanvasNineGridPicker toolbar open onOpenChange={open => { if (!open) onClose(); }}
      onSelect={id => void run(() => applyToolbarPreset(anchorId, target, id))} />
    {error && <p role="alert">{error}</p>}
  </div>;
  if (kind === 'imageVersions') return <ImageVersionHistory anchorId={anchorId} target={target} node={node} onClose={onClose} />;
  return <UiModal isOpen title="调整图片尺寸" onClose={onClose} containerClassName="canvas-themed-surface" widthClassName="w-[min(520px,90vw)]">
    {kind === 'imageResize' && <div className="space-y-3">
      {display.url && <img src={display.url} alt="待调整的原图" className="max-h-44 w-full object-contain" onLoad={event => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        setDimensions(current => ({ width: current.width || naturalWidth, height: current.height || naturalHeight }));
      }} />}
      <div className="flex gap-3">{(['width', 'height'] as const).map((key, index) => <label key={key} className="flex-1 text-sm">{index ? '高度（像素）' : '宽度（像素）'}
        <input className="ui-input w-full" type="number" min={1} max={16384} value={dimensions[key] || ''} onChange={event => setDimensions({ ...dimensions, [key]: Number(event.target.value) })} /></label>)}</div>
      <UiButton variant="primary" disabled={busy || !dimensions.width || !dimensions.height} onClick={() => void run(() => runNodeMediaEdit(target.nodeId, { kind: 'image.resize', ...dimensions }, { verifySource: () => { requireImageTarget(anchorId, target); } }))}>保存尺寸副本</UiButton>
    </div>}
    {(error || display.error) && <p role="alert" className="text-sm text-danger">{error || display.error}</p>}
  </UiModal>;
}

type VersionEntry = {
  version: CanvasMediaVersion;
  source: string;
  resultId?: string;
  apply(): void;
};

function ImageVersionHistory({ anchorId, target, node, onClose }: {
  anchorId: string; target: ImageActionTarget; node: CanvasNode; onClose(): void;
}) {
  const results = useCanvasStore(useShallow(state => generatedImageVersions(anchorId, state.nodes, state.edges).ready));
  const anchor = useCanvasStore(state => state.nodes.find(item => item.id === anchorId));
  const entries: VersionEntry[] = [];
  const currentId = 'result-' + node.id;
  for (const [index, saved] of imageVersions(node).entries()) {
    if (saved.imageUrl === target.source) continue;
    entries.push({
      version: { id: 'saved-' + index, number: entries.length + 1,
        createdAt: saved.generatedAt && Number.isFinite(new Date(saved.generatedAt).valueOf()) ? new Date(saved.generatedAt).toISOString() : '',
        source: saved.generatedAt !== undefined ? 'generate' : 'upload',
        media: { content: saved.imageUrl, previewContent: saved.previewImageUrl ?? undefined },
        generation: { prompt: saved.sourcePrompt, size: saved.aspectRatio } },
      source: saved.imageUrl, apply: () => restoreImageVersion(anchorId, target, saved),
    });
  }
  const owners = results.some(item => item.id === node.id) ? results : [...results, node];
  for (const owner of owners) {
    const data = owner.data;
    if (typeof data.imageUrl !== 'string') continue;
    const source = data.imageUrl;
    const stamp = Number(data.generationJobUpdatedAt || data.generationStartedAt);
    const version: CanvasMediaVersion = {
      id: 'result-' + owner.id, number: entries.length + 1,
      createdAt: stamp > 0 && Number.isFinite(new Date(stamp).valueOf()) ? new Date(stamp).toISOString() : '',
      source: data.sourceFileName || owner.type === CANVAS_NODE_TYPES.upload ? 'upload' : 'generate',
      media: { content: source, previewContent: typeof data.previewImageUrl === 'string' ? data.previewImageUrl : undefined },
      generation: {
        prompt: typeof data.sourcePrompt === 'string' ? data.sourcePrompt : undefined,
        size: typeof data.aspectRatio === 'string' ? data.aspectRatio : undefined,
        model: typeof data.model === 'string' ? data.model : undefined,
        taskDurationMs: typeof data.generationDurationMs === 'number' ? data.generationDurationMs : undefined,
      },
    };
    entries.push({ version, source, resultId: owner.id, apply: () => selectGeneratedImageVersion(anchorId, target, owner.id, source) });
  }
  const withVersion = (id: string, task: (entry: VersionEntry) => void) => {
    try {
      const owner = requireImageTarget(anchorId, target);
      const entry = entries.find(item => item.version.id === id);
      if (!entry) throw new Error('此版本已不存在');
      if (entry.resultId && entry.resultId !== owner.id) {
        const state = useCanvasStore.getState();
        if (!generatedImageVersions(anchorId, state.nodes, state.edges).ready.some(item => item.id === entry.resultId && item.data.imageUrl === entry.source)) {
          throw new Error('该版本已更改或断开');
        }
      } else if (!entry.resultId && !imageVersions(owner).some(item => item.imageUrl === entry.source)) throw new Error('该版本已移除');
      task(entry);
      return true;
    } catch (cause) {
      void showErrorDialog(cause instanceof Error ? cause.message : String(cause), '图片版本');
      return false;
    }
  };
  return <CanvasMediaVersionModal node={{ id: anchorId, title: String(anchor?.data.displayName || 'AI 图片'),
    versions: entries.map(item => item.version), currentId, locked: Boolean(anchor?.data.imagePositionLocked),
    metadata: { status: anchor?.data.isGenerating ? 'loading' : undefined } }}
    onClose={onClose} onAdopt={(_, id) => withVersion(id, entry => entry.apply())}
    onDelete={(_, id) => withVersion(id, entry => removeImageVersion(anchorId, target, entry.source, entry.resultId))}
    onExtract={(_, id) => withVersion(id, entry => {
      const sourceId = entry.resultId ?? target.nodeId;
      const state = useCanvasStore.getState();
      const child = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, state.findNodePosition(sourceId, 384, 288), {
        imageUrl: entry.source, previewImageUrl: entry.version.media.previewContent ?? null,
        aspectRatio: entry.version.generation?.size || '1:1', sourcePrompt: entry.version.generation?.prompt,
        displayName: String(anchor?.data.displayName || '图片') + ' · V' + entry.version.number,
      });
      commitImageChildren(sourceId, [child], child.id);
      onClose();
    })} />;
}
