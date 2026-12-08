import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteProjectRecord,
  getProjectRecord,
  upsertProjectRecord,
  type ProjectRecord,
} from '@/commands/projectState';
import { canvasBatchInputToken } from '@/features/canvas/siqi/batch/canvas-batch-input-signature';
import { secretToken } from '@/features/secrets/secretStore';
import {
  PROJECT_BUNDLE_MAX_JSON_BYTES,
  WEB_PROJECT_BUNDLE_MAX_BYTES,
} from '../application/types';
import {
  type InspectedWebProjectBundle,
  assertWebProjectArchiveEntrySize,
  assertWebProjectBundleInputSize,
  exportWebProjectBundle,
  importWebProjectBundle,
  inspectWebProjectBundle,
} from './webProjectPortability';

const createdIds: string[] = [];

afterEach(async () => {
  await Promise.all(createdIds.splice(0).map((id) => deleteProjectRecord(id)));
});

function fixtureRecord(): ProjectRecord {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  return {
    id: 'portability-source',
    name: 'Portable Project',
    createdAt: 1,
    updatedAt: 2,
    nodeCount: 1,
    nodesJson: JSON.stringify([{ id: 'node', data: { imageUrl: '__img_ref__:0',
      mediaVersions: [{ url: 'data:image/png;base64,iVBORw0KGgpvbGQ=' }, { content: 'Earlier text' }],
    } }]),
    edgesJson: '[]',
    viewportJson: '{"x":0,"y":0,"zoom":1}',
    historyJson: JSON.stringify({ past: [], future: [], imagePool: [image] }),
    imagePoolJson: JSON.stringify([image]),
  };
}

async function exportFixture(source = fixtureRecord()) {
  createdIds.push(source.id);
  await upsertProjectRecord(source);
  return exportWebProjectBundle(source.id);
}

async function inspectBatch(source: ProjectRecord, nodes: unknown[], imagePool: string[]) {
  const exported = await exportFixture({ ...source, nodeCount: nodes.length, nodesJson: JSON.stringify(nodes),
    historyJson: JSON.stringify({ past: [{ nodes }], future: [] }), imagePoolJson: JSON.stringify(imagePool) });
  return inspectWebProjectBundle(exported.bytes);
}

function currentAndPastNodesJson({ nodesJson, historyJson }: ProjectRecord): string[] {
  return [nodesJson, JSON.stringify(JSON.parse(historyJson).past[0].nodes)];
}

async function importCopy(bundle: InspectedWebProjectBundle, suffix = ' (Imported)') {
  const { project } = await importWebProjectBundle(bundle, { kind: 'new' }, suffix);
  createdIds.push(project.id);
  const restored = await getProjectRecord(project.id);
  if (!restored) throw new Error('Imported project was not persisted');
  return restored;
}

