import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { useProjectStore } from '@/stores/projectStore';
import { createEmptyClipProject } from '../domain/clipProject';
import { getOscClipEditingHost, OscClipEditingHost, resetOscClipEditingHostForTests } from './oscClipEditingHost';

describe('OscClipEditingHost', () => {
  let host: OscClipEditingHost;

  beforeEach(() => {
    let project = createEmptyClipProject('test-project');
    host = new OscClipEditingHost({
      load: () => project,
      save: (next) => { project = next; },
    });
    resetOscClipEditingHostForTests(host);
  });

  it('creates a project with a default main track', () => {
    expect(host.getProject()).toMatchObject({
      id: 'test-project',
      revision: 0,
      timeline: { tracks: [{ id: 'main', clips: [] }] },
    });
  });

  it('adds media, places a clip, trims it, and builds an export descriptor', () => {
    host.applyAction({
      type: 'add_media',
      assetId: 'asset-1',
      title: 'Take A',
      durationSeconds: 10,
      mediaId: 'media-1',
    });
    const afterMedia = host.getProject();
    expect(afterMedia.mediaLibrary.items).toHaveLength(1);
    expect(afterMedia.revision).toBe(1);

    host.executeTool('clip_add_clip', { mediaId: 'media-1', clipId: 'clip-1', duration: 10 });
    const afterClip = host.getProject();
    expect(afterClip.timeline.tracks[0].clips).toEqual([{
      id: 'clip-1',
      mediaId: 'media-1',
      start: 0,
      duration: 10,
    }]);

    host.executeTool('clip_trim_clip', { clipId: 'clip-1', duration: 6 });
    expect(host.getProject().timeline.tracks[0].clips[0].duration).toBe(6);

    const exported = host.executeTool('clip_export_to_canvas', {
      clipIds: ['clip-1'],
      title: 'Export A',
    }) as { export: { title: string; sourceClipIds: string[]; assetId?: string } };
    expect(exported.export).toEqual({
      assetId: 'asset-1',
      title: 'Export A',
      sourceClipIds: ['clip-1'],
    });
  });

  it('imports canvas video node payloads into the media library', () => {
    host.executeTool('clip_import_from_canvas', {
      nodeId: 'video-node',
      assetId: 'asset-v',
      durationSeconds: 8,
    });
    expect(host.getProject().mediaLibrary.items[0]).toMatchObject({
      sourceNodeId: 'video-node',
      assetId: 'asset-v',
      durationSeconds: 8,
    });
  });

  it('keeps undo and delayed edits with the canvas project that started them', async () => {
    const original = useProjectStore.getState().currentProjectId;
    const select = (currentProjectId: string | null) => useProjectStore.setState({ currentProjectId });
    resetOscClipEditingHostForTests();
    try {
      select('clip-undo-project-a');
      const a = getOscClipEditingHost();
      await a.ensureReady();
      a.applyAction({ type: 'add_media', mediaId: 'local-a', url: '/fixtures/local-a.mp4' });
      a.applyAction({ type: 'add_clip', mediaId: 'local-a', duration: 2 });
      await a.flush();

      select('clip-undo-project-b');
      const b = getOscClipEditingHost();
      await b.ensureReady();
      expect(b.undo()).toBeNull();
      expect(() => a.applyAction({ type: 'add_media', url: '/fixtures/delayed.mp4' })).toThrow(/剪辑项目已切换/);
      expect(b.getProject().mediaLibrary.items).toHaveLength(0);

      select('clip-undo-project-a');
      expect(getOscClipEditingHost().undo()?.timeline.tracks[0].clips).toHaveLength(0);
      expect(a.redo()?.timeline.tracks[0].clips).toHaveLength(1);
      await a.flush();
    } finally {
      select(original);
    }
  });
});
