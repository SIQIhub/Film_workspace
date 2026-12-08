// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { BatchGenerationSettingsDialog, applyBatchGenerationSettings, type BatchGenerationSettings } from './BatchGenerationSettingsDialog';
import { ImageModelControls } from '../../composer/ImageParams';
import type { BatchTableNodeData } from './types';

const fixture = vi.hoisted(() => ({
  catalog: ['a', 'b'].map(id => ({ id, kind: 'custom' as const, providerId: 'provider', providerLabel: 'Provider', modelId: id, modelLabel: `Model ${id}`, supportedRatios: ['auto', '1:1'], usable: true })),
  model: { id: 'model', label: 'Model', operations: ['image.generate', 'image.edit'], params: [{ key: 'quality', label: '画质', type: 'enum', default: 'draft', options: [{ label: '标准', value: 'draft' }, { label: '精细', value: 'high' }] }],
    modes: [{ id: 'generate', label: '文生图', operation: 'image.generate', slots: [] }, { id: 'edit', label: '图片编辑', operation: 'image.edit', slots: [{ key: 'image', label: '参考图', kind: 'image', max: 2 }] }] },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../application/modelCatalog', async original => ({ ...await original<typeof import('../../application/modelCatalog')>(), useImageModelCatalog: () => fixture.catalog }));
vi.mock('@/features/channels/application/channelService', async original => ({ ...await original<typeof import('@/features/channels/application/channelService')>(), resolveNativeChannelModel: () => ({ model: fixture.model }) }));
vi.mock('../canvas-camera-control-popover', () => ({ CanvasCameraControlPopover: ({ cameraControl, onCameraControlChange }: { cameraControl?: { enabled: boolean }; onCameraControlChange(value: unknown): void }) =>
  <button aria-label="修改相机" aria-pressed={Boolean(cameraControl?.enabled)} onClick={() => onCameraControlChange({ enabled: true, camera: 'arri', lens: 'prime', focalLength: 50, aperture: 2.8 })}>相机</button> }));

const getData = () => useCanvasStore.getState().nodes.find(node => node.id === 'table')!.data as BatchTableNodeData;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  Element.prototype.scrollIntoView = vi.fn();
  useProjectStore.setState({ currentProjectId: 'settings-project', currentProject: null });
  useCanvasStore.getState().setCanvasData([{ id: 'table', type: 'batch-table', position: { x: 0, y: 0 }, data: {
    displayName: '原表', modelConfig: { entryId: 'a', ratio: '1:1', extraParams: { quality: 'draft' } }, channelModeId: 'edit', referenceSlots: { image: ['/one.png'] },
    batchTable: { operation: 'creative', concurrency: 1, rows: [{ id: 'row', enabled: true, inputNodeIds: [], prompt: '原提示词' }] },
  } }], []);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Surface({ onConfirm }: { onConfirm(settings: BatchGenerationSettings): void }) {
  const [open, setOpen] = useState(true);
  return <><button onClick={() => setOpen(true)}>重新打开</button>{open && <BatchGenerationSettingsDialog nodeId="table" data={getData()} busy={false} error="" onClose={() => setOpen(false)}
    onConfirm={settings => { onConfirm(settings); setOpen(false); }} />}</>;
}
async function editDraft() {
  fireEvent.click(screen.getByRole('button', { name: 'Model a' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Model b' }));
  fireEvent.click(screen.getByRole('button', { name: '图片编辑' }));
  fireEvent.click(screen.getByRole('button', { name: '文生图' }));
  fireEvent.click(screen.getByRole('button', { name: /^图像设置：/ }));
  fireEvent.click(await screen.findByRole('button', { name: '精细' }));
  fireEvent.keyDown(screen.getByRole('region', { name: '图像设置' }), { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: '修改相机' }));
}

describe('batch generation settings draft', () => {
  it('cancels all model, native mode, parameter and camera edits without touching graph history', async () => {
    const before = structuredClone(getData()), history = useCanvasStore.getState().history.past.length;
    const confirm = vi.fn(); render(<Surface onConfirm={confirm} />);
    await editDraft();
    expect(getData()).toEqual(before);
    expect(useCanvasStore.getState().history.past).toHaveLength(history);
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '重新打开' }));
    expect(screen.getByRole('button', { name: 'Model a' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图片编辑' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '修改相机' }).getAttribute('aria-pressed')).toBe('false');
    expect(getData()).toEqual(before);
  });
  it('confirms all settings as one graph transaction, preserves other changes and supports undo', async () => {
    render(<Surface onConfirm={settings => applyBatchGenerationSettings('table', settings, 'settings-project')} />);
    await editDraft();
    act(() => useCanvasStore.getState().updateNodeData('table', { displayName: '保留此改名' }));
    const history = useCanvasStore.getState().history.past.length;
    fireEvent.click(screen.getByRole('button', { name: '开始生成' }));
    expect(getData()).toMatchObject({ displayName: '保留此改名', modelConfig: { entryId: 'b', extraParams: { quality: 'high' } }, channelModeId: 'generate', referenceSlots: {}, cameraControl: { enabled: true, camera: 'arri', focalLength: 50 } });
    expect(getData().batchTable.rows[0].prompt).toBe('原提示词');
    expect(useCanvasStore.getState().history.past).toHaveLength(history + 1);
    act(() => useCanvasStore.getState().undo());
    expect(getData()).toMatchObject({ displayName: '保留此改名', modelConfig: { entryId: 'a' }, channelModeId: 'edit', referenceSlots: { image: ['/one.png'] } });
    expect(getData().cameraControl).toBeUndefined();
  });
  it('rejects confirmation after the project changes without writing anything', () => {
    const before = structuredClone(getData());
    useProjectStore.setState({ currentProjectId: 'another-project' });
    expect(() => applyBatchGenerationSettings('table', { modelConfig: { entryId: 'b', ratio: 'auto' } }, 'settings-project')).toThrow('画布已切换');
    expect(getData()).toEqual(before);
  });
  it('retains immediate native mode edits for existing non-dialog controls', () => {
    render(<ImageModelControls nodeId="table" catalog={fixture.catalog} value={getData().modelConfig!} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '图片编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '文生图' }));
    expect(getData().channelModeId).toBe('generate');
  });
});
