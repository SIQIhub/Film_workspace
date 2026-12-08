// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managedModelFixture, managedScopeFixture } from '@/features/agents/application/__fixtures__/managedScope';
import { createAssetCatalogDocument, deleteAssetReference, saveAsset } from '@/features/assets/application/assetCatalog';
import { AgentSessionRepository } from '../infrastructure/agentSessionRepository';
import type { AgentTurnMediaInput } from '../domain/agentModel';
import type { CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { canvasAgentApprovalStore } from './agentApproval';
import { buildAgentAttachmentContext, prepareRegisteredAgentMedia, restoreAgentSessionMedia } from './agentSessionMedia';
import { createAgentMediaReference, resolveAgentMediaReference, revokeAgentMediaRun } from './agentMediaResolver';

import { getCanvasAgentSession, resolveCanvasAgentApproval, runCanvasAgentTurn } from './canvasAgentController';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

let engine: ReturnType<typeof managedScopeFixture>;
beforeEach(() => { engine = managedScopeFixture(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const model = managedModelFixture({
  id: 'custom:p:m', providerId: 'p', providerLabel: 'P',
  modelId: 'm', modelLabel: 'M', supportsMultimodal: true, agentProtocol: 'anthropic-messages',
});

describe('registered Agent image attachments', () => {
  it('sends the registered attachment and stable ID through the managed home turn', async () => {
    const asset = await saveAsset({ id: 'registered-image', kind: 'image', name: 'Reference image', source: 'https://assets.example/real.png', origin: 'uploaded', metadata: {} });
    engine.send.mockResolvedValueOnce('Reference received');
    const result = await runCanvasAgentTurn({ projectId: 'home', scope: 'home', model, message: 'Look at this image',
      media: [{ assetId: asset.id, title: 'caller title', origin: 'upload', source: '/Users/forged/private.png' }],
    });
    expect(result.status).toBe('completed');
    expect(engine.send).toHaveBeenCalledOnce();
    const [request] = engine.send.mock.calls[0];
    expect(request.contextInstructions).toContain('"assetId":' + JSON.stringify(asset.id));
    expect(request.contextInstructions).toContain('"readTool":"asset_view"');
    expect(request.contextInstructions).not.toContain(asset.source);
    expect(request.files).toEqual([{ name: asset.name, uri: asset.source }]);
    const saved = getCanvasAgentSession(result.sessionId);
    expect(saved?.mediaReferences).toEqual([expect.objectContaining({ assetId: asset.id, title: asset.name, runId: result.runId })]);
    expect(JSON.stringify(saved)).not.toContain(asset.source);
    revokeAgentMediaRun(result.runId);
  });

  it.each([
    { scope: 'home', decision: 'detached' }, { scope: 'home', decision: 'approve' },
    { scope: 'stage', decision: 'wrong-project' }, { scope: 'stage', decision: 'approve' }, { scope: 'stage', decision: 'deny' },
  ] as const)('sends $scope asset_view bytes only with the original attachment or project and explicit permission ($decision)', async ({ scope, decision }) => {
    const image = { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=' };
    const source = 'data:' + image.mimeType + ';base64,' + image.data;
    const projectId = 'asset-view-' + decision;
    useProjectStore.setState({ currentProjectId: projectId });
    useCanvasStore.setState({ nodes: [{ id: 'same-image', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: source, displayName: 'Same image', aspectRatio: '1:1' } }] });
    let assetId = 'project:' + (decision === 'wrong-project' ? 'different' : projectId) + ':same-image:image';
    let sessionId: string | undefined;
    const loadRemote = vi.fn(async (url: string) => {
      expect(url).toBe('https://assets.example/asset-view.png');
      const blob = new Blob([Uint8Array.from(Buffer.from(image.data, 'base64'))], { type: image.mimeType });
      return { ok: true, blob: async () => blob };
    });
    vi.stubGlobal('fetch', loadRemote);
    if (scope === 'home') {
      const asset = await saveAsset({ id: projectId, kind: 'image', name: 'Local fixture',
        source: 'https://assets.example/asset-view.png', origin: 'uploaded', metadata: {} });
      assetId = asset.id;
      if (decision === 'approve') {
        engine.send.mockResolvedValueOnce('Image attached');
        sessionId = (await runCanvasAgentTurn({ projectId, scope, model, message: 'Attach the known image.',
          media: [{ assetId, title: asset.name, source: asset.source, origin: 'upload' }],
        })).sessionId;
        engine.send.mockClear();
      }
    }
    const approved = decision === 'approve';
    engine.send.mockImplementationOnce(async (_request, tool) => {
      const reply = await tool('view-' + scope, 'asset_view', { assetId });
      expect(reply).toMatchObject({ outcome: approved ? 'approved' : decision === 'deny' ? 'denied' : 'error' });
      expect(reply.image).toEqual(approved ? image : undefined);
      if (approved) expect(reply.result).toMatchObject({ assetId, name: scope === 'stage' ? 'Same image' : 'Local fixture' });
      return 'Image request completed';
    });
    const waiting = await runCanvasAgentTurn({ projectId, scope, sessionId, model, executionMode: 'full', message: 'Find the same image.' });
    expect(waiting.approvals).toMatchObject([{ id: 'view-' + scope, toolName: 'asset_view' }]);
    expect(engine.replies).not.toHaveBeenCalled();
    expect(loadRemote).not.toHaveBeenCalled();
    const finished = await resolveCanvasAgentApproval({ runId: waiting.runId, approvalId: waiting.approvals[0].id, approve: decision !== 'deny' });
    expect(finished.status).toBe('completed');
    expect(engine.send).toHaveBeenCalledOnce();
    expect(loadRemote).toHaveBeenCalledTimes(scope === 'home' && approved ? 1 : 0);
    expect(JSON.stringify([canvasAgentApprovalStore.listReceiptsByRun(waiting.runId), getCanvasAgentSession(finished.sessionId)])).not.toContain(image.data);
    if (approved) {
      engine.send.mockResolvedValueOnce('Same conversation without the old image');
      const continued = await runCanvasAgentTurn({ projectId, scope, model, sessionId: finished.sessionId, message: 'Continue the conversation.' });
      expect(continued.sessionId).toBe(finished.sessionId);
      expect(engine.send.mock.calls[1][0].sessionId).not.toBe(engine.send.mock.calls[0][0].sessionId);
      expect(engine.send.mock.calls[1][0].files).toEqual([]);
    }
  });

  it('rejects unregistered IDs even when the composer still has a valid source', async () => {
    await expect(runCanvasAgentTurn({ projectId: 'home', scope: 'home', model, message: 'Look at this image',
      media: [{ assetId: 'made-up-id', title: 'Local thumbnail', origin: 'upload', source: 'https://assets.example/thumbnail.png' }],
    })).rejects.toThrow(/不在资产库/);
    expect(engine.send).not.toHaveBeenCalled();
  });

  it('restores persisted uploads after losing transient grants, and marks removed assets missing', async () => {
    const asset = await saveAsset({ id: 'durable-upload', kind: 'image', name: 'Durable reference', source: 'https://assets.example/durable.png', origin: 'uploaded', metadata: {} });
    const reopenedCatalog = createAssetCatalogDocument();
    await reopenedCatalog.initialize?.();
    expect(reopenedCatalog.load().saved[asset.id]).toMatchObject({ id: asset.id });
    const storage = new MemoryStorage();
    const repository = new AgentSessionRepository(storage, () => 100, () => 'restored-session');
    const session = repository.createSession({ projectId: 'home', scope: 'home', modelRef: model.id });
    const referenceId = `prior-run:${asset.id}`;
    repository.recordMediaReferences(session.id, [{ referenceId, runId: 'prior-run', assetId: asset.id, title: asset.name, origin: 'upload', createdAt: 100 }]);
    await repository.createSdkSession(session.id).addItems([{ role: 'user', content: [{ type: 'input_text', text: 'Remember this picture' }, { type: 'input_image', image: { id: referenceId } }] }]);
    createAgentMediaReference('prior-run', asset.id, asset.source, 60000, asset.id);
    revokeAgentMediaRun('prior-run');
    const restored = new AgentSessionRepository(storage).getSession(session.id);
    if (!restored) throw new Error('Session not restored');
    expect(await restoreAgentSessionMedia(restored, [])).toEqual([expect.objectContaining({ referenceId, availability: 'available', previewSource: asset.source })]);
    expect(resolveAgentMediaReference(referenceId)).toBe(asset.source);
    const serialized = [...storage.values.values()].join('');
    expect(serialized).not.toContain(asset.source);
    expect(serialized).not.toContain('previewSource');
    await deleteAssetReference(asset.id);
    expect(await restoreAgentSessionMedia(restored, [])).toEqual([expect.objectContaining({ referenceId, availability: 'missing' })]);
    expect(resolveAgentMediaReference(referenceId)).toBeNull();
  });

  it('does not restore a different asset through a forged persisted reference ID', async () => {
    const asset = await saveAsset({ id: 'authorized-image', kind: 'image', name: 'Authorized image', source: 'https://assets.example/authorized.png', origin: 'uploaded', metadata: {} });
    const repository = new AgentSessionRepository(null, () => 100, () => 'forged-session');
    const session = repository.createSession({ projectId: 'home', scope: 'home', modelRef: model.id });
    session.mediaReferences = [{ referenceId: 'forged-run:another-asset', runId: 'forged-run', assetId: asset.id, title: asset.name, origin: 'upload', createdAt: 100 }];
    expect(await restoreAgentSessionMedia(session, [])).toEqual([expect.objectContaining({ availability: 'missing' })]);
    expect(resolveAgentMediaReference('forged-run:another-asset')).toBeNull();
  });

  it('validates the canvas node binding and supplies the project-qualified asset ID in stage context', async () => {
    const nodes: CanvasNode[] = [{ id: 'n', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: 'https://assets.example/canvas.png', displayName: 'Canvas image', aspectRatio: '1:1' } }];
    const input: AgentTurnMediaInput = { assetId: 'n:image', nodeId: 'n', title: 'Image', origin: 'canvas-asset', source: 'https://assets.example/wrong.png' };
    const prepared = await prepareRegisteredAgentMedia([input], nodes);
    expect(prepared[0].source).toBe('https://assets.example/canvas.png');
    expect(buildAgentAttachmentContext({ scope: 'stage', projectId: 'p', current: prepared })).toContain('"readAssetId":"project:p:n:image"');
    await expect(prepareRegisteredAgentMedia([{ ...input, nodeId: 'other' }], nodes)).rejects.toThrow(/不在资产库或画布/);
  });
});
