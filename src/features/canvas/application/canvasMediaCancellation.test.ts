import { managedModelFixture, managedScopeFixture } from '@/features/agents/application/__fixtures__/managedScope';
import 'fake-indexeddb/auto';
import { createScopedAgentSession } from '@/features/agents/application/scopedAgentSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as assetStorage from '@/features/assets/application/assetMediaStorage';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { buildCanvasAssetCatalog } from './canvasAssetCatalog';
import { CANVAS_NODE_TYPES } from '../domain/canvasNodes';
import { canvasAgentApprovalStore } from '../agent/application/agentApproval';

const projectId = 'media-command-cancellation-project';
const callId = 'media-edit';
const input = { type: 'node.media.edit', input: { nodeId: 'source', operation: { kind: 'image.transform', rotate: 90 } } };
const model = managedModelFixture({
  id: 'custom:local:canvas', providerId: 'local', providerLabel: 'Local fixture',
  modelId: 'canvas', modelLabel: 'Canvas',
});
let engine: ReturnType<typeof managedScopeFixture>;

function deferred<T>() {
  // The application typechecks against ES2020, before Promise.withResolvers.
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

beforeEach(() => {
  engine = managedScopeFixture();
  useProjectStore.setState({ currentProjectId: projectId });
  useCanvasStore.setState({
    nodes: [{ id: 'source', type: CANVAS_NODE_TYPES.upload, position: { x: 0, y: 0 }, selected: true,
      data: { imageUrl: 'data:image/png;base64,AQID', aspectRatio: '2:1' } }],
    edges: [], revision: 0, selectedNodeId: 'source', history: { past: [], future: [] }, dragHistorySnapshot: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('managed local media command cancellation', () => {
  it.each(
    (['decode', 'encode'] as const).flatMap((phase) => (
      (['auto', 'manual'] as const).flatMap((mode) => (
        (['canvas_command', 'node.media.edit'] as const).map((name) => ({ phase, mode, name }))
      ))
    )),
  )('stops $phase through the $mode turn or approval signal for $name without late mutations', async ({ phase, mode, name }) => {
    const started = deferred<void>();
    const decoding = deferred<Pick<ImageBitmap, 'width' | 'height' | 'close'>>();
    const encoding = deferred<Blob>();
    const close = vi.fn();
    const bitmap = { width: 2, height: 1, close };
    vi.stubGlobal('createImageBitmap', () => {
      if (phase === 'decode') { started.resolve(); return decoding.promise; }
      return Promise.resolve(bitmap);
    });
    const canvases: Array<{ width: number; height: number }> = [];
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) { canvases.push(this); }
      getContext() { return { translate() {}, scale() {}, rotate() {}, drawImage() {} }; }
      convertToBlob() {
        if (phase === 'encode') { started.resolve(); return encoding.promise; }
        return Promise.resolve(new Blob(['encoded'], { type: 'image/png' }));
      }
    });
    const persistAsset = vi.spyOn(assetStorage, 'persistAssetMedia').mockResolvedValue(`asset-media:${'a'.repeat(64)}.png`);
    const save = vi.spyOn(useProjectStore.getState(), 'saveCurrentProject').mockImplementation(() => undefined);
    const checkpoint = vi.spyOn(useProjectStore.getState(), 'waitForProjectPersistence');
    engine.send.mockImplementationOnce(async (_request, tool) => {
      await tool(callId, name, name === 'canvas_command' ? input : input.input);
      return 'done';
    });
    const session = createScopedAgentSession({ projectId, scope: 'canvas' });
    const before = useCanvasStore.getState();
    const assets = buildCanvasAssetCatalog(before.nodes);
    let pending = session.send({ message: '旋转选中的画布节点图片', model, executionMode: mode });
    if (mode === 'manual') {
      await pending;
      expect(session.getSnapshot().approvals.map(approval => approval.id)).toEqual([callId]);
      pending = session.resolveApproval({ approvalId: callId, approve: true, model });
    }
    let settled = false;
    void pending.then(() => { settled = true; }, () => { settled = true; });
    const stopped = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    try {
      await started.promise;
      session.stop();
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 300, interval: 5 });
      expect(session.getSnapshot().status).toBe('cancelled');
      await vi.waitFor(() => expect(engine.replies.mock.calls[0]?.[0].resolution).toMatchObject({
        outcome: 'error', result: { ok: false, error: { code: 'execution_failed' } },
      }));
      expect(canvasAgentApprovalStore.listReceiptsByRun(session.getSnapshot().runId!)).toHaveLength(1);
      expect(useCanvasStore.getState().nodes).toBe(before.nodes);
      expect(useCanvasStore.getState().edges).toBe(before.edges);
      expect(useCanvasStore.getState().history).toBe(before.history);
      expect(useCanvasStore.getState().revision).toBe(before.revision);
      expect(persistAsset).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(checkpoint).not.toHaveBeenCalled();
    } finally {
      decoding.resolve(bitmap);
      encoding.resolve(new Blob(['late encoded'], { type: 'image/png' }));
      await stopped;
    }
    expect(close).toHaveBeenCalledOnce();
    expect(canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true);
    expect(buildCanvasAssetCatalog(useCanvasStore.getState().nodes)).toEqual(assets);
    expect(useCanvasStore.getState().nodes).toBe(before.nodes);
    expect(useCanvasStore.getState().edges).toBe(before.edges);
    expect(useCanvasStore.getState().history).toBe(before.history);
    expect(useCanvasStore.getState().revision).toBe(before.revision);
    expect(persistAsset).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
  });
});
