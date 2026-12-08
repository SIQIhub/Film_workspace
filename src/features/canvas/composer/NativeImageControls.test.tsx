// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJSONStorage } from 'zustand/middleware';
import type { ChannelProfileV2 } from '@/features/channels/domain/profile';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { CANVAS_NODE_TYPES, isImageEditNode } from '@/features/canvas/domain/canvasNodes';
import type { NodeReferences } from './useNodeReferences';
import type { ModelConfigValue } from '@/features/canvas/ui/ModelConfigPicker';
const references = vi.hoisted(() => ({ current: { all: [], pickable: [] } as NodeReferences }));
vi.mock('./useNodeReferences', () => ({ useNodeReferences: () => references.current }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
import { NativeImageControls } from './NativeImageControls';
import { useState } from 'react';
import { useImageGenerationCount } from './useImageGenerationCount';
import { CountChip, ImageModelControls } from './ImageParams';
import { seedreamImageSize } from '@/features/channels/presets/seedreamImageSize';
import { openAIStandardProfile } from '@/features/channels/presets/openai';
import { miniMaxMPlanProfile } from '@/features/channels/presets/miniMaxMPlan';
import { channelJobFromRequest } from '@/features/channels/runtime/channelExecution';
import { renderRequest } from '@/features/channels/domain/template';

const profile: ChannelProfileV2 = { version: 2, id: 'native-image-controls-fixture', name: 'Native image controls fixture', baseUrl: 'https://fixture.invalid', auth: { type: 'none' },
  operations: {
    'image.generate': { method: 'POST', path: '/images', body: 'json', template: { prompt: '{{prompt}}' }, response: { mode: 'sync', outputs: [] } },
    'image.edit': { method: 'POST', path: '/edits', body: 'json', template: { prompt: '{{prompt}}', images: '{{slot.images}}' }, response: { mode: 'sync', outputs: [] } },
  }, models: [{ id: 'image', operations: ['image.generate', 'image.edit'], params: [], modes: [
    { id: 'text', label: 'Text mode', operation: 'image.generate', params: [{ key: 'size', label: '尺寸', type: 'enum', default: '1024x1024', options: [{ label: 'Text size', value: '1024x1024' }] }] },
    { id: 'edit', label: 'Edit mode', operation: 'image.edit', slots: [{ key: 'images', label: 'Images', kind: 'image', min: 1, max: 2 }],
      params: [{ key: 'size', label: '尺寸', type: 'enum', default: '1536x1024', options: [{ label: 'Edit size', value: '1536x1024' }] }] },
  ] }] };
const modelValue: ModelConfigValue = { entryId: 'custom:native-image-controls-fixture:image', ratio: 'auto', extraParams: {} };
let nodeId: string;
function Surface() {
  const value = useCanvasStore(state => { const node = state.nodes.find(node => node.id === nodeId); return node && isImageEditNode(node) ? node.data.modelConfig : undefined; });
  return <NativeImageControls nodeId={nodeId} value={value ?? modelValue} onChange={modelConfig => useCanvasStore.getState().updateNodeData(nodeId, { modelConfig })} />;
}
function openPreset(profile: ChannelProfileV2, model: string, extraParams: Record<string, unknown> = {}) {
  useChannelStore.setState({ channels: [{ profile, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
  useCanvasStore.getState().updateNodeData(nodeId, { modelConfig: { entryId: `custom:${profile.id}:${model}`, ratio: 'auto', extraParams } });
  render(<Surface />);
  fireEvent.click(screen.getByRole('button', { name: /^图像设置/ }));
  return async () => {
    const node = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
    if (!node || !isImageEditNode(node)) throw new Error('Image node is missing');
    const job = channelJobFromRequest(profile, model, { model, prompt: node.data.prompt, size: '', aspect_ratio: '', extra_params: node.data.modelConfig?.extraParams }, 'image');
    return (await renderRequest(profile, job, 'fixture', async () => '')).request.body;
  };
}
function BatchSurface({ onSubmit }: { onSubmit(count: number | undefined): void }) {
  const value = useCanvasStore(state => { const node = state.nodes.find(node => node.id === nodeId); return node && isImageEditNode(node) ? node.data.modelConfig : undefined; });
  const [fallback, setFallback] = useState(1);
  const change = (modelConfig: ModelConfigValue) => useCanvasStore.getState().updateNodeData(nodeId, { modelConfig });
  const batch = useImageGenerationCount(nodeId, value ?? modelValue, fallback, change, setFallback);
  return <><NativeImageControls nodeId={nodeId} value={value ?? modelValue} onChange={change} />
    <CountChip value={batch.count} choices={batch.choices} onChange={batch.setCount} />
    <button onClick={() => onSubmit(batch.requestCount)}>Submit fixture</button></>;
}
function graphImages(count: number): NodeReferences {
  const all: NodeReferences['all'] = Array.from({ length: count }, (_, index) => ({ kind: 'image', sourceNodeId: `image-${index}`, label: `图${index + 1}`, token: `@图${index + 1}`,
    title: `Image ${index + 1}`, imageUrl: `/image-${index}.png`, displayUrl: null }));
  return { all, pickable: all };
}
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  useChannelStore.persist.setOptions({ storage: createJSONStorage(() => storage) });
  useChannelStore.setState({ channels: [{ profile: structuredClone(profile), origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
  useCanvasStore.getState().setCanvasData([], []);
  nodeId = useCanvasStore.getState().addNode(CANVAS_NODE_TYPES.imageEdit, { x: 0, y: 0 }, { prompt: 'Fixture', modelConfig: structuredClone(modelValue) });
  references.current = graphImages(0);
});
afterEach(() => { cleanup(); useCanvasStore.getState().setCanvasData([], []); useChannelStore.setState({ channels: [] }); vi.unstubAllGlobals(); });

describe('native image controls', () => {
  it('keeps declared resolution and aspect controls in both text and reference image modes', () => {
    const configured = structuredClone(profile);
    configured.models[0].params = [structuredClone(seedreamImageSize)];
    configured.models[0].modes!.forEach(mode => { mode.params = []; });
    useChannelStore.setState({ channels: [{ profile: configured, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
    const view = render(<Surface />);
    fireEvent.click(screen.getByRole('button', { name: '图像设置：auto · 2K' }));
    expect(screen.getByRole('combobox', { name: '指定尺寸' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: '宽高比' })).getByRole('button', { name: '16:9' }));
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.modelConfig).toMatchObject({ extraParams: { size: '2816x1584' } });
    fireEvent.click(within(screen.getByRole('group', { name: '分辨率' })).getByRole('button', { name: '1K' }));
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.modelConfig).toMatchObject({ extraParams: { size: '1424x800' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    references.current = graphImages(1); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Edit mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：16:9 · 1K' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '图像设置：16:9 · 1K' }));
    expect(within(screen.getByRole('group', { name: '宽高比' })).getByRole('button', { name: '16:9', pressed: true })).toBeTruthy();
    expect(within(screen.getByRole('group', { name: '分辨率' })).getByRole('button', { name: '1K', pressed: true })).toBeTruthy();
  });
  it('clears the MiniMax pixel override before submitting the selected resolution and ratio', async () => {
    const requestBody = openPreset(miniMaxMPlanProfile, 'MiniMax-H3-Image', { size: '3104x2048' });
    expect(await requestBody()).toEqual({ mode: 'json', json: { model: 'MiniMax-H3-Image', prompt: 'Fixture', n: 1, response_format: 'url', size: '3104x2048' } });
    expect(screen.getByRole('combobox', { name: '指定尺寸' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: '分辨率' })).getByRole('button', { name: '2K' }));
    fireEvent.click(within(screen.getByRole('group', { name: '宽高比' })).getByRole('button', { name: '16:9' }));
    expect(await requestBody()).toMatchObject({ mode: 'json', json: { size: 'auto', area: '2K', aspect_ratio: '16:9' } });
  });
  it('preserves both automatic and exact OpenAI pixel sizes on the wire', async () => {
    const requestBody = openPreset(openAIStandardProfile, 'gpt-image-2', { size: 'auto' });
    expect(await requestBody()).toMatchObject({ json: { size: 'auto' } });
    expect(screen.getByRole('combobox', { name: '指定尺寸' })).toBeTruthy();
    const ratio = within(screen.getByRole('group', { name: '宽高比' }));
    fireEvent.click(ratio.getByRole('button', { name: '2:3' }));
    expect(await requestBody()).toMatchObject({ json: { size: '1024x1536' } });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '指定尺寸' }));
    fireEvent.click(await screen.findByTitle('1536x1024'));
    expect(await requestBody()).toMatchObject({ json: { size: '1536x1024' } });
    fireEvent.click(ratio.getByRole('button', { name: '自动' }));
    expect(await requestBody()).toMatchObject({ json: { size: 'auto' } });
  });
  it('uses copied controls for local catalog parameters while preserving unrelated model settings', () => {
    const onChange = vi.fn();
    const setCount = vi.fn();
    render(<ImageModelControls iconOnly batch={{ count: 1, choices: [1, 2, 3, 4], setCount }} catalog={[{ id: 'dreamina:test', kind: 'dreamina', providerId: 'dreamina', providerLabel: 'Dreamina', modelId: 'test', modelLabel: 'Test', usable: true,
      supportedRatios: ['auto', '16:9'], supportedResolutions: ['2K', '4K'], supportsWebSearch: true }]}
      value={{ entryId: 'dreamina:test', ratio: 'auto', extraParams: { seed: 42, preserve: 'untouched' } }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'Test' }).textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '图像设置：modelParams.autoAspectRatio · 1' }));
    const panel = screen.getByRole('region', { name: '图像设置' });
    fireEvent.click(within(panel).getByRole('button', { name: '3' }));
    expect(setCount).toHaveBeenCalledWith(3);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole('button', { name: '4K' }));
    expect(onChange).toHaveBeenLastCalledWith({ entryId: 'dreamina:test', ratio: 'auto', extraParams: { seed: 42, preserve: 'untouched', resolutionType: '4K' } });
    fireEvent.click(within(panel).getByRole('button', { name: '16:9' }));
    expect(onChange).toHaveBeenLastCalledWith({ entryId: 'dreamina:test', ratio: '16:9', extraParams: { seed: 42, preserve: 'untouched' } });
    fireEvent.click(within(panel).getByRole('switch', { name: 'rework.canvas.composer.webSearch' }));
    expect(onChange).toHaveBeenLastCalledWith({ entryId: 'dreamina:test', ratio: 'auto', extraParams: { seed: 42, preserve: 'untouched', webSearch: true } });
    fireEvent.click(within(panel).getByRole('button', { name: '恢复rework.canvas.composer.seed默认' }));
    expect(onChange).toHaveBeenLastCalledWith({ entryId: 'dreamina:test', ratio: 'auto', extraParams: { preserve: 'untouched' } });
  });
  it('keeps mode selection accessible when only its icon is displayed', () => {
    render(<NativeImageControls iconOnly nodeId={nodeId} value={modelValue} onChange={() => {}} />);
    const mode = screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' });
    expect(mode.textContent).toBe('');
    expect(mode.getAttribute('title')).toBe('ui.channels.autoImage.auto · Text mode');
    fireEvent.click(mode);
    expect(screen.getByRole('dialog', { name: 'channelModes.mode' }).style.width).toBe('96px');
    expect(screen.queryByText('ui.channels.autoImage.hint')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit mode' })).toBeTruthy();
  });
  it('shares native quantity between the full parameter panel, count shortcut and submit options', () => {
    const configured = structuredClone(profile);
    configured.operations['image.generate']!.template = { prompt: '{{prompt}}', n: '{{param.n}}' };
    configured.models[0].params = [{ key: 'n', label: '数量', type: 'number', default: 2, min: 1, max: 4, step: 1 }];
    useChannelStore.setState({ channels: [{ profile: configured, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
    const submit = vi.fn();
    const view = render(<BatchSurface onSubmit={submit} />);
    expect(screen.getByRole('button', { name: '×2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '图像设置：2 · Text size' }));
    const panel = screen.getByRole('region', { name: '图像设置' });
    fireEvent.click(within(panel).getByRole('button', { name: '3' }));
    expect(screen.getByRole('button', { name: '×3' })).toBeTruthy();
    fireEvent.keyDown(screen.queryByRole('region', { name: '图像设置' }) ?? document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Submit fixture' }));
    // A panel choice reaches generation as native n=3, with no stale outer ×1 override.
    expect(submit).toHaveBeenLastCalledWith(undefined);
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.modelConfig).toMatchObject({ extraParams: { n: 3 } });
    fireEvent.click(screen.getByRole('button', { name: '×3' }));
    const counts = screen.getByRole('dialog', { name: 'rework.canvas.composer.count' });
    expect(within(counts).queryByRole('button', { name: '5' })).toBeNull();
    fireEvent.click(within(counts).getByRole('button', { name: '4' }));
    fireEvent.click(screen.getByRole('button', { name: '图像设置：4 · Text size' }));
    expect((within(screen.getByRole('region', { name: '图像设置' })).getByRole('textbox', { name: '自定义生成张数' }) as HTMLInputElement).value).toBe('4');
    fireEvent.keyDown(screen.queryByRole('region', { name: '图像设置' }) ?? document, { key: 'Escape' });
    // The edit route has no count mapping: it uses independent batching, not an ignored n.
    references.current = graphImages(1); view.rerender(<BatchSurface onSubmit={submit} />);
    fireEvent.click(screen.getByRole('button', { name: '×1' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit fixture' }));
    expect(submit).toHaveBeenLastCalledWith(3);
    references.current = graphImages(0); view.rerender(<BatchSurface onSubmit={submit} />);
    expect(screen.getByRole('button', { name: '×4' })).toBeTruthy();
  });
  it('reacts to graph image references with automatic text/edit mode and the matching parameter default summary', () => {
    const view = render(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：Text size' })).toBeTruthy();
    references.current = graphImages(1); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Edit mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：Edit size' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '图像设置：Text size' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '图像设置：Edit size' }));
    expect(within(screen.getByRole('group', { name: '分辨率' })).getByRole('button', { name: '1536px', pressed: true })).toBeTruthy();
    expect(within(screen.getByRole('group', { name: '宽高比' })).getByRole('button', { name: '3:2', pressed: true })).toBeTruthy();
    fireEvent.keyDown(screen.queryByRole('region', { name: '图像设置' }) ?? document, { key: 'Escape' });
    references.current = graphImages(0); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：Text size' })).toBeTruthy();
    const node = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
    expect(node?.data.channelModeId).toBeUndefined();
  });

  it('shows the new automatic mode default when a previous-mode parameter value is no longer supported', () => {
    act(() => useCanvasStore.getState().updateNodeData(nodeId, { modelConfig: { ...modelValue, extraParams: { size: '1024x1024' } } }));
    const view = render(<Surface />);
    expect(screen.getByRole('button', { name: '图像设置：Text size' })).toBeTruthy();
    references.current = graphImages(1); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Edit mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：Edit size' })).toBeTruthy();
  });

  it('keeps manual mode selection locked across graph reference changes and returns to automatic on request', () => {
    const view = render(<Surface />);
    fireEvent.click(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit mode' }));
    expect(screen.getByRole('button', { name: 'Edit mode' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '图像设置：Edit size' })).toBeTruthy();
    references.current = graphImages(1); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'Edit mode' })).toBeTruthy();
    references.current = graphImages(0); view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'Edit mode' })).toBeTruthy();
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.channelModeId).toBe('edit');
    fireEvent.click(screen.getByRole('button', { name: 'Edit mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'ui.channels.autoImage.auto' }));
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' })).toBeTruthy();
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data.channelModeId).toBeUndefined();
  });

  it('does not reset a manually selected reference subset when choosing the current mode again', () => {
    references.current = graphImages(2);
    act(() => useCanvasStore.getState().updateNodeData(nodeId, { channelModeId: 'edit', referenceSlots: { images: ['/image-1.png'] },
      modelConfig: { ...modelValue, extraParams: { size: '1536x1024' } } }));
    const before = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
    render(<Surface />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit mode' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'channelModes.mode' })).getByRole('button', { name: 'Edit mode' }));
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)).toBe(before);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('preserves compatible selected slots when switching between manual modes instead of restoring all graph images', () => {
    const configured = structuredClone(profile);
    configured.models[0].modes!.push({ ...configured.models[0].modes![1], id: 'edit-alternate', label: 'Alternate edit' });
    useChannelStore.setState({ channels: [{ profile: configured, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
    references.current = graphImages(2);
    act(() => useCanvasStore.getState().updateNodeData(nodeId, { channelModeId: 'edit', referenceSlots: { images: ['/image-1.png'] },
      modelConfig: { ...modelValue, extraParams: { size: '1536x1024' } } }));
    render(<Surface />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alternate edit' }));
    expect(useCanvasStore.getState().nodes.find(node => node.id === nodeId)?.data).toMatchObject({
      channelModeId: 'edit-alternate', referenceSlots: { images: ['/image-1.png'] }, modelConfig: { extraParams: { size: '1536x1024' } },
    });
    expect(screen.getByRole('button', { name: 'Alternate edit' })).toBeTruthy();
  });

  it('shows a mode-selection error for ambiguous automatic references without rewriting the graph or model config', () => {
    const ambiguous = structuredClone(profile);
    ambiguous.models[0].modes!.push({ ...ambiguous.models[0].modes![1], id: 'edit-copy', label: 'Other edit' });
    useChannelStore.setState({ channels: [{ profile: ambiguous, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
    references.current = graphImages(1);
    const before = structuredClone(useCanvasStore.getState().nodes);
    render(<Surface />);
    fireEvent.click(screen.getByRole('button', { name: 'ui.channels.autoImage.choose' }));
    expect(screen.getByRole('alert').textContent).toContain('多个模式');
    expect(useCanvasStore.getState().nodes).toEqual(before);
  });

  it('uses explicit slots instead of graph fallback while computing the displayed automatic mode', () => {
    act(() => useCanvasStore.getState().updateNodeData(nodeId, { referenceSlots: {} }));
    references.current = graphImages(1);
    const view = render(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Text mode' })).toBeTruthy();
    act(() => useCanvasStore.getState().updateNodeData(nodeId, { referenceSlots: { images: ['/assigned.png'] } }));
    view.rerender(<Surface />);
    expect(screen.getByRole('button', { name: 'ui.channels.autoImage.auto · Edit mode' })).toBeTruthy();
  });
});
