import { beforeEach, describe, expect, it } from 'vitest';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import { inspectCharacterGroup, inspectContainerHealth } from '@/features/canvas/domain/containerGroupInspector';
import { unpackCharacterGroupReferences } from '@/features/canvas/composer/characterGroupUnpackReferences';
import {
  compileStudioStagePlanV2,
  detectStudioRouteKind,
  parseReplyProtocol,
} from '@/features/canvas/agent/domain/studioAgentProfiles';
import { createEmptyClipProject, type ClipProject } from '@/features/clip/domain/clipProject';
import { OscClipEditingHost } from '@/features/clip/application/oscClipEditingHost';
import { useCanvasStore } from '@/stores/canvasStore';

describe('Studio Alignment E2E Workflow Closed-Loop', () => {
  beforeEach(() => {
    useCanvasStore.setState({
      nodes: [],
      edges: [],
      selectedNodeId: null,
      revision: 0,
      activeDirectorStudioNodeId: null,
      activeToolDialog: null,
      history: { past: [], future: [] },
      dragHistorySnapshot: null,
      currentViewport: { x: 0, y: 0, zoom: 1 },
      canvasViewportSize: { width: 1280, height: 720 },
    });
  });

  it('executes Hub Canvas 5-step workflow (Script -> AssetOrganizer -> CharacterGroup 3-slot + Voice Bind -> StoryboardGroup -> FilmPreview)', async () => {
    const batchRes = await canvasCommandRegistry.execute({
      type: 'canvas.batch',
      version: CANVAS_COMMAND_VERSION,
      input: {
        steps: [
          {
            type: 'storyboard.table.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeId: 'script-1',
              title: '雨夜追逐分镜脚本',
              position: { x: 0, y: 0 },
              rows: [
                {
                  shotNumber: 1,
                  plotDescription: '银发剑客站在霓虹雨夜街头',
                  imageGenerationPrompt: '{{role:hero}} 雨夜中景，霓虹反射',
                  videoMotionPrompt: '镜头缓推，雨水滑落刀锋',
                  shotSize: 'MS',
                  durationSeconds: 4,
                },
              ],
            },
          },
          {
            type: 'node.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeId: 'hero-desc',
              nodeType: CANVAS_NODE_TYPES.textAnnotation,
              position: { x: 360, y: 0 },
              configuration: { content: '银发剑客，左颊刀疤，黑衣斗篷' },
            },
          },
          {
            type: 'node.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeId: 'hero-img',
              nodeType: CANVAS_NODE_TYPES.imageEdit,
              position: { x: 360, y: 120 },
              configuration: { prompt: '银发剑客四视图设定图', assetType: 'character' },
            },
          },
          {
            type: 'node.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeId: 'hero-voice',
              nodeType: CANVAS_NODE_TYPES.aiAudio,
              position: { x: 360, y: 260 },
              configuration: { subType: 'tts', ttsVoice: 'voice-1', speechRate: 1.1 },
            },
          },
          {
            type: 'characterGroup.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              groupId: 'char-hero',
              displayName: '主角·银发剑客',
              nodeIds: ['$step[1].nodeId', '$step[2].nodeId', '$step[3].nodeId'],
            },
          },
        ],
      },
    }, 'agent');

    expect(batchRes.ok).toBe(true);
    useCanvasStore.getState().updateNodeData('hero-img', { imageUrl: 'https://example.com/hero.png' });
    useCanvasStore.getState().updateNodeData('hero-voice', { audioUrl: 'https://example.com/hero.wav' });

    const bindRes = await canvasCommandRegistry.execute({
      type: 'characterGroup.bindVoice',
      version: CANVAS_COMMAND_VERSION,
      input: { groupId: 'char-hero', sourceAudioNodeId: 'hero-voice' },
    }, 'agent');
    expect(bindRes.ok).toBe(true);

    const cgHealth = inspectCharacterGroup(useCanvasStore.getState().nodes, 'char-hero');
    expect(cgHealth.ok).toBe(true);
    expect(cgHealth.description?.text).toContain('银发剑客');
    expect(cgHealth.image?.imageUrl).toBe('https://example.com/hero.png');
    expect(cgHealth.voice?.audioUrl).toBe('https://example.com/hero.wav');

    const orgRes = await canvasCommandRegistry.execute({
      type: 'assetOrganizer.create',
      version: CANVAS_COMMAND_VERSION,
      input: { groupId: 'org-1', displayName: '第一幕资产整理', nodeIds: ['char-hero'] },
    }, 'agent');
    expect(orgRes.ok).toBe(true);
    expect(inspectContainerHealth(useCanvasStore.getState().nodes, 'org-1').kind).toBe('asset-organizer');

    const sbRes = await canvasCommandRegistry.execute({
      type: 'storyboardGroup.create',
      version: CANVAS_COMMAND_VERSION,
      input: { groupId: 'sb-1', displayName: '第一幕分镜组', nodeIds: ['script-1'] },
    }, 'agent');
    expect(sbRes.ok).toBe(true);

    const filmRes = await canvasCommandRegistry.execute({
      type: 'filmPreview.create',
      version: CANVAS_COMMAND_VERSION,
      input: { groupId: 'film-1', displayName: '成片预览', nodeIds: ['sb-1'] },
    }, 'agent');
    expect(filmRes.ok).toBe(true);

    await canvasCommandRegistry.execute({
      type: 'node.create',
      version: CANVAS_COMMAND_VERSION,
      input: {
        nodeId: 'shot-gen-1',
        nodeType: CANVAS_NODE_TYPES.aiVideo,
        position: { x: 900, y: 0 },
        configuration: { prompt: '主角拔剑转身' },
      },
    }, 'agent');
    useCanvasStore.setState((state) => ({
      edges: [
        ...state.edges,
        { id: 'e-char-shot', source: 'char-hero', target: 'shot-gen-1', data: { provenance: 'reference' } },
      ],
    }));

    const unpacked = unpackCharacterGroupReferences(
      useCanvasStore.getState().nodes,
      useCanvasStore.getState().edges,
      'shot-gen-1',
      [],
    );
    expect(unpacked.map((r) => r.kind).sort()).toEqual(['audio', 'image', 'text']);

    const docProps = await canvasCommandRegistry.execute({
      type: 'canvas.query',
      version: CANVAS_COMMAND_VERSION,
      input: { scope: 'document-properties' },
    }, 'agent');
    expect(docProps.ok).toBe(true);

    const usages = await canvasCommandRegistry.execute({
      type: 'canvas.query',
      version: CANVAS_COMMAND_VERSION,
      input: { scope: 'usages', nodeIds: ['char-hero'] },
    }, 'agent');
    expect(usages.ok).toBe(true);
  });

  it('verifies Studio NLE Agent stagePlan v2 compilation, <reply> token protocol, and creation.editing-result.v1 receipt', async () => {
    expect(detectStudioRouteKind('请帮我把口播视频做 roughcut 粗剪')).toBe('roughcut');
    const bgmPlan = compileStudioStagePlanV2('match_bgm', '自动卡点配乐');
    expect(bgmPlan?.version).toBe(2);
    expect(bgmPlan?.stages).toHaveLength(3);

    const inquiry = parseReplyProtocol('请确认是否保留片头呼吸声？<reply>');
    expect(inquiry.isBlockingInquiry).toBe(true);
    expect(inquiry.visibleText).toBe('请确认是否保留片头呼吸声？');

    let project: ClipProject = createEmptyClipProject('test-clip');
    const host = new OscClipEditingHost({
      load: () => project,
      save: (next) => {
        project = next;
      },
    });
    await host.ensureReady();
    const mediaOut = host.executeTool('clip_add_media', {
      url: 'https://example.com/shot1.mp4',
      title: 'Shot 1',
      durationSeconds: 4,
    }) as { mediaId: string; editingResult: { schema: string; acceptance: string; revision: number } };
    expect(mediaOut.editingResult.schema).toBe('creation.editing-result.v1');
    expect(mediaOut.editingResult.acceptance).toBe('met');

    const clipOut = host.executeTool('clip_add_clip', {
      mediaId: mediaOut.mediaId,
      start: 0,
      duration: 4,
    }) as { editingResult: { schema: string; acceptance: string; revision: number } };
    expect(clipOut.editingResult.schema).toBe('creation.editing-result.v1');
    expect(clipOut.editingResult.acceptance).toBe('met');
    expect(clipOut.editingResult.revision).toBeGreaterThan(mediaOut.editingResult.revision);
  });
});
