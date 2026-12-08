import { useRef, useState } from 'react';
import { Camera, ChevronDown, Ellipsis, Grid3x3, Palette, SlidersHorizontal, Sparkles } from 'lucide-react';
import { createImagePresetDraft, IMAGE_CREATIVE_PRESETS } from '../application/imageCreativePresets';
import { requireImageTarget, type ImageActionTarget } from '../application/imageToolbarOperations';
import { showErrorDialog } from '../application/errorDialog';
import { runNodeMediaEdit } from '../application/media';
import { buildImageToolbarTools, getNineGridMenuItems } from '../siqi/canvas-image-toolbar-tools';
import { CanvasNineGridPicker } from '../siqi/canvas-nine-grid-picker';
import { NodeDockMenuButton, type ToolbarTool } from '../siqi/canvas-node-tool-menu';
import { openSiqiImageTool } from './ImageCreativeTools';
import type { NodeAction } from './nodeActions';
import { MEDIAKIT_TOOLS } from '@/features/mediakit/catalog';
import { openMediaKitTool } from '@/features/mediakit/MediaKitTools';
import { useCanvasStore } from '@/stores/canvasStore';

export function applyToolbarPreset(anchorId: string, target: ImageActionTarget, toolId: number) {
  requireImageTarget(anchorId, target);
  const key = getNineGridMenuItems().find(item => item.toolId === toolId)?.id;
  const preset = IMAGE_CREATIVE_PRESETS.find(item => item.id === key);
  if (!preset) throw new Error('找不到对应的图片预设。');
  return createImagePresetDraft(target.nodeId, preset);
}