describe('web project portability', () => {
  it('round-trips a project under a new id', async () => {
    const source = fixtureRecord();
    const inspected = await inspectWebProjectBundle((await exportFixture(source)).bytes);
    expect(inspected.preview.manifest.assets).toHaveLength(2);
    const restored = await importCopy(inspected);
    expect(restored.id).not.toBe(source.id);
    expect(restored.name).toBe('Portable Project (Imported)');
    expect(restored.nodesJson).toBe(source.nodesJson);
    expect(restored.imagePoolJson).toContain('data:image/png;base64');
    for (const missing of ['bundle-missing://assets/history.png', 'https://example.invalid/old.png']) {
      await upsertProjectRecord({ ...source, nodesJson: source.nodesJson.replace('data:image/png;base64,iVBORw0KGgpvbGQ=', missing) });
      await expect(exportWebProjectBundle(source.id)).rejects.toThrow(/mediaVersions\[0\]/);
    }
  });

  it('archives the failed batch snapshot and its exact frozen inputs without changing ownership or retaining credentials', async () => {
    const source = fixtureRecord();
    const video = 'data:video/mp4;base64,b2xkLXZpZGVv';
    const face = 'data:image/png;base64,b2xkLWZhY2U=';
    const preparedVideo = 'data:video/mp4;base64,cHJlcGFyZWQ=';
    const tool = 'face-swap-video';
    const target = { projectId: source.id, sourceId: video, original: video };
    const extra = { projectId: source.id, sourceId: 'face', original: face };
    const params = { video_url: preparedVideo, caption: video, face_mappings: [{ target_face_url: face }], extra_url: 'https://a.invalid/?sig=sentinel-key&keep=1', client_token: 'sentinel-key' };
    const snapshot = { signature: JSON.stringify([tool, source.id, target.sourceId, 'face', params]), data: { prompt: '' }, references: [],
      video: { tool, target, extra, input: { params } } };
    const imageSignature = JSON.stringify(['frozen prompt', ['input:32:1234'], [], 'creative', [['caption', 'original']]]);
    const image = { data: { prompt: 'frozen prompt' }, references: [], operation: 'creative', signature: imageSignature };
    const nodes = [{ id: 'table', type: 'batch-table', data: { signature: 'sentinel-key',
      batchTable: { rows: [{ id: 'row', outputNodeId: 'result', generatedInputSignature: snapshot.signature }] },
      generationBatches: [{ id: 'run', mode: 'batch_video', sourceNodeId: 'table', projectId: source.id,
        items: [snapshot, image, { ...image, signature: 'sentinel-key' }].map((inputSnapshot, i) => ({
          inputSnapshot, id: String(i), rowId: 'row', nodeId: i ? '' : 'result', retryCount: 0,
        })) }] } }, { id: 'result', type: 'videoNode', data: { batchRowId: 'row', batchSourceNodeId: 'table',
        batchRunId: 'run', batchAttempt: 0, batchInputSignature: snapshot.signature, batchResultInputSignature: snapshot.signature } }];
    const inspected = await inspectBatch(source, nodes, []);
    expect(inspected.preview.manifest.assets).toHaveLength(3);
    expect(inspected.preview.manifest.assets.flatMap(asset => asset.roles)).toContain('nodes[0].data.generationBatches[0].items[0].inputSnapshot.signature[4].video_url');
    const readItems = (nodesJson: string) => JSON.parse(nodesJson)[0].data.generationBatches[0].items.map((item: { inputSnapshot: unknown }) => item.inputSnapshot);
    for (const nodesJson of currentAndPastNodesJson(inspected.payload.record)) {
      expect(nodesJson).not.toContain('sentinel-key');
      const [savedVideo, savedImage, malformed] = readItems(nodesJson);
      expect(savedVideo.video.target.original).toMatch(/^bundle:\/\/assets\//);
      expect(savedVideo.video.extra.original).toBe(savedVideo.video.input.params.face_mappings[0].target_face_url);
      const parts = JSON.parse(savedVideo.signature);
      expect(parts.slice(0, 4)).toEqual([tool, source.id, target.sourceId, 'face']);
      expect(parts[4].video_url).toBe(savedVideo.video.input.params.video_url);
      expect(parts[4].video_url).not.toBe(savedVideo.video.target.original);
      expect(parts[4].caption).toBe(video);
      const [table, result] = JSON.parse(nodesJson);
      for (const signature of [table.data.batchTable.rows[0].generatedInputSignature, result.data.batchInputSignature, result.data.batchResultInputSignature]) {
        expect(signature).toBe(savedVideo.signature);
      }
      expect(savedImage.signature).toBe(imageSignature);
      expect(malformed.signature).toBeUndefined();
    }
    const record = await importCopy(inspected, ' copy');
    const [restored] = readItems(record.nodesJson);
    expect(record.id).not.toBe(source.id);
    expect(restored.video.target).toMatchObject(target);
    expect(restored.video.extra).toMatchObject(extra);
    expect(JSON.parse(restored.signature)[4].video_url).toBe(preparedVideo);
    expect(JSON.parse(restored.signature)[4].face_mappings[0].target_face_url).toBe(face);
  });

  it('preserves only owned image comparisons and rebases the frozen reference even after an upstream edit', async () => {
    const source = fixtureRecord(), old = 'data:image/png;base64,b2xk', current = 'data:image/png;base64,bmV3';
    const token = canvasBatchInputToken('upload', old);
    const prompt = 'https://test.invalid/ref?sig=sentinel-literal&keep=1';
    const signature = JSON.stringify([prompt, [token], [], 'creative', [['title', token]]]);
    const output = { batchSourceNodeId: 'table', batchRowId: 'row', batchRunId: 'run', batchItemId: 'job', batchAttempt: 0,
      batchInputSignature: signature, batchResultInputSignature: signature, generatedInputSignature: 'sentinel-literal' };
    const snapshot = { data: {}, references: [{ kind: 'image', sourceNodeId: 'upload', imageUrl: old }], signature };
    const row = { id: 'row', outputNodeId: 'output', generatedInputSignature: signature, batchInputSignature: 'sentinel-literal' };
    const nodes = [
      { id: 'table', type: 'batch-table', data: { batchTable: { rows: [row] }, generationBatches: [{ id: 'run', mode: 'batch_image',
        projectId: source.id, sourceNodeId: 'table', items: [
          { id: 'job', rowId: 'row', nodeId: 'output', retryCount: 0, inputSnapshot: snapshot },
          { id: 'other', rowId: 'row', nodeId: 'unowned', retryCount: 0 },
          { id: 'old', rowId: 'row', nodeId: 'wrong-attempt', retryCount: 1 },
        ] }] } },
      { id: 'output', type: 'exportImageNode', data: output },
      { id: 'upload', type: 'uploadNode', data: { imageUrl: '__img_ref__:0' } },
      { id: 'unowned', type: 'exportImageNode', data: { ...output, batchItemId: 'wrong' } },
      { id: 'wrong-attempt', type: 'exportImageNode', data: { ...output, batchItemId: 'old' } },
    ];
    const archive = await inspectBatch(source, nodes, [current]);
    for (const nodesJson of currentAndPastNodesJson(archive.payload.record)) {
      const frame = JSON.parse(nodesJson);
      expect(JSON.stringify(frame)).not.toContain('sentinel-literal');
      const table = frame[0].data, savedRow = table.batchTable.rows[0], savedSnapshot = table.generationBatches[0].items[0].inputSnapshot;
      expect(savedRow.generatedInputSignature).toBe(frame[1].data.batchInputSignature);
      expect(savedRow.generatedInputSignature).toBe(frame[1].data.batchResultInputSignature);
      expect(savedRow.generatedInputSignature).toBe(savedSnapshot.signature);
      expect(JSON.parse(savedSnapshot.signature)).toEqual(['https://test.invalid/ref?sig=&keep=1',
        [canvasBatchInputToken('upload', savedSnapshot.references[0].imageUrl)], [], 'creative', [['title', token]]]);
      expect(frame[1].data.generatedInputSignature).toBeUndefined();
      expect(savedRow.batchInputSignature).toBeUndefined();
      expect(frame[3].data.batchResultInputSignature).toBeUndefined();
      expect(frame[4].data.batchInputSignature).toBeUndefined();
    }
    const imported = await importWebProjectBundle(archive, { kind: 'replace', projectId: source.id }, ' copy');
    const restored = await getProjectRecord(imported.project.id);
    const table = JSON.parse(restored!.nodesJson)[0].data;
    expect(JSON.parse(table.batchTable.rows[0].generatedInputSignature)[1]).toEqual([token]);
    expect(JSON.parse(restored!.imagePoolJson!)[0]).toBe(current);
  });

  it('redacts old project snapshots on export and import without resolving their refs', async () => {
    const credentialRef = { namespace: 'agent-model' as const, id: 'portable-agent-model' };
    const source = fixtureRecord();
    source.id = 'portability-secret-fixture';
    source.nodesJson = JSON.stringify([{ id: 'node', data: {
      apiKey: 'sentinel-project-provider', credentialRef,
      legacySettings: {
        providers: [{ apiKey: 'sentinel-legacy-provider', extraHeaders: { Authorization: 'Bearer sentinel-legacy-header' } }],
        comfyui: { comfyOrgKey: 'sentinel-comfy-key' },
        imageHost: { password: 'sentinel-image-password', token: 'sentinel-image-token' },
        agentModels: [{ apiKey: 'sentinel-agent-key', credentialRef }],
        encodedBackup: '{"nested":{"apiKey":"sentinel-encoded-backup"}}',
      },
      request: { auth: { type: 'query', name: 'vendor_auth' },
        url: 'https://sentinel-user:sentinel-userinfo@example.com/run?vendor_auth=sentinel-url-secret&mode=portable' },
      imageUrl: 'https://example.com/image.png?access_token=sentinel-media-url',
    } }]);
    source.historyJson = JSON.stringify({ past: [{ nodes: [{
      data: { apiKey: 'sentinel-history-key', credentialRef, request: { headers: [{ name: 'Authorization', value: 'sentinel-history-header' }] } },
    }] }], future: [], snapshot: '{"password":"sentinel-history-backup"}' });
    source.imagePoolJson = '[]';
    const files = unzipSync((await exportFixture(source)).bytes);
    for (const bytes of Object.values(files)) expect(strFromU8(bytes)).not.toContain('sentinel-');
    const payload = JSON.parse(strFromU8(files['project.json'])) as { record: ProjectRecord };
    expect(payload.record.nodesJson).toContain(JSON.stringify(credentialRef));
    expect(payload.record.historyJson).toContain(JSON.stringify(credentialRef));
    expect(payload.record.nodesJson).toContain('mode=portable');
    expect((await getProjectRecord(source.id))?.nodesJson).toContain('sentinel-project-provider');

    // Simulate a pre-vault archive whose nested JSON still contains plaintext credentials.
    payload.record.nodesJson = JSON.stringify([{ id: 'node', data: {
      apiKey: 'sentinel-import-key', credentialRef, token: secretToken(credentialRef),
      oldBackup: '{"provider":{"password":"sentinel-import-backup"}}',
      url: 'https://example.com/image?api_key=sentinel-import-url',
    } }]);
    files['project.json'] = strToU8(JSON.stringify(payload));
    const inspected = await inspectWebProjectBundle(zipSync(files));
    expect(JSON.stringify(inspected.payload.record)).not.toContain('sentinel-');
    const restored = await importCopy(inspected);
    expect(JSON.stringify(restored)).not.toContain('sentinel-');
    expect(restored.nodesJson).toContain(JSON.stringify(credentialRef));
    expect(restored.nodesJson).toContain(secretToken(credentialRef));
  });

  it('rejects traversal, undeclared files, and checksum corruption', async () => {
    await expect(inspectWebProjectBundle(zipSync({
      '../manifest.json': strToU8('{}'),
    }))).rejects.toThrow(/unsafe/i);

    const files = unzipSync((await exportFixture()).bytes);
    await expect(inspectWebProjectBundle(zipSync({
      ...files,
      'extra.txt': strToU8('undeclared'),
    }))).rejects.toThrow(/undeclared/i);

    const manifest = JSON.parse(strFromU8(files['manifest.json'])) as { assets: Array<{ path: string }> };
    files[manifest.assets[0].path] = strToU8('corrupted');
    await expect(inspectWebProjectBundle(zipSync(files))).rejects.toThrow(/checksum/i);
  });

  it('enforces Web archive and critical JSON byte limits before parsing', () => {
    expect(() => assertWebProjectBundleInputSize(WEB_PROJECT_BUNDLE_MAX_BYTES + 1)).toThrow(/512 MB/i);
    expect(() => assertWebProjectArchiveEntrySize(
      'project.json',
      PROJECT_BUNDLE_MAX_JSON_BYTES + 1
    )).toThrow(/size limit/i);
    expect(() => assertWebProjectArchiveEntrySize('asset.bin', 1024)).not.toThrow();
  });

  it('reports and rewrites project bundle references omitted from the manifest', async () => {
    const files = unzipSync((await exportFixture()).bytes);
    const payload = JSON.parse(strFromU8(files['project.json'])) as { record: ProjectRecord };
    const missingHash = 'b'.repeat(64);
    payload.record.nodesJson = JSON.stringify([{
      id: 'node',
      data: { imageUrl: `bundle://assets/${missingHash}.png` },
    }]);
    files['project.json'] = strToU8(JSON.stringify(payload));

    const inspected = await inspectWebProjectBundle(zipSync(files));
    expect(inspected.preview.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'missing-asset', path: `assets/${missingHash}.png` }),
    ]));
    const restored = await importCopy(inspected);
    expect(restored.nodesJson).toContain(`bundle-missing://assets/${missingHash}.png`);
  });

  it('round-trips nested image, video, audio, panorama, and Director Studio media', async () => {
    const source = fixtureRecord();
    source.id = 'portability-mixed-media';
    source.nodesJson = JSON.stringify([{
      id: 'node',
      data: {
        localVideoUrl: 'data:video/mp4;base64,dmlkZW8=',
        localAudioUrl: 'data:audio/wav;base64,YXVkaW8=',
        backgroundPanoramaUrl: 'data:image/jpeg;base64,cGFub3JhbWE=',
        directorStudioProjects: [{
          coverUrl: 'data:image/png;base64,Y292ZXI=',
          snapshot: {
            snapshotHistory: ['data:image/png;base64,aGlzdG9yeQ=='],
            referenceImages: [{ url: 'data:image/png;base64,cmVm' }],
          },
        }],
      },
    }]);

    const exported = await exportFixture(source);
    expect(new Set(exported.preview.manifest.assets.map((asset) => asset.mediaType))).toEqual(
      new Set(['image', 'video', 'audio'])
    );
    const inspected = await inspectWebProjectBundle(exported.bytes);
    const restored = await importCopy(inspected);
    expect(restored.nodesJson).toContain('data:video/mp4;base64');
    expect(restored.nodesJson).toContain('data:audio/wav;base64');
    expect(restored.nodesJson).toContain('data:image/jpeg;base64');
    expect(restored.nodesJson).toContain('data:image/png;base64');
  });
});
