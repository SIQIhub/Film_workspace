// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeOpenSkillCenterDialog } from '@/features/skills/skillEvents';
import * as studioNavigation from '@/features/studio/studioNavigation';
import { useWorkbenchStore } from '@/features/workbench/store/workbenchStore';
import { useProjectStore } from '@/stores/projectStore';
import { getProjectRecord, upsertProjectRecord } from '@/commands/projectState';
import { projectFromRecord } from '@/features/assets/application/assetCatalog';
import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import type { MaterialEntry } from '../materials/materials';
import { LibraryHubPage } from './LibraryHubPage';

let capturedOnUse: ((entry: MaterialEntry) => void | Promise<void>) | undefined;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./MaterialLibraryPage', () => ({
  MaterialLibraryPage: ({ onUse }: { onUse: (entry: MaterialEntry) => void | Promise<void> }) => {
    capturedOnUse = onUse;
    return <div data-testid="material-library-stub" />;
  },
}));

vi.mock('./ToolboxPage', () => ({
  ToolboxPage: () => <div data-testid="toolbox-stub" />,
}));

vi.mock('./GenerationHistoryPage', () => ({
  GenerationHistoryPage: () => <div data-testid="history-stub" />,
}));

const initialProjectState = useProjectStore.getState();
const initialWorkbenchState = useWorkbenchStore.getState();

function makeEntry(overrides: Partial<MaterialEntry>): MaterialEntry {
  return {
    id: 'builtin:style:period_idol',
    kind: 'style',
    name: '古装偶像',
    prompt: '古偶唯美柔光风格',
    scopes: ['image', 'storyboard'],
    legacyKey: 'period_idol',
    numericId: 1,
    tags: ['古装'],
    enabled: true,
    order: 0,
    builtIn: true,
    source: { type: 'builtIn' },
    ...overrides,
  };
}

describe('LibraryHubPage', () => {
  beforeEach(() => {
    capturedOnUse = undefined;
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  afterEach(() => {
    cleanup();
    useProjectStore.setState(initialProjectState);
    useWorkbenchStore.setState(initialWorkbenchState);
  });

  it('renders Skill Center card and opens Skill Center dialog on click', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOpenSkillCenterDialog(listener);

    render(<LibraryHubPage onWorkbench={vi.fn()} materialTarget={null} />);

    expect(screen.getByRole('heading', { name: '技能中心' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /打开技能中心/ }));

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('persists material on the original node and returns to it after leaving the canvas', async () => {
    const onWorkbench = vi.fn();
    const navSpy = vi.spyOn(studioNavigation, 'requestHistoryNavigation');
    const projectId = 'proj-1';
    const view = (nodeId: string | null) => <LibraryHubPage onWorkbench={onWorkbench} materialTarget={nodeId ? { projectId, nodeId } : null} />;
    const { rerender } = render(view(null));
    const write = (node: CanvasNode) => upsertProjectRecord({ id: projectId, name: 'Temporary project', createdAt: 1, updatedAt: 1, nodeCount: 1,
      nodesJson: JSON.stringify([node]), edgesJson: '[]', historyJson: '{"past":[],"future":[]}', viewportJson: '{"x":0,"y":0,"zoom":1}' });
    const read = async () => projectFromRecord((await getProjectRecord(projectId))!);
    const types = CANVAS_NODE_TYPES;
    const cases = [
      [types.imageEdit, { prompt: '少女回眸' }, {}, { imageStyleId: 'period_idol' }],
      [types.aiVideo, { videoMotionIds: [46] }, { kind: 'cameraMotion', numericId: 55, scopes: ['video'] }, { videoMotionIds: [46, 55] }],
      [types.aiVideo, {}, { id: 'material:fx-1', kind: 'effect', numericId: undefined, scopes: ['video'] }, { videoEffectId: 'material:fx-1' }],
      [types.textAnnotation, { content: '原始文案' }, { kind: 'preset', prompt: '请深度拆解核心主题', scopes: ['text'] }, { content: '原始文案\n\n请深度拆解核心主题' }],
      [types.aiText, { prompt: '原始指令' }, { kind: 'preset', prompt: '生成黄金前3秒钩子', scopes: ['text'] }, { prompt: '原始指令\n\n生成黄金前3秒钩子' }],
      [types.aiVideo, { motionGraphicMode: true }, { id: 'material:motion', kind: 'style', scopes: ['motion'] }, { motionStylePreset: 'material:motion' }],
    ] as const;
    for (const [type, data, material, patch] of cases) {
      await write({ id: type, type, position: { x: 0, y: 0 }, data } as CanvasNode);
      rerender(view(type));
      await capturedOnUse!(makeEntry(material as Partial<MaterialEntry>));
      expect((await read()).nodes).toMatchObject([{ id: type, data: patch }]);
      expect(navSpy).toHaveBeenLastCalledWith({ surface: 'canvas', projectId, nodeId: type });
    }

    const script = { id: 'script-1', type: types.batchTable, position: { x: 0, y: 0 }, data: { displayName: '分镜脚本', batchTable: { contentKind: 'storyboard' } } } as CanvasNode;
    await write(script);
    rerender(view(script.id));
    await capturedOnUse!(makeEntry({ name: '古代写实', scopes: ['storyboard', 'image'] }));
    const storyboard = await read();
    expect(storyboard.nodes.find(node => node.id === script.id)?.data.visualStyle).toBe('古代写实');
    expect(storyboard.edges.some(edge => edge.target === script.id && storyboard.nodes.some(node => node.id === edge.source && node.data.annotationKind === 'style'))).toBe(true);

    await expect(capturedOnUse!(makeEntry({ kind: 'effect', scopes: ['video'] }))).rejects.toThrow('请选择与资料匹配的节点');
    rerender(view(null));
    await expect(capturedOnUse!(makeEntry({ kind: 'cameraMotion', scopes: ['video'] }))).rejects.toThrow('请先在画布选择');
    expect(onWorkbench).not.toHaveBeenCalled();
    expect((await read()).nodes).toEqual(storyboard.nodes);

    navSpy.mockRestore();
  });
});
