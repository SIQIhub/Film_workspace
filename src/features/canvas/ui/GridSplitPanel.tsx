import { openSiqiImageTool } from '../overlays/ImageCreativeTools';
import { memo, useCallback, useState } from 'react';
import { Grid3x3, Scissors, ChevronDown, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { UiButton } from '@/components/ui';
import { runNodeMediaEdit } from '../application/media';
import { requireImageTarget } from '../application/imageToolbarOperations';
import type { CanvasNode } from '@/features/canvas/domain/canvasNodes';

interface GridSplitPanelProps {
  node: CanvasNode;
  anchorNodeId?: string;
  isOpen: boolean;
  onClose: () => void;
  buttonRect: DOMRect;
}

interface GridPreset {
  labelKey: string;
  rows: number;
  cols: number;
}

const GRID_PRESETS: GridPreset[] = [
  { labelKey: 'gridSplit.presets.2x2', rows: 2, cols: 2 },
  { labelKey: 'gridSplit.presets.3x3', rows: 3, cols: 3 },
  { labelKey: 'gridSplit.presets.4x4', rows: 4, cols: 4 },
  { labelKey: 'gridSplit.presets.5x5', rows: 5, cols: 5 },
];

export const GridSplitPanel = memo(({ node, anchorNodeId = node.id, isOpen, onClose, buttonRect }: GridSplitPanelProps) => {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handlePresetSelect = useCallback(async (rows: number, columns: number) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const verifySource = () => { requireImageTarget(anchorNodeId, { nodeId: node.id, source: String(node.data.imageUrl) }); };
      if (rows * columns < 2) throw new Error('请至少选择两个格子。');
      await runNodeMediaEdit(node.id, { kind: 'image.grid', rows, columns }, { verifySource });
      onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }, [anchorNodeId, busy, node, onClose]);

  const handleCustomToggle = useCallback(() => {
    if (typeof node.data.imageUrl !== 'string') return;
    openSiqiImageTool('split', anchorNodeId, node.id, node.data.imageUrl);
    onClose();
  }, [node, anchorNodeId, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="ui-popover fixed z-100 min-w-[180px] rounded-xl p-2"
      style={{
        left: `${buttonRect.left}px`,
        top: `${buttonRect.bottom + 4}px`,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-2 py-1.5">
        <div className="flex items-center gap-2">
          <Grid3x3 className="h-4 w-4 text-accent" />
          <span className="text-sm font-medium text-text-dark">{t('gridSplit.title')}</span>
        </div>
        <UiButton variant="ghost" onClick={onClose} className="h-7 w-7 p-1">
          <X className="h-3.5 w-3.5" />
        </UiButton>
      </div>

      {/* Divider */}
      <div className="my-1.5 h-px bg-(--canvas-node-divider)" />

      {/* Preset grid options */}
      <div className="space-y-0.5">
        {GRID_PRESETS.map((preset) => (
          <UiButton variant="ghost"
            disabled={busy} key={preset.labelKey}
            type="button"
            className="h-8 w-full justify-start gap-2 rounded-md px-2.5 text-left text-xs"
            onClick={() => handlePresetSelect(preset.rows, preset.cols)}
          >
            <Grid3x3 className="h-3.5 w-3.5 text-text-muted" />
            {t(preset.labelKey)}
          </UiButton>
        ))}
      </div>

      {/* Divider */}
      <div className="my-2 h-px bg-(--canvas-node-divider)" />

      {/* Custom grid option */}
      <div className="space-y-2">
        <UiButton variant="ghost"
          type="button"
          className="h-8 w-full justify-start gap-2 rounded-md px-2.5 text-left text-xs"
          onClick={handleCustomToggle}
        >
          <Scissors className="h-3.5 w-3.5 text-text-muted" />
          <span className="flex-1">{t('gridSplit.custom')}</span>
          <ChevronDown className="h-3 w-3" />
        </UiButton>

        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </div>
  );
});

GridSplitPanel.displayName = 'GridSplitPanel';
