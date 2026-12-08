// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { MINIMAX_H3_PRESET } from '../application/minimaxH3';
import { buildVideoModelCatalog, resolveVideoModelConfig } from '../application/videoModelCatalog';
import { CANVAS_NODE_TYPES, isStoryboardGenNode, type CanvasEdge, type CanvasNode } from '../domain/canvasNodes';
import { usePromptDraft, useTextDraft } from './usePromptDraft';
import { NodeComposer } from './NodeComposer';
// Resolve the real lazy editor during module collection, before interaction assertions start.
import './SiqiImageComposer';
import { VideoModelControls } from './VideoParams';
import * as imageData from '../application/imageData';

vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, options?: { label?: string; count?: number }) => `${key}${options?.label ? `:${options.label}` : ''}${options?.count !== undefined ? `:${options.count}` : ''}` }) }));
vi.mock('@/features/canvas/ui/SafeNodeToolbar', () => ({ SafeNodeToolbar: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/features/canvas/application/generation', () => ({ submitNodeGeneration: vi.fn() }));
vi.mock('@/features/library/application/projectLibraryActions', () => ({ getCanvasHistoryReuseOptions: () => null }));
vi.mock('@/features/canvas/ui/GenerationDraftOptionsDialog', () => ({ openGenerationDraftOptionsEditor: vi.fn() }));
vi.mock('@/features/assets/ui/CanvasAssetEditHost', () => ({ openCanvasAssetEditor: vi.fn() }));
vi.mock('@/features/assets/ui/AssetMedia', () => ({ AssetMedia: () => <span aria-hidden="true" /> }));
vi.mock('./useSourceCommands', () => ({ useSourceCommands: () => [], applyComposerPrompt: vi.fn() }));

function image(id: string): CanvasNode {
  return { id, type: CANVAS_NODE_TYPES.upload, position: { x: 0, y: 0 }, data: { imageUrl: `/${id}.png`, aspectRatio: '1:1', previewImageUrl: null } };
}
function consumer(): CanvasNode {
  return { id: 'target', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 600, y: 0 }, selected: true,
    data: { prompt: 'Stored text', model: 'gpt-image-2', size: '2K', imageUrl: null, aspectRatio: '1:1', previewImageUrl: null } };
}
function fixture(grouped = false, storyboard = false) {
  const consumerNode: CanvasNode = storyboard ? { id: 'target', type: CANVAS_NODE_TYPES.storyboardGen, position: { x: 600, y: 0 }, selected: true,
    data: { gridRows: 1, gridCols: 2, model: 'gpt-image-2', size: '2K', requestAspectRatio: '1:1', imageUrl: null, aspectRatio: '2:1',
      frames: [{ id: 'shot-a', description: 'Other shot @图2' }, { id: 'shot-b', description: 'Stored text' }] } } : consumer();
  const nodes = [image('one'), image('two'), consumerNode];
  const edges: CanvasEdge[] = [{ id: 'one-target', source: 'one', target: 'target' }, { id: 'two-target', source: 'two', target: 'target' }];
  if (grouped) {
    nodes.push({ id: 'group', type: CANVAS_NODE_TYPES.tagGroup, position: { x: 0, y: 300 }, data: { label: 'Group', displayName: 'Group', schemaVersion: 2, memberNodeIds: ['one', 'two'], enabled: true, color: 'neutral', shape: 'rounded' } });
    edges.splice(0, edges.length, { id: 'group-target', source: 'group', target: 'target' });
  }
  useCanvasStore.setState({ nodes, edges, revision: 0, selectedNodeId: 'target', history: { past: [], future: [] }, dragHistorySnapshot: null });
  function Surface() {
    const prompt = useCanvasStore(state => state.nodes.find(node => node.id === 'target')?.data.prompt);
    const draft = usePromptDraft('target', 'prompt', typeof prompt === 'string' ? prompt : '');
    return <NodeComposer nodeId="target" open draft={draft} placeholder="Write" params={<span>Parameters</span>} />;
  }
  function StoryboardSurface() {
    const target = useCanvasStore(state => state.nodes.find(node => node.id === 'target'));
    const frame = target && isStoryboardGenNode(target) ? target.data.frames.find(frame => frame.id === 'shot-b') : undefined;
    const draft = useTextDraft('target:shot-b', frame?.description ?? '', (description) => {
      const state = useCanvasStore.getState();
      const latest = state.nodes.find(node => node.id === 'target');
      if (latest && isStoryboardGenNode(latest)) state.updateNodeData('target', { frames: latest.data.frames.map(frame => frame.id === 'shot-b' ? { ...frame, description } : frame) });
    });
    return <NodeComposer nodeId="target" open draft={draft} referencePromptTarget={{ kind: 'storyboardFrame', frameId: 'shot-b' }} placeholder="Write" params={<span>Parameters</span>} />;
  }
  return render(<QueryClientProvider client={new QueryClient()}><ReactFlowProvider>{storyboard ? <StoryboardSurface /> : <Surface />}</ReactFlowProvider></QueryClientProvider>);
}
async function ready() {
  const first = await screen.findByRole('textbox', { name: /rework.prompt|图片提示词|视频提示词/ }, { timeout: 4000 });
  const tiptap = 'editor' in first && first.editor instanceof Editor ? first.editor : undefined;
  const dom = () => screen.getByRole('textbox', { name: /rework.prompt|图片提示词|视频提示词/ });
  const { serializeEditableValue } = await import('../siqi/canvas-mention-editable');
  const text = () => {
    const element = dom();
    if (tiptap) return tiptap.getText();
    return element instanceof HTMLTextAreaElement ? element.value : serializeEditableValue(element);
  };
  const append = (suffix: string) => {
    if (tiptap) { tiptap.commands.insertContentAt(tiptap.state.doc.content.size - 1, suffix); return; }
    const element = dom();
    if (element instanceof HTMLTextAreaElement) fireEvent.change(element, { target: { value: text() + suffix } });
    else { element.append(document.createTextNode(suffix)); fireEvent.input(element); }
  };
  return { text, append, dom };
}
function removeButton(label = '图1') {
  return screen.getByRole('button', { name: new RegExp('^(?:ui.canvas.removeReference:|移除参考 )' + label + '$') });
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(100, 300, 0, 20) });
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('composer reference removal controls', () => {
  it('opens the original searchable reference picker from the shelf plus, inserts a linked reference, and opens the local file selector', async () => {
    fixture();
    const prompt = await ready();
    expect(screen.queryByRole('button', { name: '提示词命令' })).toBeNull();
    const openPicker = () => fireEvent.click(screen.getByRole('button', { name: 'canvasB.mention.searchLabel' }));
    openPicker();
    const search = screen.getByRole('textbox', { name: 'canvasB.mention.searchLabel' });
    expect(search.closest('[data-canvas-resource-mention-menu]')).toBeTruthy();
    fireEvent.change(search, { target: { value: '图2' } });
    const results = search.closest<HTMLElement>('[data-canvas-resource-mention-menu]')!;
    const candidates = results.querySelectorAll<HTMLButtonElement>('button[aria-selected]');
    expect(candidates).toHaveLength(1);
    fireEvent.click(candidates[0]);
    await waitFor(() => expect(prompt.text()).toContain('@图2'));
    openPicker();
    const file = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const upload = vi.spyOn(file, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: '添加本地图片' }));
    expect(upload).toHaveBeenCalledOnce();
    expect(screen.queryByRole('textbox', { name: 'canvasB.mention.searchLabel' })).toBeNull();
  });

  it('resizes the expanded original editor with the keyboard and by dragging while keeping a single editor', async () => {
    fixture();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '放大编辑提示词' }));
    const dialog = await screen.findByRole('dialog', { name: '图片提示词' });
    const width = within(dialog).getByRole('separator', { name: 'canvasB.promptResize.widthLabel' });
    const height = within(dialog).getByRole('separator', { name: 'canvasB.promptResize.heightLabel' });
    const panel = width.parentElement!;
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 420));
    fireEvent.keyDown(width, { key: 'ArrowRight' });
    expect(dialog.style.width).toBe('724px');
    fireEvent.keyDown(height, { key: 'ArrowDown', shiftKey: true });
    expect(panel.style.height).toBe('500px');
    height.setPointerCapture = vi.fn();
    height.hasPointerCapture = vi.fn(() => true);
    height.releasePointerCapture = vi.fn();
    fireEvent.pointerDown(height, { pointerId: 7, isPrimary: true, button: 0, buttons: 1, clientY: 200 });
    fireEvent.pointerMove(height, { pointerId: 7, isPrimary: true, buttons: 1, clientY: 220 });
    fireEvent.pointerUp(height, { pointerId: 7, isPrimary: true, button: 0, buttons: 0, clientY: 220 });
    expect(panel.style.height).toBe('540px');
    expect(screen.getAllByRole('textbox', { name: '图片提示词' })).toHaveLength(1);
  });

  it('restores copied SIQI tools by catalog ID and leaves unknown tokens as ordinary text', async () => {
    fixture();
    const prompt = await ready();
    const editor = prompt.dom();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    const unknown = '@[tool:style:1000008:unknown:Palette]';
    const copied = '@[tool:style:1:clipboard-label:Palette]@[tool:nine_grid:1000090:old-label:Clapperboard]';
    fireEvent.paste(editor, { clipboardData: { files: [], getData: () => copied + ' ' + unknown } });
    fireEvent.blur(editor);
    const data = useCanvasStore.getState().nodes.find(node => node.id === 'target')!.data;
    expect(data).toMatchObject({ imageStyleId: 'period_idol', imageCreativePresetId: 'short_storyboard', prompt: 'Stored text ' + unknown });
    expect(prompt.dom().querySelectorAll('[data-mention-token]')).toHaveLength(2);
    expect(prompt.dom().textContent).toContain('古装偶像');
    expect(prompt.dom().textContent).not.toContain('clipboard-label');
  });

  it('preserves both selected tools through normal paste, blur, and opening the enlarged prompt', async () => {
    fixture();
    const toolSelection = { imageStyleId: 'period_idol', imageCreativePresetId: 'short_storyboard' };
    act(() => useCanvasStore.getState().updateNodeData('target', toolSelection));
    const prompt = await ready();
    const editor = prompt.dom();
    expect(editor.querySelectorAll('[data-mention-token]')).toHaveLength(2);
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.paste(editor, { clipboardData: { files: [], getData: () => ' pasted' } });
    fireEvent.blur(editor);
    const nodeData = () => useCanvasStore.getState().nodes.find(node => node.id === 'target')!.data;
    expect(nodeData()).toMatchObject({ ...toolSelection, prompt: 'Stored text pasted' });
    fireEvent.click(screen.getByRole('button', { name: '放大编辑提示词' }));
    const dialog = await screen.findByRole('dialog', { name: '图片提示词' });
    expect(within(dialog).getByRole('textbox').querySelectorAll('[data-mention-token]')).toHaveLength(2);
    expect(nodeData()).toMatchObject(toolSelection);
  });

  it('opens the SIQI style cards directly from an empty image composer, including the enlarged editor', async () => {
    fixture();
    act(() => useCanvasStore.setState({ nodes: [{ ...consumer(), data: { ...consumer().data, prompt: '' } }], edges: [] }));
    await ready();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'canvas.generate' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '放大编辑提示词' }));
    const modal = await screen.findByRole('dialog', { name: '图片提示词' });
    expect(within(modal).getByText('Parameters')).toBeTruthy();
    expect(within(modal).getByRole('button', { name: 'canvasB.nineGrid.presets' })).toBeTruthy();
    expect(screen.getAllByRole('textbox', { name: '图片提示词' })).toHaveLength(1);
    fireEvent.click(within(modal).getByTitle('canvasA.toolPicker.style.select'));
    const card = await screen.findByRole('option', { name: '古装偶像' });
    expect(card.querySelector('img')?.getAttribute('src')).toContain('period_idol');
    expect(screen.getAllByRole('option')).toHaveLength(40);
    fireEvent.click(screen.getByRole('button', { name: 'canvasA.toolPicker.loadMore' }));
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(55));
    fireEvent.click(card);
    await waitFor(() => expect(useCanvasStore.getState().nodes[0].data.imageStyleId).toBe('period_idol'));
    expect(within(modal).getByRole<HTMLButtonElement>('button', { name: 'canvas.generate' }).disabled).toBe(false);
    fireEvent.click(within(modal).getByRole('button', { name: 'canvasA.toolPicker.style.remove' }));
    expect(useCanvasStore.getState().nodes[0].data.imageStyleId).toBeUndefined();
    expect(within(modal).getByRole<HTMLButtonElement>('button', { name: 'canvas.generate' }).disabled).toBe(true);
  });

  it('lets video composers attach an image while keeping migrated presets, motion, effects and generation available', async () => {
    useCanvasStore.setState({ nodes: [{ ...consumer(), type: CANVAS_NODE_TYPES.aiVideo, data: { prompt: 'Video prompt' } }], edges: [] });
    const prepareImage = vi.spyOn(imageData, 'prepareNodeImageFromFile').mockResolvedValue({ imageUrl: '/reference.png', aspectRatio: '1:1', previewImageUrl: '/reference.png' });
    function VideoSurface() {
      const draft = usePromptDraft('target', 'prompt', 'Video prompt');
      return <NodeComposer nodeId="target" open draft={draft} placeholder="Write" params={<span>Model settings</span>} />;
    }
    const { container } = render(<QueryClientProvider client={new QueryClient()}><ReactFlowProvider><VideoSurface /></ReactFlowProvider></QueryClientProvider>);
    const prompt = await ready();
    expect(prompt.dom().closest('.canvas-node-composer-editor')?.parentElement).toBe(container.querySelector('.node-composer'));
    const toolbar = screen.getByText('Model settings').closest('.node-composer__bar');
    const header = container.querySelector('.canvas-node-composer-header');
    expect(header?.contains(screen.getByRole('button', { name: '提示词模板' }))).toBe(true);
    expect(header?.contains(screen.getByRole('button', { name: 'canvasA.toolPicker.effect.short' }))).toBe(true);
    expect(header?.contains(screen.getByRole('button', { name: 'canvasA.toolPicker.motion.short' }))).toBe(true);
    expect(toolbar?.contains(screen.getByRole('button', { name: 'canvas.generate' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '提示词模板' }));
    fireEvent.click(await screen.findByRole('button', { name: '多机位视角' }));
    await waitFor(() => expect(prompt.text()).toContain('围绕同一主体设计多机位画面'));
    fireEvent.click(screen.getByRole('button', { name: 'canvasB.mention.searchLabel' }));
    const input = container.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('Expected a local reference picker');
    const choose = vi.spyOn(input, 'click');
    fireEvent.click(screen.getByRole('button', { name: '添加本地图片' }));
    expect(choose).toHaveBeenCalledOnce();
    const file = new File(['image'], 'reference.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(prepareImage).toHaveBeenCalledWith(file));
    await waitFor(() => expect(useCanvasStore.getState().edges).toHaveLength(1));
    const graph = useCanvasStore.getState();
    expect(graph.edges[0].target).toBe('target');
    expect(graph.nodes.find(node => node.id === graph.edges[0].source)?.data.imageUrl).toBe('/reference.png');
    expect(prompt.text()).toContain('围绕同一主体设计多机位画面');
    expect(screen.queryByRole('toolbar', { name: 'rework.canvas.menu.node' })).toBeNull();
  });

  it('places the real reference mode before the video model and keeps output settings separate', async () => {
    const catalog = buildVideoModelCatalog([{ ...MINIMAX_H3_PRESET.template, id: 'minimax', apiKey: 'test' }]);
    const value = resolveVideoModelConfig(catalog);
    const onChange = vi.fn();
    render(<VideoModelControls catalog={catalog} value={value} imageCount={0} onChange={onChange} />);
    const [mode, model, settings] = screen.getAllByRole('button');
    expect(mode.getAttribute('aria-label')).toBe('videoInputModes.label · videoInputModes.reference');
    expect(model.textContent).toBe('');
    expect(model.getAttribute('aria-label')).toBe(catalog[0].modelLabel);
    expect(model.getAttribute('title')).toContain(catalog[0].modelLabel);
    expect(settings.textContent).toBe('16:9 · 768P · 5s');
    fireEvent.click(mode);
    const referencePanel = await screen.findByRole('dialog', { name: 'videoInputModes.label' });
    fireEvent.click(within(referencePanel).getByRole('button', { name: 'videoInputModes.lastFrame' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ extraParams: expect.objectContaining({ imageMode: 'lastFrame' }) }));
    fireEvent.click(settings);
    const settingsPanel = await screen.findByRole('dialog', { name: 'rework.canvas.composer.settings' });
    expect(within(settingsPanel).getByRole('button', { name: '16:9' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(settingsPanel).getByRole('button', { name: '9:16' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ aspectRatio: '9:16' }));
    fireEvent.click(within(settingsPanel).getByRole('button', { name: '2K' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ resolution: '2K' }));
    expect(within(settingsPanel).queryByText('videoInputModes.label')).toBeNull();
  });

  it('keeps insertion and removal as separate buttons, preserving the full uncommitted draft in one graph edit', async () => {
    fixture(); const prompt = await ready();
    expect(screen.queryByRole('toolbar', { name: 'rework.canvas.menu.node' })).toBeNull();
    const insert = screen.getByRole('button', { name: '插入 @图1' });
    expect(insert.contains(removeButton())).toBe(false);
    fireEvent.click(insert);
    await waitFor(() => expect(prompt.text()).toBe('Stored text @图1 '));
    const baseline = useCanvasStore.getState().history.past.length;
    act(() => prompt.append('unsaved @图2'));
    expect(useCanvasStore.getState().nodes.find(node => node.id === 'target')?.data.prompt).toBe('Stored text @图1 ');
    fireEvent.pointerDown(removeButton()); fireEvent.click(removeButton());
    await waitFor(() => expect(prompt.text()).toBe('Stored text  unsaved @图1'));
    expect(useCanvasStore.getState().edges.map(edge => edge.id)).toEqual(['two-target']);
    expect(useCanvasStore.getState().nodes).toHaveLength(3);
    expect(useCanvasStore.getState().history.past.length).toBe(baseline + 1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(prompt.dom().querySelectorAll('[data-mention-reference-id]')).toHaveLength(1);
    act(() => useCanvasStore.getState().undo());
    expect(useCanvasStore.getState().edges).toHaveLength(2);
  });

  it('cancels a multi-reference disconnection without losing uncommitted text', async () => {
    fixture(true); const prompt = await ready();
    act(() => prompt.append(' pending @图2'));
    fireEvent.click(removeButton());
    const dialog = screen.getByRole('dialog', { name: 'ui.canvas.removeSharedReferenceTitle' });
    expect(within(dialog).getByText('ui.canvas.removeSharedReferenceHint:2')).toBeTruthy();
    expect(useCanvasStore.getState().edges).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(prompt.text()).toBe('Stored text pending @图2');
    expect(useCanvasStore.getState().edges).toHaveLength(1);
  });

  it('confirms the shared edge using the latest draft, even if the typing timer committed while the modal was open', async () => {
    fixture(true); const prompt = await ready();
    act(() => prompt.append(' pending @图2'));
    fireEvent.click(removeButton());
    act(() => useCanvasStore.getState().updateNodeData('target', { prompt: 'Stored text pending @图2' }));
    const baseline = useCanvasStore.getState().history.past.length;
    fireEvent.click(screen.getByRole('button', { name: 'ui.canvas.disconnectReferences' }));
    await waitFor(() => expect(prompt.text()).toBe('Stored text pending '));
    expect(useCanvasStore.getState().edges).toEqual([]);
    expect(useCanvasStore.getState().nodes).toHaveLength(4);
    expect(useCanvasStore.getState().history.past.length).toBe(baseline + 1);
  });

  it('requires a fresh choice if the shared reference membership changes before confirmation', async () => {
    fixture(true); const prompt = await ready();
    fireEvent.click(removeButton());
    act(() => useCanvasStore.getState().updateNodeData('group', { memberNodeIds: ['one'] }));
    fireEvent.click(screen.getByRole('button', { name: 'ui.canvas.disconnectReferences' }));
    expect(useCanvasStore.getState().edges).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('ui.canvas.referenceRemovalChanged');
    expect(prompt.text()).toBe('Stored text');
  });

  it('preserves the active storyboard draft, remaps the other shot, and does not create a root prompt or second undo entry', async () => {
    fixture(false, true); const prompt = await ready();
    act(() => prompt.append(' unsaved @图2'));
    fireEvent.pointerDown(removeButton()); fireEvent.click(removeButton());
    await waitFor(() => expect(prompt.text()).toBe('Stored text unsaved @图1'));
    const state = useCanvasStore.getState();
    expect(state.nodes.find(node => node.id === 'target')?.data.frames).toEqual([
      { id: 'shot-a', description: 'Other shot @图1' }, { id: 'shot-b', description: 'Stored text unsaved @图1' },
    ]);
    expect(state.nodes.find(node => node.id === 'target')?.data).not.toHaveProperty('prompt');
    expect(state.edges.map(edge => edge.id)).toEqual(['two-target']);
    expect(state.history.past).toHaveLength(1);
    // The old typing timer must neither restore pre-removal numbering nor append a frame
    // array write after the atomic graph edit was acknowledged locally.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1050)); });
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
    expect(prompt.text()).toBe('Stored text unsaved @图1');
    act(() => useCanvasStore.getState().undo());
    await waitFor(() => expect(prompt.text()).toBe('Stored text'));
    expect(useCanvasStore.getState().edges).toHaveLength(2);
    act(() => useCanvasStore.getState().redo());
    await waitFor(() => expect(prompt.text()).toBe('Stored text unsaved @图1'));
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
  });
});
