import { useRef, useState } from 'react';
import { ChevronDown, Ellipsis, SlidersHorizontal, Wand2, Wrench } from 'lucide-react';
import { NodeDockMenuButton, type ToolbarTool } from '../siqi/canvas-node-tool-menu';
import { buildVideoToolbarTools } from '../siqi/video/canvas-video-toolbar-tools';
import type { NodeAction } from './nodeActions';
import { runNodeMediaEdit } from '../application/media';
import { useCanvasStore } from '@/stores/canvasStore';

/** Source video primary/process/workspace/utility/more groups inside the existing toolbar shell. */
export function SiqiVideoToolbarMenus({ nodeId, actions, customActions, onAction, onCustomize, compact }: {
  nodeId?: string;
  actions: NodeAction[]; customActions?: NodeAction[];
  onAction(action: NodeAction, anchor: HTMLElement): void; onCustomize(): void; compact: boolean;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const invoke = (action: NodeAction) => {
    const host = controls.current;
    if (host) onAction(action, host.querySelector<HTMLElement>('[aria-expanded="true"]') ?? host);
  };
  const tools = buildVideoToolbarTools(actions, invoke);
  const group = (name: ToolbarTool['group']) => tools.filter(tool => tool.group === name);
  const custom = customActions?.filter(action => tools.find(tool => tool.id === action.id)?.group === 'more') ?? [];
  const customIds = new Set(custom.map(action => action.id));
  const preferences: ToolbarTool = { id: 'toolbarPreferences', label: '自定义工具栏', group: 'more', order: 1000,
    section: '节点操作', icon: <SlidersHorizontal />, onClick: onCustomize };
  const menuControl = { mediaMenu: true, openMenuId, onOpenChange: (id: string, open: boolean) =>
    setOpenMenuId(current => open ? id : current === id ? null : current) };
  const button = (tool: ToolbarTool, iconOnly = false) => <button key={tool.id} type="button"
    className={`canvas-action${iconOnly ? ' canvas-action--icon' : ''}`} aria-label={tool.label} title={tool.label}
    onClick={event => {
      const action = actions.find(item => item.id === tool.id);
      if (action) onAction(action, event.currentTarget);
    }}>{tool.icon}{!iconOnly && tool.label}</button>;

  return <div className="siqi-components relative flex min-w-0 items-center" ref={controls}>
    {group('primary').map(tool => button(tool, compact))}
    {group('process').length > 0 && <NodeDockMenuButton {...menuControl} menuId="video-process" label="视频工具"
      icon={<Wrench />} tools={group('process')} />}
    {nodeId ? (
      <div className="relative">
        <button
          type="button"
          className="canvas-action"
          aria-label="截取视频帧"
          aria-expanded={openMenuId === 'jy-capture-frame'}
          onClick={() => setOpenMenuId(cur => (cur === 'jy-capture-frame' ? null : 'jy-capture-frame'))}
        >
          <Wand2 className="size-4" />
          {!compact && '截取视频帧'}
          <ChevronDown className="canvas-action__chevron" />
        </button>
        {openMenuId === 'jy-capture-frame' ? (
          <div role="menu" aria-label="截取视频帧菜单" className="absolute left-0 top-10 z-50 w-[166px] rounded-xl border border-white/15 bg-[#202126] p-1.5 text-xs text-white shadow-2xl">
            {([
              { id: 'current', label: '截取当前帧' },
              { id: 'first', label: '截取首帧' },
              { id: 'last', label: '截取尾帧' },
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10"
                onClick={() => {
                  setOpenMenuId(null);
                  const node = useCanvasStore.getState().nodes.find((n) => n.id === nodeId);
                  const dur = typeof node?.data.durationSeconds === 'number' && node.data.durationSeconds > 0 ? node.data.durationSeconds : 4;
                  const timeSeconds = item.id === 'first' ? 0 : item.id === 'last' ? Math.max(0, dur - 0.1) : Math.max(0, dur * 0.5);
                  void runNodeMediaEdit(nodeId, { kind: 'video.captureFrame', timeSeconds });
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    ) : null}
    {group('workspace').map(tool => button(tool, compact))}
    {group('utility').map(tool => button(tool, true))}
    {custom.map(action => button(tools.find(tool => tool.id === action.id)!, true))}
    <NodeDockMenuButton {...menuControl} menuId="video-more" label="更多操作" icon={<Ellipsis />}
      tools={[...group('more').filter(tool => !customIds.has(tool.id)), preferences]} placement="topRight" iconOnly />
  </div>;
}
