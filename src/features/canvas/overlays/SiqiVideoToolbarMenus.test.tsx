// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NodeToolbar } from './NodeToolbar';
import { SiqiVideoToolbarMenus } from './SiqiVideoToolbarMenus';
import { siqiVideoActions } from './VideoTools';
import { buildVideoToolbarTools } from '../siqi/video/canvas-video-toolbar-tools';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { normalizeWorkspacePreferences } from '@/features/settings/workspacePreferences';
import type { CanvasNode } from '../domain/canvasNodes';

vi.mock('@xyflow/react', async original => ({ ...await original<typeof import('@xyflow/react')>(), useStore: (pick: (s: { width: number }) => unknown) => pick({width: 1280}) }));
vi.mock('../ui/SafeNodeToolbar', () => ({ SafeNodeToolbar: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh' } }) }));

const upload: CanvasNode = { id: 'clip', type: 'videoNode', position: {x: 0,y: 0}, data: {
  videoUrl: '/22.mp4', aspectRatio: '16:9', sourceType: 'upload', displayName: '22.mp4',
} };
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  useCanvasStore.getState().setCanvasData([upload], []);
  useSettingsStore.setState({ workspacePreferences: normalizeWorkspacePreferences(undefined) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('migrated video toolbar reachability', () => {
  it('opens a plain video generation draft from the source generation-settings menu', async () => {
    vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
    render(<NodeToolbar node={upload} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const menu = await screen.findByRole('menu', { name: '更多操作' });
    fireEvent.click(within(menu).getByText('生成设置'));
    const state = useCanvasStore.getState();
    const draft = state.nodes.find(node => node.id === state.selectedNodeId);
    expect(draft?.type).toBe('aiVideoNode');
    expect(draft?.selected).toBe(true);
    expect(draft?.data.isGenerating).toBe(false);
    expect(state.nodes.find(node => node.id === upload.id)?.data.videoUrl).toBe('/22.mp4');
    expect(state.edges).toHaveLength(0);
  });

  it('shows source primary and video tools directly in the real host toolbar despite generic pinned defaults', async () => {
    render(<NodeToolbar node={upload} />);
    expect(screen.getByRole('button', { name: '参考片段' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '视频工具' }));
    const menu = await screen.findByRole('menu', { name: '视频工具' });
    for (const label of ['提取画面','提取音频','画质增强','相对深度','裁剪视频']) {
      expect(within(menu).getByText(label)).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: '视频复刻' })).toBeTruthy();
  });

  it('invokes the selected real video action from the migrated source menu', async () => {
    const actions = siqiVideoActions(upload.id);
    const invoke = vi.fn();
    render(<SiqiVideoToolbarMenus actions={actions} onAction={invoke} onCustomize={() => {}} compact />);
    fireEvent.click(screen.getByRole('button', { name: '视频工具' }));
    fireEvent.click(await screen.findByText('相对深度'));
    expect(invoke).toHaveBeenCalledWith(actions.find(action => action.id === 'siqi-video-depth'), expect.any(HTMLElement));
  });

  it('retains original applicability for upload, generated result, subtitles and version history', () => {
    expect(siqiVideoActions(upload.id).map(action => action.id)).toContain('siqi-video-remake');
    const first: CanvasNode = {...upload,id:'first',data:{...upload.data,sourceType:'generated',subtitleEntries:[{index:0,startMs:0,endMs:1000,text:'字幕'}]}};
    const second: CanvasNode = {...first,id:'second',data:{...first.data,videoUrl:'/second.mp4'}};
    const generator: CanvasNode = {id:'generator',type:'aiVideoNode',position:{x:0,y:0},data:{prompt:''}};
    useCanvasStore.getState().setCanvasData([generator,first,second], [first,second].map(node => ({ id:node.id,source:'generator',target:node.id,data:{provenance:'generationResult'} })));
    const grouped = buildVideoToolbarTools(siqiVideoActions('generator'), () => {});
    expect(grouped.find(tool => tool.id === 'siqi-video-remake')?.group).toBe('primary');
    expect(grouped.find(tool => tool.id === 'siqi-video-versions')?.group).toBe('workspace');
    expect(grouped.find(tool => tool.id === 'siqi-video-subtitles')?.group).toBe('more');
  });
});