export function SiqiImageToolbarMenus({ anchorId, target, actions, customActions, onAction, onCustomize, compact }: {
  anchorId: string; target: ImageActionTarget; actions: NodeAction[]; customActions?: NodeAction[];
  onAction(action: NodeAction, anchor: HTMLElement): void; onCustomize(): void; compact: boolean;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [hoverGrid, setHoverGrid] = useState<{ r: number; c: number }>({ r: 3, c: 3 });
  const openedTarget = useRef<ImageActionTarget | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const byId = new Map(actions.map(item => [item.id, item]));
  const onOpenChange = (id: string, open: boolean) => {
    if (open) openedTarget.current = target;
    setOpenMenuId(current => open ? id : current === id ? null : current);
  };
  const run = (task: () => unknown) => {
    try {
      const selected = openedTarget.current ?? target;
      requireImageTarget(anchorId, selected);
      if (selected.nodeId !== target.nodeId || selected.source !== target.source) throw new Error('图片已更改，请重新打开工具菜单。');
      void Promise.resolve(task()).catch(error => showErrorDialog(String(error), '图片工具'));
    } catch (error) { void showErrorDialog(error instanceof Error ? error.message : String(error), '图片工具'); }
  };
  const invoke = (id: string) => {
    const action = byId.get(id);
    const host = controls.current;
    if (action && host) onAction(action, host.querySelector<HTMLElement>('[aria-expanded="true"]') ?? host);
  };
  const openTool = (tool: Parameters<typeof openSiqiImageTool>[0]) => openSiqiImageTool(tool, anchorId, target.nodeId, target.source);
  const items: ToolbarTool[] = buildImageToolbarTools({}, {
    onUpload: () => invoke(byId.has('replaceImage') ? 'replaceImage' : 'reupload'),
    onToggleFreeResize: () => invoke('lockImage'),
    onAnnotate: () => openTool('annotate'), onAnnotationEdit: () => openTool('annotation'),
    onTextEdit: () => openTool('text'), onRegionEdit: () => openTool('region'),
    onRemoveBackground: () => openTool('removeBackground'), onLayerDecomposition: () => openTool('layers'),
    onEmotion: () => openTool('emotion'), onPortraitTexture: () => openTool('texture'),
    onCrop: () => openTool('crop'), onUpscale: () => openTool('resize'), onSuperResolve: () => openTool('resize'),
    onAngle: () => invoke('multiAngle'), onLighting: () => invoke('lighting'), onPanorama: () => invoke('panorama'),
    onPrevis: () => openTool('previs'), onViewImage: () => invoke('preview'),
    onCopyPrompt: () => invoke('copySourcePrompt'), onReversePrompt: () => invoke('reversePrompt'),
  }).filter(tool => tool.id !== 'resize' && (tool.id !== 'copyPrompt' || byId.has('copySourcePrompt')));
  items.push(...MEDIAKIT_TOOLS.filter(tool => tool.media === 'image').map((tool, index) => ({ id: `mediakit-${tool.id}`, label: tool.label,
    group: 'process' as const, section: 'AI MediaKit', order: 70 + index, icon: <SlidersHorizontal />, onClick: () => openMediaKitTool(tool.id, anchorId) })));
  const group = (name: ToolbarTool['group']) => items.filter(item => item.group === name).map(item => ({
    ...item, onClick: () => run(item.onClick),
  }));
  const stageQuickIds = ['stage-content-parse', 'stage-to-panorama', 'stage-to-video', 'stage-expand', 'stage-replace-material', 'stage-add-to-film'] as const;
  const consumed = new Set(['imagePresets', 'multiAngle', 'lighting', 'panorama', 'gridSplit', 'imageResize',
    'preview', 'download', 'copySourcePrompt', 'reversePrompt', 'replaceImage', 'reupload', 'stage-hd', 'stage-grid-crop', ...stageQuickIds, ...actions.filter(a => a.id.startsWith('image-creative-')).map(a => a.id)]);
  const extras: ToolbarTool[] = actions.filter(a => !consumed.has(a.id)).map((a, index) => ({
    id: a.id, order: 100 + index, label: a.label, icon: a.icon, danger: a.tone === 'danger', group: 'more', section: '节点操作',
    onClick: () => run(() => invoke(a.id)),
  }));
  const preferences: ToolbarTool = { id: 'toolbarPreferences', order: 1000, label: '自定义工具栏', group: 'more', section: '节点操作',
    icon: <SlidersHorizontal />, onClick: onCustomize };
  const control = { mediaMenu: true, openMenuId, onOpenChange };
  const startGridCrop = (rows: number, cols: number) => {
    useCanvasStore.getState().updateNodeData(anchorId, {
      isGridCropMode: true,
      gridCropRows: rows,
      gridCropCols: cols,
      gridCropColSplits: undefined,
      gridCropRowSplits: undefined,
      gridCropCustomMask: Array.from({ length: rows * cols }, () => true),
    });
    setOpenMenuId(null);
  };
  return <div className="siqi-components relative flex min-w-0 items-center" ref={controls}>
    {group('primary').map(tool => <button key={tool.id} type="button" className="canvas-action" aria-label={tool.label}
      title={tool.description} onClick={() => { openedTarget.current = target; tool.onClick(); }}>{tool.icon}{!compact && tool.label}</button>)}
    {stageQuickIds.slice(0, 4).map(jid => {
      const action = byId.get(jid);
      return action ? (
        <button
          key={jid}
          type="button"
          className="canvas-action"
          aria-label={action.label}
          title={action.label}
          onClick={event => onAction(action, event.currentTarget)}
        >
          {action.icon}
          {!compact && action.label}
        </button>
      ) : null;
    })}

    <div className="relative">
      <button
        type="button"
        className="canvas-action"
        aria-label="高清超分"
        aria-expanded={openMenuId === 'jy-hd'}
        onClick={() => onOpenChange('jy-hd', openMenuId !== 'jy-hd')}
      >
        <Sparkles className="size-4" />
        {!compact && '高清'}
        <ChevronDown className="canvas-action__chevron" />
      </button>
      {openMenuId === 'jy-hd' ? (
        <div role="menu" aria-label="高清分辨率菜单" className="absolute left-0 top-10 z-50 w-[166px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-xs text-white shadow-2xl">
          {([
            { label: '2K', tag: '限免', width: 2048 },
            { label: '4K', tag: '10 积分', width: 3840 },
            { label: '8K', tag: '25 积分', width: 7680 },
          ] as const).map((opt) => (
            <button
              key={opt.label}
              type="button"
              role="menuitem"
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
              onClick={() => {
                setOpenMenuId(null);
                run(() => openSiqiImageTool('resize', anchorId, target.nodeId, target.source));
              }}
            >
              <span>{opt.label}</span>
              <span className="rounded bg-[#00c1cd]/15 px-1.5 py-0.5 text-[10px] text-[#7ce8ef]">{opt.tag}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>

    <div className="relative">
      <button
        type="button"
        className="canvas-action"
        aria-label="宫格裁切"
        aria-expanded={openMenuId === 'jy-grid-crop'}
        onClick={() => onOpenChange('jy-grid-crop', openMenuId !== 'jy-grid-crop')}
      >
        <Grid3x3 className="size-4" />
        {!compact && '宫格裁切'}
        <ChevronDown className="canvas-action__chevron" />
      </button>
      {openMenuId === 'jy-grid-crop' ? (
        <div
          role="menu"
          aria-label="宫格裁切菜单"
          data-testid="jy-grid-crop-dropdown"
          className="absolute left-0 top-10 z-50 w-[176px] rounded-xl border border-white/15 bg-[#202126] p-2 text-xs text-white shadow-2xl"
        >
          {([
            { label: '4宫格（2×2）', r: 2, c: 2 },
            { label: '9宫格（3×3）', r: 3, c: 3 },
            { label: '16宫格（4×4）', r: 4, c: 4 },
            { label: '25宫格（5×5）', r: 5, c: 5 },
          ] as const).map((preset) => (
            <button
              key={preset.label}
              type="button"
              role="menuitem"
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-white/10"
              onClick={() => startGridCrop(preset.r, preset.c)}
            >
              <span>{preset.label}</span>
            </button>
          ))}
          <div className="my-1.5 h-[0.5px] bg-white/10" />
          <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] text-[#949494]">
            <span>自定义宫格</span>
            <span className="font-mono text-[#7ce8ef]">{`${hoverGrid.r}×${hoverGrid.c}`}</span>
          </div>
          <div className="grid grid-cols-5 gap-1 p-0.5" data-testid="jy-grid-5x5-hover-matrix">
            {Array.from({ length: 25 }, (_, idx) => {
              const r = Math.floor(idx / 5) + 1;
              const c = (idx % 5) + 1;
              const active = r <= hoverGrid.r && c <= hoverGrid.c;
              return (
                <button
                  key={idx}
                  type="button"
                  aria-label={`自定义宫格 ${r}×${c}`}
                  onMouseEnter={() => setHoverGrid({ r, c })}
                  onClick={() => startGridCrop(r, c)}
                  className={`aspect-square rounded-[3px] border transition-colors ${
                    active ? 'border-[#00c1cd] bg-[#00c1cd]/40' : 'border-white/15 bg-white/[0.04]'
                  }`}
                />
              );
            })}
          </div>
        </div>
      ) : null}
    </div>

    {stageQuickIds.slice(4).map(jid => {
      const action = byId.get(jid);
      return action ? (
        <button
          key={jid}
          type="button"
          className="canvas-action"
          aria-label={action.label}
          title={action.label}
          onClick={event => onAction(action, event.currentTarget)}
        >
          {action.icon}
          {!compact && action.label}
        </button>
      ) : null;
    })}
    <NodeDockMenuButton {...control} menuId="adjust" label="画面调整" icon={<Palette />} tools={group('adjust')} iconOnly={compact} />
    <NodeDockMenuButton {...control} menuId="camera" label="镜头" icon={<Camera />} tools={group('camera')} iconOnly={compact} />
    <CanvasNineGridPicker toolbar iconOnly={compact} open={openMenuId === 'sheet'} onOpenChange={open => onOpenChange('sheet', open)}
      onSelect={id => { setOpenMenuId(null); run(() => applyToolbarPreset(anchorId, target, id)); }} />
    <NodeDockMenuButton {...control} menuId="process" label="图片工具" icon={<SlidersHorizontal />} tools={group('process')}
      iconOnly={compact} split={{ onSplit: ({rows, columns}) => run(() => runNodeMediaEdit(target.nodeId, {kind: 'image.grid', rows, columns},
        {verifySource: () => { requireImageTarget(anchorId, target); }})) }} />
    {['preview', 'download'].map(id => {
      const action = byId.get(id);
      return action && <button key={id} className="canvas-action canvas-action--icon" type="button" title={action.label} aria-label={action.label}
        onClick={event => onAction(action, event.currentTarget)}>{action.icon}</button>;
    })}
    {customActions?.filter(action => !consumed.has(action.id)).map(action => <button key={action.id} type="button"
      className="canvas-action canvas-action--icon" title={action.label} aria-label={action.label}
      onClick={event => onAction(action, event.currentTarget)}>{action.icon}</button>)}
    <NodeDockMenuButton {...control} menuId="more" label="更多操作" icon={<Ellipsis />} tools={[...group('more'), ...extras, preferences]} placement="topRight" iconOnly />
  </div>;
}
