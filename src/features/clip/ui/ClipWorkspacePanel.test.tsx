// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { File as NodeFile } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as generation from '@/features/canvas/application/generation';
import * as videoUpload from '@/features/canvas/application/videoUpload';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { createEmptyClipProject } from '../domain/clipProject';
import {
  fromOpenReelProject,
  getLatestEditorFocus,
  MINIMAX_EDITING_SCENES,
  OSC_DRAFT_EDITING_SKILL_EVENT,
  OSC_DRAFT_TIMELINE_CREATION_EVENT,
  OSC_DRAFT_TIMELINE_QUOTE_EVENT,
  toOpenReelProject,
  type ClipComposerDraftPayload,
} from '../domain/openreelEngineBridge';
import { buildTimelineDraftPackage } from '../application/timelineDraftExporter';
import {
  getOscClipEditingHost,
  OscClipEditingHost,
  resetOscClipEditingHostForTests,
} from '../application/oscClipEditingHost';
import { ClipWorkspacePanel } from './ClipWorkspacePanel';

const clipReference = '/fixtures/clip-reference.mp4';
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const project = () => getOscClipEditingHost().getProject();
const clips = () => project().timeline.tracks.flatMap((track) => track.clips);
const renderWorkspace = (variant: 'page' | 'drawer' = 'page') => render(<ClipWorkspacePanel variant={variant} />);
const toolbar = (action: string) => document.querySelector<HTMLButtonElement>(`[data-action-ui-id="clip-studio.canvas.${action}"]`)!;
const press = (action: string) => fireEvent.click(toolbar(action));
const addFixtureMedia = (host: OscClipEditingHost, title: string, durationSeconds: number, mediaId?: string) =>
  host.executeTool('clip_add_media', { url: clipReference, title, durationSeconds, mediaId }) as { mediaId: string };
const openAiSlot = () => {
  click('AI 生成');
  fireEvent.click(screen.getByTestId('new-ai-clip-card'));
};

