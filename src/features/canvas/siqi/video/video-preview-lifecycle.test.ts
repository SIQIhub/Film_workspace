// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindCanvasVideoHoverPreview } from './canvas-video-hover-preview';
import { resolveVideoMediaIdentity, updateVideoPlaybackMetadata, withVideoPlaybackMetadata } from './video-preview-lifecycle';
import { CANVAS_NODE_TYPES, type CanvasNode } from '../../domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';

const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('playing')); return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
function mountHover() {
  const viewport = document.createElement('div'); viewport.className = 'react-flow__viewport';
  const box = document.createElement('div'); viewport.append(box); document.body.append(viewport);
  const resolve = vi.fn(async () => '/clip.mp4');
  cleanups.push(bindCanvasVideoHoverPreview(box, resolve));
  const enter = () => { const event = new Event('pointerenter'); Object.assign(event, { pointerType: 'mouse', buttons: 0 }); box.dispatchEvent(event); };
  return { box, viewport, resolve, enter };
}
describe('migrated video preview lifecycle', () => {
  it('waits 350ms, previews silently for 3s, then releases the decoder', async () => {
    const { box, resolve, enter } = mountHover(); enter();
    await vi.advanceTimersByTimeAsync(349); expect(resolve).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(box.querySelector('video')?.muted).toBe(true);
    await vi.advanceTimersByTimeAsync(2999); expect(box.querySelector('video')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1); expect(box.querySelector('video')).toBeNull();
  });
  it('leases one hover decoder and stops on host viewport movement', async () => {
    const first = mountHover(), second = mountHover(); first.enter(); await vi.advanceTimersByTimeAsync(350);
    second.enter(); expect(first.box.querySelector('video')).toBeNull(); await vi.advanceTimersByTimeAsync(350);
    second.viewport.style.transform = 'translate(20px, 0)'; await Promise.resolve();
    expect(second.box.querySelector('video')).toBeNull();
  });
  it.each(['wheel', 'pointerdown', 'keydown', 'blur'])('cancels pending and active previews on %s', async type => {
    const item = mountHover(); item.enter(); window.dispatchEvent(new Event(type)); await vi.advanceTimersByTimeAsync(350);
    expect(item.resolve).not.toHaveBeenCalled(); item.enter(); await vi.advanceTimersByTimeAsync(350);
    window.dispatchEvent(new Event(type)); expect(item.box.querySelector('video')).toBeNull();
  });
  it('keeps signed URL refreshes on the same identity but distinguishes another original', () => {
    expect(resolveVideoMediaIdentity({ videoUrl: 'https://cdn.test/a.mp4?token=one', aspectRatio: '16:9' })).toBe(resolveVideoMediaIdentity({ videoUrl: 'https://cdn.test/a.mp4?token=two', aspectRatio: '16:9' }));
    expect(resolveVideoMediaIdentity({ videoUrl: '/a.mp4', aspectRatio: '16:9' })).not.toBe(resolveVideoMediaIdentity({ videoUrl: '/b.mp4', aspectRatio: '16:9' }));
  });
  const node = (): CanvasNode => ({ id: 'video', type: CANVAS_NODE_TYPES.video, position: { x: 20, y: 30 }, width: 384, height: 288, data: { videoUrl: '/clip.mp4', aspectRatio: '16:9' } });
  it('fills true media dimensions and duration, corrects the placeholder around its center, and is idempotent', () => {
    const original = node();
    const next = withVideoPlaybackMetadata(original, { width: 1080, height: 1920, durationSeconds: 12 });
    expect(next.data).toMatchObject({ naturalWidth: 1080, naturalHeight: 1920, durationSeconds: 12 });
    expect(next.width! / next.height!).toBeCloseTo(1080 / 1920, 2);
    expect(next.position.x + next.width! / 2).toBeCloseTo(original.position.x + original.width! / 2);
    expect(next.position.y + next.height! / 2).toBeCloseTo(original.position.y + original.height! / 2);
    expect(withVideoPlaybackMetadata(next, { width: 1080, height: 1920, durationSeconds: 12 })).toBe(next);
  });
  it.each(['isSizeManuallyAdjusted', 'imagePositionLocked', 'freeResize'])('preserves %s geometry while filling metadata', flag => {
    const original = node(); original.data[flag] = true;
    const next = withVideoPlaybackMetadata(original, { width: 1080, height: 1920, durationSeconds: 12 });
    expect(next.width).toBe(original.width); expect(next.height).toBe(original.height); expect(next.position).toEqual(original.position);
    expect(next.data.naturalWidth).toBe(1080);
  });
  it('preserves legacy custom dimensions without a manual-size flag and corrects stale duration', () => {
    const original = { ...node(), width: 620, height: 410 }; original.data.durationSeconds = 5;
    const next = withVideoPlaybackMetadata(original, { width: 1080, height: 1920, durationSeconds: 12.064 });
    expect(next.width).toBe(620); expect(next.height).toBe(410); expect(next.position).toEqual(original.position);
    expect(next.data.durationSeconds).toBe(12.064);
  });
  it('waits for a drag to finish without replacing its undo snapshot, then commits metadata', () => {
    const original = node();
    useCanvasStore.setState({ nodes: [original], edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] }, dragHistorySnapshot: null });
    useCanvasStore.getState().onNodesChange([{ id: original.id, type: 'position', position: { x: 120, y: 30 }, dragging: true }]);
    const snapshot = useCanvasStore.getState().dragHistorySnapshot;
    const cleanup = updateVideoPlaybackMetadata(original.id, '/clip.mp4', { width: 1920, height: 1080, durationSeconds: 12 });
    expect(useCanvasStore.getState().dragHistorySnapshot).toBe(snapshot);
    expect(useCanvasStore.getState().nodes[0].data.naturalWidth).toBeUndefined();
    useCanvasStore.getState().onNodesChange([{ id: original.id, type: 'position', position: { x: 120, y: 30 }, dragging: false }]);
    expect(useCanvasStore.getState().nodes[0].data.naturalWidth).toBe(1920);
    expect(useCanvasStore.getState().history.past).toHaveLength(1);
    expect(useCanvasStore.getState().dragHistorySnapshot).toBeNull(); cleanup();
  });
  it('rejects metadata from an original replaced while loading', () => {
    const original = node();
    useCanvasStore.setState({ nodes: [{ ...original, data: { ...original.data, videoUrl: '/replacement.mp4' } }], edges: [], revision: 0, dragHistorySnapshot: null });
    updateVideoPlaybackMetadata(original.id, '/clip.mp4', { width: 1920, height: 1080, durationSeconds: 12 })();
    expect(useCanvasStore.getState().nodes[0].data.naturalWidth).toBeUndefined(); expect(useCanvasStore.getState().revision).toBe(0);
  });
});