describe('ClipWorkspacePanel', () => {
  beforeEach(() => {
    let state = createEmptyClipProject('clip-proj-test');
    resetOscClipEditingHostForTests(new OscClipEditingHost({
      load: () => state,
      save: (next) => { state = next; },
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useCanvasStore.setState({ nodes: [], edges: [] });
    useSettingsStore.getState().setDreaminaStatus(null);
    resetOscClipEditingHostForTests(undefined);
  });

  it('imports each canvas source once and reads missing video duration before placing it', async () => {
    const metadata = vi.spyOn(videoUpload, 'readVideoSourceMetadata').mockResolvedValue({ aspectRatio: '16:9', durationSeconds: 3 });
    useCanvasStore.getState().addNodesBatch([
      { type: 'videoNode', position: { x: 0, y: 0 }, data: { videoUrl: '/clip.mp4' } },
      { type: 'uploadNode', position: { x: 100, y: 0 }, data: { imageUrl: '/still.png' } },
    ]);
    renderWorkspace();
    await waitFor(() => expect(project().mediaLibrary.items.map(item => item.durationSeconds)).toEqual([3, 4]));
    expect(clips().map(clip => clip.duration)).toEqual([3, 4]);
    expect(metadata).toHaveBeenCalledOnce();
  });

  it.each(['video', 'svg', 'failed'] as const)('applies delayed %s results only after the original job resolves', async (result) => {
    // External acceptance and the browser decoder are simulated. The inspector, canvas node, and slot manager are real.
    useSettingsStore.getState().setDreaminaStatus({
      installed: true, loggedIn: true, loginState: 'logged_in', credits: 1, networkDegraded: false,
      resolvedPath: null, version: null, commit: null, buildTime: null, vipLevel: null,
      accountError: null, sessionsAvailable: true, sessionError: null,
    });
    const submit = vi.spyOn(generation, 'submitNodeGeneration').mockImplementation(async (id) => {
      useCanvasStore.getState().updateNodeData(id, { generationJobId: 'original-job' });
      return { ok: true, nodeId: id, resultNodeIds: [id], jobIds: ['original-job'] };
    });
    const decoder = vi.spyOn(videoUpload, 'readVideoSourceMetadata').mockResolvedValue({ aspectRatio: '16:9', durationSeconds: 6 });
    renderWorkspace();
    openAiSlot();
    fireEvent.change(screen.getByLabelText('Seedance 生成提示词'), { target: { value: '镜头测试' } });
    const picker = screen.getByLabelText<HTMLSelectElement>('生成模型选择');
    const model = Array.from(picker.options).find((option) => option.value.startsWith('dreamina:text-video'))!;
    fireEvent.change(picker, { target: { value: model.value } });
    const start = screen.getByRole('button', { name: '开始生成' });
    fireEvent.click(start);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const slot = () => project().timeline.creationIntents!.at(-1)!;
    const { id } = slot();
    expect(slot()).toMatchObject({ id, status: 'generating' });
    expect(project().mediaLibrary.items).toHaveLength(0);
    fireEvent.click(start);
    const nodeId = submit.mock.calls[0][0];
    act(() => useCanvasStore.getState().updateNodeData(nodeId, {
      generationJobId: null,
      generationLastJobId: 'original-job',
      generationJobState: result === 'failed' ? 'failed' : 'succeeded',
      videoUrl: result === 'svg' ? 'data:image/svg+xml,placeholder' : 'C:/local/video.mp4',
    }));
    if (result === 'video') {
      await screen.findByText(/AI 片段生成完成/);
      expect(slot()).toMatchObject({ id, status: 'filled', generationJobId: 'original-job' });
      expect(project().mediaLibrary.items).toMatchObject([{ url: 'C:/local/video.mp4', kind: 'video' }]);
      expect(decoder).toHaveBeenCalledTimes(1);
    } else {
      await waitFor(() => expect(slot()).toMatchObject({ id, status: 'error' }));
      expect(project().mediaLibrary.items).toHaveLength(0);
      expect(screen.queryByText(/AI 片段生成完成/)).toBeNull();
      expect(decoder).not.toHaveBeenCalled();
      if (result === 'svg') {
        await act(async () => fireEvent.click(start));
        expect(slot()).toMatchObject({ id, status: 'error', generationJobId: 'original-job' });
      }
    }
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('centers from the actual image on request, keeping no-face framing and undo', async () => {
    const host = getOscClipEditingHost();
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
    const oldTransform = { x: 10, y: 20, scale: 1, rotation: 0 };
    host.applyAction({ type: 'add_media', mediaId: 'frame', kind: 'image', url, thumbnailUrl: 'data:image/png;base64,thumbnail' });
    host.applyAction({ type: 'add_clip', mediaId: 'frame', clipId: 'frame-clip', duration: 3 });
    host.applyAction({ type: 'update_clip', clipId: 'frame-clip', patch: { transform: oldTransform } });
    renderWorkspace();
    const dims = { imageWidth: 1920, imageHeight: 1080 };
    const detect = vi.fn()
      .mockResolvedValueOnce({ ...dims, faces: [] })
      .mockResolvedValueOnce({ ...dims, faces: [{ id: 'edge', x: 0, y: 216, width: 192, height: 324, normX: 0, normY: .2, normW: .1, normH: .3, confidence: .95 }] });
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: detect });
    click('人物居中');
    await waitFor(() => expect(project().settings?.aspectRatio).toBe('9:16'));
    expect(clips()[0].transform).toEqual(oldTransform);
    click('撤销');
    expect(project().settings?.aspectRatio ?? '16:9').toBe('16:9');
    click('人物居中');
    await waitFor(() => expect(clips()[0].transform?.fit).toBe('cover'));
    expect(detect.mock.calls).toEqual(Array(2).fill(['detect_image_faces', { source: url, confThreshold: null, iouThreshold: null }, undefined]));
    expect(fromOpenReelProject(toOpenReelProject(project()), project()).timeline.tracks[0].clips[0].transform).toEqual(clips()[0].transform);
    expect(project().mediaLibrary.items[0].url).toBe(url);
    click('撤销');
    expect(clips()[0].transform).toEqual(oldTransform);
  });

  it('supports split gating, undo/redo, editing scenes, creation slots, clip groups and export', async () => {
    const listeners = new AbortController();
    const capture = <T,>(name: string) => {
      const events: T[] = [];
      window.addEventListener(name, (event) => events.push((event as CustomEvent<T>).detail), { signal: listeners.signal });
      return events;
    };
    const skillDraftEvents = capture<ClipComposerDraftPayload>(OSC_DRAFT_EDITING_SKILL_EVENT);
    const creationDraftEvents = capture(OSC_DRAFT_TIMELINE_CREATION_EVENT);
    const quoteDraftEvents = capture(OSC_DRAFT_TIMELINE_QUOTE_EVENT);
    const deliverEvents = capture('clip-studio.deliver');

    try {
      const host = getOscClipEditingHost();
      const added = addFixtureMedia(host, '视频节点 19(1).mp4', 8);
      host.executeTool('clip_add_clip', {
        mediaId: added.mediaId, clipId: 'clip-main-1', start: 0, duration: 8,
      });

      const { container } = renderWorkspace('drawer');
      const ctxMenu = () => screen.findByRole('menu', { name: '时间线右键菜单' });

      expect(container.querySelector('[data-clip-studio-presentation="canvas"]')).toBeTruthy();
      expect(container.querySelector('[data-canvas-v3-clip-preview="true"][data-docked="true"]')).toBeTruthy();
      await waitFor(() => expect(getLatestEditorFocus()).toMatchObject({ capabilityId: 'plugin:clip-studio', availability: 'ready' }));

      const splitBtn = toolbar('split');
      expect(splitBtn).toMatchObject({ disabled: true, title: '请先选择要分割的素材' });
      fireEvent.pointerDown(screen.getByRole('button', { name: '片段 视频节点 19(1).mp4' }), { button: 0, clientX: 200 });
      await waitFor(() => expect(splitBtn).toMatchObject({ disabled: true, title: '请将播放头移动到所选素材内' }));
      fireEvent.pointerDown(container.querySelector('[data-timeline-ruler]')!, { clientX: 332 });
      fireEvent.pointerUp(window);

      await waitFor(() => expect(splitBtn.disabled).toBe(false));
      for (const [action, count] of [['split', 2], ['undo', 1], ['redo', 2]] as const) {
        press(action);
        await waitFor(() => expect(clips()).toHaveLength(count));
      }

      press('editing-skill');
      const sceneMenu = await screen.findByRole('menu', { name: 'Agent剪辑场景菜单' });
      for (const scene of MINIMAX_EDITING_SCENES) {
        expect(within(sceneMenu).getByText(scene.label)).toBeTruthy();
      }
      fireEvent.click(within(sceneMenu).getByText('产品广告'));
      await waitFor(() => {
        const { sceneId, chips, ghostPrompt } = skillDraftEvents.at(-1) ?? {};
        expect([sceneId, chips?.[0]?.label, ghostPrompt]).toEqual(['product', '剪辑台 | / 产品广告', '帮我剪辑这组素材 按 Tab 键入']);
      });
      expect(screen.getByTestId('clip-composer-draft-strip').textContent).toContain('[剪辑台 | / 产品广告]');

      fireEvent.contextMenu(container.querySelector('[data-track-lane="track-ai-creation"]')!, { clientX: 392, clientY: 500 });
      fireEvent.click(within(await ctxMenu()).getByText('添加视频'));

      await waitFor(() => {
        expect(creationDraftEvents.length).toBe(1);
        expect(screen.getByTestId('creation-slot-stage-overlay')).toBeTruthy();
        expect(container.querySelectorAll('[data-transform-handle]')).toHaveLength(8);
      });

      fireEvent.contextMenu(container.querySelector('[data-timeline-clip]')!, { clientX: 220, clientY: 540 });
      const clipMenu = await ctxMenu();
      expect(within(clipMenu).getByText('视频片段')).toBeTruthy();
      fireEvent.click(within(clipMenu).getByText('引用到对话'));
      await waitFor(() => expect(quoteDraftEvents.length).toBe(1));

      press('group-create');
      fireEvent.click(await screen.findByRole('menuitem', { name: '新建剪辑组' }));
      press('group-list');
      const folderDialog = await screen.findByRole('dialog', { name: '剪辑组文件夹列表' });
      const deleteButtons = folderDialog.querySelectorAll('[data-action-ui-id="delete-clip"]');
      expect(deleteButtons.length).toBeGreaterThanOrEqual(2);
      fireEvent.click(deleteButtons[0]);

      const confirmModal = await screen.findByRole('alertdialog', { name: '删除剪辑组确认' });
      expect(confirmModal.textContent).toContain('剪辑组吗？ 删除剪辑组不会删除画布素材。');
      fireEvent.click(within(confirmModal).getByRole('button', { name: '取消' }));

      const jyPkg = buildTimelineDraftPackage(host.getProject());
      expect(jyPkg.windowsTargetPath).toContain('%LOCALAPPDATA%\\Open Storyboard Canvas\\User Data\\Projects\\com.lveditor.draft\\');
      expect(jyPkg.draftInfo).toHaveProperty('tracks');
      expect(jyPkg.rootMetaEntry).toHaveProperty('draft_json_file');

      press('export-draft');
      await waitFor(() => expect(screen.getByTestId('clip-studio-toast').textContent).toContain('com.lveditor.draft'));
      press('export');
      await waitFor(() => expect(screen.getByTestId('clip-studio-toast').textContent).toContain('请先打开要交付成片的画布项目'));
      expect(deliverEvents).toHaveLength(0);
    } finally {
      listeners.abort();
    }
  });

  it('offers the clip inspectors and leaves the original slot unfilled when no generation model is configured', async () => {
    renderWorkspace();

    await screen.findByTestId('inspector-draft-params');
    await screen.findByText(/com\.lveditor\.draft/);

    const fixture = readFileSync('src/features/canvas/application/media/fixture-video.webm');
    const testFile = new NodeFile([fixture], 'clip-reference.webm', { type: 'video/webm' });
    vi.stubGlobal('crypto', webcrypto);
    // jsdom cannot read video metadata. The file input and imported bytes use the actual persistence path.
    vi.spyOn(videoUpload, 'readVideoSourceMetadata').mockResolvedValueOnce({ aspectRatio: '16:9', durationSeconds: 2 });
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn().mockReturnValue('blob:fixture');
      static revokeObjectURL = vi.fn();
    });
    click('导入素材');
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [testFile] } });
    fireEvent.click(await screen.findByRole('button', { name: '添加 clip-reference.webm 到时间线' }));
    expect(project().mediaLibrary.items).toMatchObject([{ kind: 'video', durationSeconds: 2, url: expect.stringMatching(/^asset-media:/) }]);

    await within(await screen.findByTestId('inspector-clip-adjust')).findByRole('button', { name: '智能切静音' });
    openAiSlot();
    await screen.findByTestId('inspector-seedance-ai');

    const promptInput = screen.getByLabelText('Seedance 生成提示词') as HTMLTextAreaElement;
    expect(promptInput.placeholder).toContain('Seedance 2.0模型支持');

    fireEvent.change(promptInput, {
      target: { value: '参考@视频1的动作，生成主角转身特写镜头' },
    });

    const before = project();
    click('开始生成');

    await screen.findByText(/请.*可用.*模型/);
    const current = project();
    expect(current.timeline.creationIntents).toMatchObject([{ id: before.timeline.creationIntents![0].id, status: 'error' }]);
    expect(current.mediaLibrary.items).toEqual(before.mediaLibrary.items);
    expect(current.timeline.tracks).toEqual(before.timeline.tracks);
    expect(screen.queryByText(/AI 片段生成完成/)).toBeNull();

    const orProj = toOpenReelProject(project());
    expect(orProj.settings.frameRate).toBe(30);
    expect(orProj.timeline.tracks.some((t) => t.clips.length > 0)).toBe(true);
    const roundTripped = fromOpenReelProject(orProj, project());
    expect(roundTripped.mediaLibrary.items).toHaveLength(before.mediaLibrary.items.length);
  });

  it('shares assistant edits and undo with the manual workspace', async () => {
    const host = getOscClipEditingHost();
    const { container } = renderWorkspace('drawer');

    const mediaRes = addFixtureMedia(host, 'Agent 导入镜头 A.mp4', 10, 'agent-media-a');
    expect(mediaRes.mediaId).toBe('agent-media-a');

    host.executeTool('clip_add_clip', {
      mediaId: 'agent-media-a',
      clipId: 'agent-clip-1',
      start: 2,
      duration: 10,
    });

    await waitFor(() => expect(container.querySelector('[data-timeline-clip="agent-clip-1"]')).toBeTruthy());

    host.executeTool('clip_close_gap', { clipId: 'agent-clip-1' });
    expect(host.getProject().timeline.tracks[0].clips[0].start).toBe(0);

    // 3. Agent calls `clip_split_clip` at 4s -> splits 10s clip into 4s + 6s
    host.executeTool('clip_split_clip', { clipId: 'agent-clip-1', playheadSec: 4 });
    const afterSplit = host.getProject().timeline.tracks[0].clips;
    expect(afterSplit).toHaveLength(2);
    expect(afterSplit[0].duration).toBe(4);
    expect(afterSplit[1].duration).toBe(6);

    // 4. Agent calls `clip_duplicate_clip` -> adds a 3rd clip
    host.executeTool('clip_duplicate_clip', { clipId: afterSplit[0].id });
    expect(host.getProject().timeline.tracks[0].clips).toHaveLength(3);

    // 5. Agent calls `clip_insert_creation` + `clip_fill_creation` -> inserts pending slot and fills it
    const inserted = host.executeTool('clip_insert_creation', {
      kind: 'video',
      startSec: 16,
      durationSec: 4,
      label: 'Agent 待生成补镜',
      prompt: '衔接走廊与天台的推轨过渡镜头',
    }) as { creationId: string };
    expect(inserted.creationId).toBeTruthy();

    await expect(host.executeTool('clip_fill_creation', {
      creationId: inserted.creationId, mediaUrl: clipReference,
    })).rejects.toThrow('没有可取回的原生成任务');
    expect(host.getProject().timeline.creationIntents?.find(item => item.id === inserted.creationId))
      .toMatchObject({ status: 'pending' });
    expect(clips()).toHaveLength(3);
    press('undo');
    await waitFor(() => expect(host.getProject().timeline.creationIntents?.some(item => item.id === inserted.creationId)).toBeFalsy());
  });
});
