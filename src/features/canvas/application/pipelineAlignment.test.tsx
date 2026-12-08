// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { clickButton, flowNodeProps, renderFlow } from './__fixtures__/flowNodeProps';
import { describe, expect, it, beforeEach, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as tauri from '@tauri-apps/api/core';
import * as nodeSkills from './nodeSkillRunner';
import * as faceDetection from '@/commands/faceDetect';
import * as assetVisualReview from '@/features/qa/application/assetVisualReview';

import { CANVAS_NODE_TYPES, type CanvasEdge, type CanvasNode, type GroupNodeData } from '@/features/canvas/domain/canvasNodes';
import { canConvertPlainGroupToCharacterGroup } from '@/features/canvas/domain/containerGroupInspector';
import { collectInputReferences } from '@/features/canvas/application/graphReferenceResolver';
import { DEFAULT_TEXT_MODEL } from '@/features/canvas/application/aiText/agentConfig';
import { checkPublishedAssetFaces } from '@/features/canvas/application/generation/publishJobResults';
import { buildImageModelCatalog } from '@/features/canvas/application/modelCatalog';
import { buildVideoModelCatalog } from '@/features/canvas/application/videoModelCatalog';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import {
  resolveStoryboardGridColumns,
  stripLegacyRoleMarkup,
} from '@/features/canvas/application/prompts/productionPrompts';
import {
  addNodesToFilmPreview,
  confirmAssetOrganize,
  runCanvasAssetOrganize,
  runCreateStoryboardGroup,
  runScriptToStoryboard,
  syncStoryboardVisualStyleNode, extractStyleNodeInfo,
} from '@/features/canvas/application/canvasProductionWorkflows';
import { AudioModelControls } from '@/features/canvas/composer/AudioParams';
import { splitMentionText } from '@/features/canvas/siqi/canvas-mention-editable';
import { resolveFaceSafeSubtitlePlacement } from '@/features/canvas/siqi/video/subtitle-types';
import { buildStoryboardBatchTableData } from '@/features/canvas/siqi/batch/hostStoryboardImport';
import { createStoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import { BatchTableNode } from '@/features/canvas/nodes/BatchTableNode';
import { CharacterGroupNode } from '@/features/canvas/nodes/CharacterGroupNode';
import { MotionGraphicNodeView } from '@/features/canvas/nodes/MotionGraphicNodeView';
import { GroupNode } from '@/features/canvas/nodes/GroupNode';
import { computeFaceCenteredReframeTransform, createEmptyClipProject, SUBTITLE_TRACK_ID } from '@/features/clip/domain/clipProject';
import { OscClipEditingHost } from '@/features/clip/application/oscClipEditingHost';
import { ClipCompositePreviewStage } from '@/features/clip/ui/ClipCompositePreviewStage';
import { evaluateCanvasAigcQualityGate } from '@/features/review/aigcQualityGateModel';
import { inspect as inspectCanvasQa } from '@/features/qa/application/canvasQaService';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';

const chatProviders = vi.hoisted(() => vi.fn(() => [] as import('@/stores/customProvidersStore').CustomProviderConfig[]));
vi.mock('@tauri-apps/api/core', { spy: true });
vi.mock('@/commands/faceDetect', { spy: true });
vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));
vi.mock('@/features/channels/application/channelCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/channels/application/channelCatalog')>();
  return {
    ...actual,
    getChannelCatalogProviders: chatProviders,
    useChannelCatalogProviders: chatProviders,
  };
});

function configureTestModel() {
  chatProviders.mockReturnValue([{
    id: 'fixture', label: 'Fixture', mediaType: 'chat', baseUrl: 'https://model.test',
    apiKey: '', apiStyle: 'openai-compatible', models: ['local-text'], supportsWebSearch: false,
    extraParams: { allowNoApiKey: true },
  }]);
  return vi.mocked(submitCustomChatCompletion);
}

function fixtureNode(
  id: string,
  type: CanvasNode['type'],
  data: CanvasNode['data'],
  layout: Partial<Pick<CanvasNode, 'parentId' | 'position'>> = {},
): CanvasNode {
  return { id, type, data, position: { x: 0, y: 0 }, ...layout };
}

vi.mock('@/features/canvas/ui/SafeNodeToolbar', () => ({
  SafeNodeToolbar: ({ isVisible, children }: { isVisible?: boolean; children: React.ReactNode }) => (isVisible ? <>{children}</> : null),
}));

describe('Wave 1-4 JianyingPro Pipeline Alignment Regressions', () => {
  beforeEach(() => {
    cleanup();
    chatProviders.mockReturnValue([]);
    vi.mocked(submitCustomChatCompletion).mockReset();
    useCanvasStore.setState({
      nodes: [],
      edges: [],
      selectedNodeId: null,
      revision: 1,
    });
  });

  it('Wave 1: restricts plain-group to character-group conversion strictly to <=1 text, <=1 image, <=1 audio', () => {
    const group = fixtureNode('g1', CANVAS_NODE_TYPES.group, { label: '组1' });
    const text = fixtureNode('t1', CANVAS_NODE_TYPES.textAnnotation, { content: '角色简介' }, { parentId: 'g1', position: { x: 10, y: 10 } });
    const img = fixtureNode('i1', CANVAS_NODE_TYPES.imageEdit, { prompt: '角色立绘' }, { parentId: 'g1', position: { x: 10, y: 80 } });
    const audio = fixtureNode('a1', CANVAS_NODE_TYPES.aiAudio, { prompt: '角色音色' }, { parentId: 'g1', position: { x: 10, y: 160 } });
    const video = fixtureNode('v1', CANVAS_NODE_TYPES.aiVideo, { prompt: '视频' }, { parentId: 'g1', position: { x: 10, y: 240 } });
    const link = fixtureNode('l1', CANVAS_NODE_TYPES.textAnnotation, { annotationKind: 'link', linkUrl: 'https://example.com', content: 'https://example.com' }, { parentId: 'g1', position: { x: 10, y: 10 } });

    expect(canConvertPlainGroupToCharacterGroup([group, text, img, audio], 'g1')).toBe(true);
    expect(canConvertPlainGroupToCharacterGroup([group, text, img], 'g1')).toBe(true);
    expect(canConvertPlainGroupToCharacterGroup([group], 'g1')).toBe(false);
    expect(canConvertPlainGroupToCharacterGroup([group, text, video], 'g1')).toBe(false);
    expect(canConvertPlainGroupToCharacterGroup([group, link, img], 'g1')).toBe(false);
    expect(
      canConvertPlainGroupToCharacterGroup(
        [group, text, { ...text, id: 't2' }],
        'g1',
      ),
    ).toBe(false);
  });

  it('Wave 1: GroupNode switches cleanly between standard group and character-group without React Hook #300 mismatch', () => {
    const plainGroup = fixtureNode('g-switch', CANVAS_NODE_TYPES.group, { label: '普通分组' });
    useCanvasStore.setState({ nodes: [plainGroup], edges: [] });

    const groupView = (data: GroupNodeData) => (
      <GroupNode {...flowNodeProps} id="g-switch" type={CANVAS_NODE_TYPES.group} data={data} selected={false} />
    );
    const { rerender } = renderFlow(groupView({ label: '普通分组' }));
    expect(() => rerender(groupView({ label: '角色组', containerKind: 'character-group' }))).not.toThrow();
  });

  it('Wave 2 & Wave 3: strips legacy {{role:...}} markup and computes true grid columns for storyboard shots', () => {
    expect(stripLegacyRoleMarkup('{{role:李逍遥}}在{{visual_style:国风水墨}}场景中回头')).toBe('李逍遥在国风水墨场景中回头');
    expect(resolveStoryboardGridColumns(1)).toBe(1);
    expect(resolveStoryboardGridColumns(4)).toBe(2);
    expect(resolveStoryboardGridColumns(6)).toBe(3);
    expect(resolveStoryboardGridColumns(9)).toBe(3);
    expect(resolveStoryboardGridColumns(12)).toBe(4);
    expect(resolveStoryboardGridColumns(20)).toBe(5);
  });

  it('Wave 3: keeps pending asset image references and resolves @[node:UUID] mention tokens without raw UUID leaks', () => {
    const roleImg = fixtureNode('baa787cb-272f-4df9-8383-be8039702c78', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '林雾 · 形象',
      prompt: '角色四视图',
      assetType: 'character',
      containerSlot: 'image',
    });
    const sceneImg = fixtureNode('scene-001', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '雨夜茶馆',
      prompt: '无人空镜',
      assetType: 'scene',
    }, { position: { x: 0, y: 200 } });
    const shotVideo = fixtureNode('shot-1', CANVAS_NODE_TYPES.aiVideo, { prompt: '@[node:baa787cb-272f-4df9-8383-be8039702c78] 走进 @[node:scene-001]' }, { position: { x: 400, y: 0 } });
    const edges: CanvasEdge[] = [
      { id: 'e1', source: roleImg.id, target: shotVideo.id },
      { id: 'e2', source: sceneImg.id, target: shotVideo.id },
    ];

    const refs = collectInputReferences(shotVideo.id, [roleImg, sceneImg, shotVideo], edges);
    expect(refs).toHaveLength(2);
    expect(refs.map((r) => r.sourceNodeId)).toEqual([roleImg.id, sceneImg.id]);

    const parts = splitMentionText(
      '@[node:baa787cb-272f-4df9-8383-be8039702c78] 走进 @[node:scene-001]',
      refs.map((ref) => ({
        id: `node:${ref.sourceNodeId}`,
        nodeId: ref.sourceNodeId,
        kind: ref.kind,
        label: ref.label,
        displayLabel: ref.title,
        title: ref.title,
        mentionToken: ref.token,
        active: true,
      })),
    );
    const mentions = parts.filter((p) => p.type === 'mention');
    expect(mentions).toHaveLength(2);
    expect(parts.some((p) => p.type === 'text' && p.text.includes('@[node:'))).toBe(false);
  });

  it('Wave 3 & 4: AudioModelControls omits fake SeedAudio/voices and surfaces real channel-declared voice options', () => {
    render(
      <AudioModelControls
        selectedModelId=""
        channelCatalog={[
          {
            id: 'custom:minimax:speech-2.8-hd',
            modelId: 'speech-2.8-hd',
            modelLabel: 'speech-2.8-hd',
            providerLabel: 'MiniMax',
            usable: true,
            modes: [],
            channelModelRef: { profileId: 'minimax', modelId: 'speech-2.8-hd' },
          },
          {
            id: 'custom:volc:seed-audio-1.0',
            modelId: 'seed-audio-1.0',
            modelLabel: 'Seed Audio 1.0',
            providerLabel: 'Volc',
            usable: false,
            modes: [],
            channelModelRef: { profileId: 'volc', modelId: 'seed-audio-1.0' },
          },
        ]}
        channel={null}
        onPickChannelModel={() => {}}
        composerMode="effect"
        onComposerModeChange={() => {}}
      />,
    );
    expect(screen.getByTestId('audio-model-picker-trigger').textContent).toContain('未配置音频模型');
    expect(screen.getByTestId('audio-model-picker-trigger').textContent).not.toContain('SeedAudio 1.0');
  });

  it('Wave 3: runCreateStoryboardGroup lays out 4 shots in a 2x2 grid and inlines visual style instead of wiring style edges', async () => {
    const rows = [1, 2, 3, 4].map((num) =>
      createStoryboardRow(num, {
        id: `row-${num}`,
        shotNumber: num,
        durationSeconds: 5,
        plotDescription: `0s-5s：林雾在雨夜茶馆完成第${num}镜动作`,
        videoMotionPrompt: `中景推镜，林雾在雨夜茶馆完成第${num}镜动作`,
      }),
    );
    const styleNode = fixtureNode('style-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: '画风 · 赛博写实', annotationKind: 'style', visualStyleNode: true, visualStyleLabel: '赛博写实', content: '赛博写实',
    });
    const scriptNode = fixtureNode('script-1', CANVAS_NODE_TYPES.batchTable, {
      displayName: '分镜脚本', visualStyle: '赛博写实', aspectRatio: '16:9',
      batchTable: buildStoryboardBatchTableData({ title: '测试分镜', rows }),
    });
    const organizerNode = fixtureNode('org-1', CANVAS_NODE_TYPES.group, {
      label: '资产整理', displayName: '资产整理', containerKind: 'asset-organizer', sourceScriptNodeId: scriptNode.id,
    });
    const roleGroup = fixtureNode('cg-1', CANVAS_NODE_TYPES.group, { label: '林雾', displayName: '林雾', containerKind: 'character-group' }, { parentId: organizerNode.id });
    const roleImg = fixtureNode('cg-1-img', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '林雾 · 形象', containerSlot: 'image', assetType: 'character', prompt: '林雾四视图',
    }, { parentId: roleGroup.id });
    const sceneImg = fixtureNode('scene-1', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '雨夜茶馆', assetType: 'scene', prompt: '无人空镜',
    }, { parentId: organizerNode.id });
    const narrator = fixtureNode('narrator', CANVAS_NODE_TYPES.group, { label: '旁白', displayName: '旁白', containerKind: 'character-group', voiceOnly: true }, { parentId: organizerNode.id });
    const unusedImage = fixtureNode('narrator-image', CANVAS_NODE_TYPES.imageEdit, { containerSlot: 'image', assetType: 'character', prompt: '' }, { parentId: narrator.id });
    const voice = fixtureNode('narrator-voice', CANVAS_NODE_TYPES.aiAudio, { containerSlot: 'voice', audioUrl: '/kept.wav' }, { parentId: narrator.id });
    useCanvasStore.setState({
      nodes: [styleNode, scriptNode, organizerNode, roleGroup, roleImg, sceneImg, narrator, unusedImage, voice],
      edges: [
        { id: 'e-style', source: styleNode.id, target: scriptNode.id },
        { id: 'e-org', source: scriptNode.id, target: organizerNode.id },
      ],
      revision: 1,
    });

    await expect(runCreateStoryboardGroup(organizerNode.id)).rejects.toThrow('请先完成以下资产');
    useCanvasStore.getState().updateNodeData(roleImg.id, { imageUrl: '/reference/role.png', qaFaceCheckedSource: '/reference/old.png', detectedFaceCount: 1 });
    useCanvasStore.getState().updateNodeData(sceneImg.id, { imageUrl: '/reference/location.png' });
    await expect(runCreateStoryboardGroup(organizerNode.id)).rejects.toThrow('当前图片尚无质检结果');
    useCanvasStore.getState().updateNodeData(roleImg.id, { qaFaceCheckedSource: '/reference/role.png' });
    await expect(runCreateStoryboardGroup(organizerNode.id)).rejects.toThrow('画布助手');
    expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    useCanvasStore.getState().updateNodeData(roleImg.id, { qaFaceCheckedSource: '/reference/old.png' });
    const review = vi.spyOn(assetVisualReview, 'requireAssetVisualReview').mockResolvedValue('reviewed-v1');
    onTestFinished(() => review.mockRestore());
    const textCalls = configureTestModel().mockResolvedValueOnce({ raw: null, text: JSON.stringify({
      shots: [1, 2, 3, 4].map((shotNumber) => ({ shotNumber, videoPrompt: `镜头 ${shotNumber} 动作`, usedAssets: ['旁白'] })),
    }) });
    const desktop = vi.mocked(tauri.isTauri).mockReturnValue(true);
    let finish: (output: faceDetection.FaceDetectionOutput) => void = () => {};
    const detector = vi.mocked(faceDetection.detectImageFacesNative).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const waiting = runCreateStoryboardGroup(organizerNode.id);
    const reopenedCheck = checkPublishedAssetFaces(roleImg.id, '/reference/role.png');
    try {
      expect(detector).toHaveBeenCalledTimes(1);
      expect(textCalls).not.toHaveBeenCalled();
    } finally {
      desktop.mockRestore(); detector.mockRestore();
      finish({ imageWidth: 10, imageHeight: 10, faces: [
        { id: 'fixture-face', x: 2, y: 2, width: 2, height: 4, normX: .2, normY: .2, normW: .2, normH: .4, confidence: 1 },
      ] });
    }
    const [sbGroupId] = await Promise.all([waiting, reopenedCheck]);
    expect(await runCreateStoryboardGroup(organizerNode.id)).toBe(sbGroupId);
    expect(textCalls).toHaveBeenCalledTimes(1);
    await expect(addNodesToFilmPreview([sbGroupId])).rejects.toThrow('请先完成全部分镜视频');
    expect(useCanvasStore.getState().nodes.some(n => n.data.filmPreview)).toBe(false);
    const latest = useCanvasStore.getState();
    const shots = latest.nodes.filter((n) => n.parentId === sbGroupId);
    expect(shots).toHaveLength(4);
    expect(new Set(shots.map((s) => s.position.x)).size).toBe(2);
    expect(new Set(shots.map((s) => s.position.y)).size).toBe(2);
    const styleEdgesToShots = latest.edges.filter((e) => e.source === styleNode.id && shots.some((s) => s.id === e.target));
    expect(styleEdgesToShots).toHaveLength(0);
    expect(String(shots[0].data.prompt)).toContain('赛博写实风格');
    expect(latest.edges.some(edge => edge.source === voice.id && edge.target === shots[0].id)).toBe(true);
    expect(latest.edges.some(edge => edge.source === unusedImage.id)).toBe(false);

    const graph = useCanvasStore.getState();
    graph.updateNodeData(shots[0].id, { videoUrl: '/kept.mp4' });
    const manualEdge = { id: 'user-connection', source: styleNode.id, target: shots[0].id };
    useCanvasStore.setState({ edges: [...graph.edges, manualEdge] });
    review.mockResolvedValueOnce('reviewed-v2').mockResolvedValueOnce('changed-during-generation');
    const revised = { raw: null, text: JSON.stringify({
      shots: [1, 2, 3, 4].map(shotNumber => ({ shotNumber, videoPrompt: `复核后的镜头 ${shotNumber}` })),
    }) };
    textCalls.mockResolvedValue(revised);
    await expect(runCreateStoryboardGroup(organizerNode.id)).rejects.toThrow('生成期间资产原图已更换');
    expect(useCanvasStore.getState().nodes.find(node => node.id === shots[0].id)?.data.prompt).toBe(shots[0].data.prompt);
    review.mockResolvedValue('reviewed-v2');
    expect(await runCreateStoryboardGroup(organizerNode.id)).toBe(sbGroupId);
    expect(useCanvasStore.getState().nodes.filter(node => node.parentId === sbGroupId).map(node => node.id)).toEqual(shots.map(node => node.id));
    expect(useCanvasStore.getState().nodes.find(node => node.id === shots[0].id)?.data).toMatchObject({ prompt: expect.stringContaining('复核后的镜头 1'), videoUrl: '/kept.mp4' });
    expect(useCanvasStore.getState().edges).toContainEqual(manualEdge);
    graph.updateNodeData(shots[0].id, { prompt: '用户手改' });
    review.mockResolvedValue('reviewed-v3');
    await expect(runCreateStoryboardGroup(organizerNode.id)).rejects.toThrow('分镜 1');
    expect(useCanvasStore.getState().nodes.find(node => node.id === shots[0].id)?.data.prompt).toBe('用户手改');
    expect(textCalls).toHaveBeenCalledTimes(3);
  });

  it('Wave 4: MotionGraphicNodeView blocks missing-model generation and empty composition without creating nodes', async () => {
    const data = { motionGraphicMode: true, prompt: '' };
    const mgNode = fixtureNode('mg-1', CANVAS_NODE_TYPES.aiVideo, data);
    useCanvasStore.setState({ nodes: [mgNode], edges: [] });

    const view = renderFlow(<MotionGraphicNodeView id={mgNode.id} data={data} selected />);
    expect(screen.getByTestId('motion-model-selector')).toBeTruthy();
    expect(screen.getByTestId('motion-ratio-duration-trigger')).toBeTruthy();
    expect(screen.getByTestId('open-motion-style-presets')).toBeTruthy();
    fireEvent.click(screen.getByTestId('open-motion-style-presets'));
    const materials = within(screen.getByTestId('motion-style-presets-popover'));
    expect(materials.getAllByRole('button')).toHaveLength(16);
    expect(materials.getAllByRole('img').slice(0, 3).map(img => img.getAttribute('alt')))
      .toEqual(['逐帧手绘 / 线条沸腾', '等轴 2.5D', '扁平矢量']);
    await act(() => useMaterialLibraryStore.getState().initialize());
    const styleId = 'builtin:style:mg-flat-vector';
    try {
      act(() => useMaterialLibraryStore.getState().update(styleId, { name: '正在编辑的画风', prompt: '新提示', previewAsset: '/updated-mg.webp' }));
      expect(materials.getByRole('img', { name: '正在编辑的画风' }).getAttribute('src')).toBe('/updated-mg.webp');
      fireEvent.click(materials.getByRole('button', { name: /正在编辑的画风/ }));
      expect(useCanvasStore.getState().nodes[0].data.motionStylePreset).toBe(styleId);
    } finally { act(() => useMaterialLibraryStore.getState().resetBuiltIn(styleId)); }

    clickButton(/生成图表动效/);
    expect(useCanvasStore.getState().nodes).toHaveLength(1);

    const prompt = screen.getByPlaceholderText('输入你的生成要求');
    fireEvent.change(prompt, { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: '生成动画动效' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(prompt, { key: 'Enter', ctrlKey: true });
    expect(screen.getByRole('alert').textContent).toContain('请先输入动画动效生成要求');
    fireEvent.change(prompt, { target: { value: '让标题淡入' } });
    clickButton('生成动画动效');
    expect(screen.getByRole('alert').textContent).toContain('请先在设置中配置并选择可用的生成模型');
    const sources = [
      fixtureNode('music', CANVAS_NODE_TYPES.audio, { displayName: '配乐', audioUrl: '/music.wav' }),
      fixtureNode('notes', CANVAS_NODE_TYPES.textAnnotation, { displayName: '季度数据', content: '第二季度' }),
    ];
    act(() => useCanvasStore.setState({
      nodes: [mgNode, ...sources], edges: sources.map(ref => ({ id: ref.id, source: ref.id, target: mgNode.id })),
    }));
    for (const label of ['配乐', '季度数据']) expect(screen.getByRole('img', { name: label })).toBeTruthy();
    expect(screen.getByTestId('motion-graphic-ready-face')).toBeTruthy();
    view.rerender(<MotionGraphicNodeView id={mgNode.id} data={{ ...data, motionComposeBarOpen: true }} selected />);
    clickButton('确认合成');
    expect(await screen.findByText(/请先生成动效并设置有效/)).toBeTruthy();
    expect(useCanvasStore.getState().nodes).toHaveLength(3);
  });

  it('reports the motion provider error and discards output for an edited request', async () => {
    configureTestModel();
    const data = { motionGraphicMode: true, prompt: '开始' };
    const node = fixtureNode('motion', CANVAS_NODE_TYPES.aiVideo, data);
    useCanvasStore.setState({ nodes: [node], edges: [] });
    const skill = vi.spyOn(nodeSkills, 'runNodeMotionGraphicSkill');
    try {
      skill.mockRejectedValueOnce('502 ECONNREFUSED').mockImplementationOnce(async () => {
        useCanvasStore.getState().updateNodeData(node.id, { prompt: '新内容' });
        return '<html>过期结果</html>';
      });
      renderFlow(<MotionGraphicNodeView id={node.id} data={data} selected />);
      clickButton('生成动画动效');
      expect((await screen.findByRole('alert')).textContent).toContain('ECONNREFUSED');
      clickButton('生成动画动效');
      expect(await screen.findByText('节点内容已改变，请重新生成动效。')).toBeTruthy();
      expect(useCanvasStore.getState().nodes[0].data.motionGeneratedHtml).toBeUndefined();
    } finally { skill.mockRestore(); }
  });

  it('Wave 4: StoryboardScript preset capsules never auto-create fake 简宁/陆沉 nodes, and selecting visualStyle syncs an independent upstream 画风节点', async () => {
    const scriptNode = fixtureNode('script-capsule-1', CANVAS_NODE_TYPES.batchTable, { displayName: '分镜脚本' } as CanvasNode['data'], { position: { x: 400, y: 300 } });
    useCanvasStore.setState({ nodes: [scriptNode], edges: [], selectedNodeId: 'script-capsule-1', revision: 1 });

    renderFlow(
      <BatchTableNode {...flowNodeProps} id="script-capsule-1" type={CANVAS_NODE_TYPES.batchTable} data={scriptNode.data as never} positionAbsoluteX={400} positionAbsoluteY={300} />,
    );

    clickButton(/角色生成分镜脚本/);
    const graph = useCanvasStore.getState();
    expect(graph.nodes).toHaveLength(2);
    const text = graph.nodes.find(n => n.id !== scriptNode.id)!;
    expect(text).toMatchObject({ type: CANVAS_NODE_TYPES.textAnnotation, data: { content: '' } });
    expect(text.position.x).toBeLessThan(scriptNode.position.x);
    expect(graph.selectedNodeId).toBe(text.id);
    expect(text.selected).toBe(true);
    expect(graph.edges).toMatchObject([{ source: text.id, target: scriptNode.id }]);
    expect(graph.nodes[0].data.scriptEntryMode).toBe('from-character');
    expect(submitCustomChatCompletion).not.toHaveBeenCalled();

    const styleNodeId = syncStoryboardVisualStyleNode('script-capsule-1', '现代写实', '照片级现代都市电影写实画风');
    expect(styleNodeId).toBeTruthy();
    const afterStyle = useCanvasStore.getState();
    const styleNode = afterStyle.nodes.find((n) => n.id === styleNodeId)!;
    expect(styleNode.type).toBe(CANVAS_NODE_TYPES.textAnnotation);
    expect(styleNode.position).toEqual({ x: 400, y: 80 });
    expect(styleNode.data).toMatchObject({
      annotationKind: 'style',
      displayName: '画风 · 现代写实',
      content: '照片级现代都市电影写实画风',
    });
    expect(afterStyle.edges.some((e) => e.source === styleNodeId && e.target === 'script-capsule-1')).toBe(true);
    const materialId = 'builtin:style:modern-realistic';
    const library = useMaterialLibraryStore.getState();
    await act(() => library.initialize());
    try {
      syncStoryboardVisualStyleNode(scriptNode.id, '现代写实', undefined, materialId);
      act(() => library.update(materialId, { prompt: '资料库新正文' }));
      const bound = useCanvasStore.getState().nodes.find(n => n.id === styleNodeId)!;
      expect(extractStyleNodeInfo(bound).stylePrompt).toBe('资料库新正文');
      useCanvasStore.getState().updateNodeData(bound.id, { content: '项目手改' });
      expect(collectInputReferences(scriptNode.id, useCanvasStore.getState().nodes, afterStyle.edges).find(ref => ref.sourceNodeId === styleNodeId)?.content).toBe('项目手改');
    } finally { act(() => library.resetBuiltIn(materialId)); }
  });

  it('requires separate storyboard and asset confirmation, reuses the same nodes, and preserves dialogue and style', async () => {
    const visualStyle = '新国风水墨';
    const styleNode = fixtureNode('style-up-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: `画风 · ${visualStyle}`, annotationKind: 'style', visualStyleLabel: visualStyle, content: `${visualStyle}留白晕染质感`,
    }, { position: { x: 40, y: -180 } });
    const textNode = fixtureNode('txt-script-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: '短片剧本',
      content: '人物：林雾、沈川。场景：雨夜旧茶馆。第一场：林雾推开旧茶馆木门。第二场：沈川坐在窗边轻敲茶盏。',
    }, { position: { x: 40, y: 40 } });
    useCanvasStore.setState({
      nodes: [styleNode, textNode],
      edges: [{ id: 'e-st-txt', source: styleNode.id, target: textNode.id }],
    });

    for (const _ of [1, 2]) await expect(runScriptToStoryboard(textNode.id)).rejects.toThrow();
    const pending = useCanvasStore.getState().nodes.filter(n => n.type === CANVAS_NODE_TYPES.batchTable);
    expect(pending).toHaveLength(1);
    expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    const textCalls = configureTestModel()
      .mockResolvedValueOnce({ raw: null, text: '控制夹具：格式不符合要求' })
      .mockResolvedValueOnce({ raw: null, text: JSON.stringify({ rows: [{ shotNumber: 1, plotDescription: '雨夜旧茶馆，林雾推门。' }] }) })
      .mockResolvedValueOnce({ raw: null, text: JSON.stringify({
        characters: ['林雾', '沈川'].map((name) => ({ name, description: '访客', sampleDialogue: '你好。' })),
        scenes: [{ name: '雨夜旧茶馆', prompt: '无人雨夜茶馆' }],
      }) });
    const storyboardId = await runScriptToStoryboard(textNode.id);
    expect(storyboardId).toBe(pending[0].id);
    expect(useCanvasStore.getState().nodes.some(n => n.data.containerKind === 'asset-organizer')).toBe(false);
    expect(useCanvasStore.getState().nodes.find(n => n.id === storyboardId)?.data.storyboardRepairUsed).toBe(true);
    expect(textCalls).toHaveBeenCalledTimes(2);
    const organizing = confirmAssetOrganize(storyboardId)!;
    expect(runCanvasAssetOrganize(storyboardId, { refresh: true })).toBe(organizing);
    expect(confirmAssetOrganize(storyboardId)).toBeUndefined();
    await expect(runCanvasAssetOrganize(storyboardId)).rejects.toThrow('不同');
    const organizerId = await organizing;
    const saved = useCanvasStore.getState();
    saved.setCanvasData(structuredClone(saved.nodes), structuredClone(saved.edges));
    expect(useCanvasStore.getState().edges).toContainEqual(expect.objectContaining({ source: storyboardId, target: organizerId }));
    expect(await runCanvasAssetOrganize(storyboardId)).toBe(organizerId);
    expect(textCalls).toHaveBeenCalledTimes(3);
    const { nodes } = useCanvasStore.getState();
    expect(nodes).toContainEqual(expect.objectContaining({ id: storyboardId, type: CANVAS_NODE_TYPES.batchTable }));
    expect(nodes.find(n => n.id === organizerId)?.data.visualStyle).toBe(visualStyle);
    const voiceNodes = nodes.filter(n => n.type === CANVAS_NODE_TYPES.aiAudio);
    expect(voiceNodes.length).toBeGreaterThanOrEqual(2);
    expect(voiceNodes[0].data).toMatchObject({
      subType: 'tts',
      audioComposerMode: 'tts',
    });
    expect(String(voiceNodes[0].data.prompt)).not.toContain('台词：');
    expect(typeof voiceNodes[0].data.voiceTimbreDescription).toBe('string');
  });

  it('reports a failed asset confirmation once and isolates a new project using the same node ID', async () => {
    const priorProject = useProjectStore.getState().currentProjectId;
    const source = fixtureNode('same-script', CANVAS_NODE_TYPES.textAnnotation, { content: '' });
    const confirm = () => confirmAssetOrganize(source.id);
    const report = vi.fn();
    try {
      useCanvasStore.setState({ nodes: [source] });
      useProjectStore.setState({ currentProjectId: 'first' });
      const original = confirm()!;
      useProjectStore.setState({ currentProjectId: 'second' });
      const reportFailure = () => confirm()?.catch(report);
      const current = reportFailure();
      expect(reportFailure()).toBeUndefined();
      await expect(original).rejects.toThrow('原节点已离开');
      await current;
      expect(report).toHaveBeenCalledTimes(1);
      expect(report.mock.calls[0][0].message).toContain('请先输入剧本');
      await expect(confirm()).rejects.toThrow('请先输入剧本');
      expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    } finally { useProjectStore.setState({ currentProjectId: priorProject }); }
  });

  it('Wave 4: CharacterGroup slots render real-time generating overlays and UltraFace QA warning badge, and empty model configs produce no fake models', () => {
    expect(DEFAULT_TEXT_MODEL).toBe('');
    expect(
      buildVideoModelCatalog([
        { id: 'p1', label: 'EmptyVideo', baseUrl: 'https://api.test', apiKey: 'k', models: [], mediaTypes: ['video'] } as never,
      ]),
    ).toEqual([]);
    expect(
      buildImageModelCatalog({
        customProviders: [
          { id: 'p2', label: 'EmptyImg', baseUrl: 'https://api.test', apiKey: 'k', models: [], mediaTypes: ['image'] } as never,
        ],
      }),
    ).toEqual([]);

    const groupNode = fixtureNode('cg-live', CANVAS_NODE_TYPES.group, { label: '林雾', displayName: '林雾', containerKind: 'character-group' });
    const descNode = fixtureNode('cg-live-desc', CANVAS_NODE_TYPES.textAnnotation, { content: '青年侠客', containerSlot: 'description' }, { parentId: 'cg-live', position: { x: 12, y: 36 } });
    const imgNode = fixtureNode('cg-live-img', CANVAS_NODE_TYPES.imageEdit, {
      imageUrl: null,
      aspectRatio: '16:9',
      prompt: '',
      isGenerating: true,
      generationStartedAt: Date.now() - 3000,
      containerSlot: 'image',
      assetType: 'character',
    }, { parentId: 'cg-live', position: { x: 12, y: 140 } });
    const voiceNode = fixtureNode('cg-live-voice', CANVAS_NODE_TYPES.aiAudio, {
      prompt: '',
      isGenerating: true,
      generationStartedAt: Date.now() - 2000,
      containerSlot: 'voice',
    }, { parentId: 'cg-live', position: { x: 12, y: 280 } });
    useCanvasStore.setState({ nodes: [groupNode, descNode, imgNode, voiceNode], edges: [] });

    const characterView = () => (
      <CharacterGroupNode id="cg-live" data={groupNode.data as GroupNodeData} selected />
    );
    const { rerender } = renderFlow(characterView());
    expect(screen.getByTestId('character-image-generating').textContent).toContain('角色四视图生成中...');
    expect(screen.getByTestId('character-voice-generating').textContent).toContain('角色音色合成中...');

    useCanvasStore.setState({
      nodes: [
        groupNode,
        descNode,
        {
          ...imgNode,
          data: {
            imageUrl: '/linwu.png',
            aspectRatio: '16:9',
            prompt: '',
            isGenerating: false,
            containerSlot: 'image',
            assetType: 'character',
            detectedFaceCount: 0,
            qaFaceIssue: '未检测到清晰人脸，建议重抽',
          },
        },
        { ...voiceNode, data: { prompt: '', isGenerating: false, containerSlot: 'voice' } },
      ],
    });
    rerender(characterView());
    expect(screen.getByTestId('character-image-qa-face-badge').textContent).toContain('未检测到清晰人脸');
  });

  it('Wave 4 UltraFace Action Points: subtitle face avoidance, 9:16 face-centered auto-reframe, and QualityGate / QA findings', async () => {
    // 1. Subtitle face-safe placement
    expect(resolveFaceSafeSubtitlePlacement('bottom', [{ normY: 0.70, normH: 0.15 }]).css).toEqual({ bottom: '2%' });
    expect(resolveFaceSafeSubtitlePlacement('bottom', [{ normY: 0.75, normH: 0.20 }]).css).toEqual({ top: '6%' });
    expect(resolveFaceSafeSubtitlePlacement('bottom', [{ normY: 0.75, normH: 0.20 }], false).css).toEqual({ bottom: '8%' });
    expect(resolveFaceSafeSubtitlePlacement('bottom', [{ normY: 0.20, normH: 0.25 }]).css).toEqual({ bottom: '8%' });

    const project = createEmptyClipProject('proj-uf');
    project.mediaLibrary.items.push(
      { id: 'm-1', url: '/shot.png', kind: 'image', title: 'Shot 1', width: 1920, height: 1080 },
      { id: 'overlay', url: '/overlay.png', kind: 'image', title: 'Overlay', width: 320, height: 320 },
    );
    project.timeline.tracks[0].clips.push({ id: 'c-1', mediaId: 'm-1', start: 0, duration: 5 });
    project.timeline.tracks.push({
      id: SUBTITLE_TRACK_ID,
      kind: 'subtitle',
      clips: [{ id: 'sub-1', mediaId: 'm-1', start: 0, duration: 5, subtitleText: '测试防遮脸字幕' }],
    }, { id: 'track-overlay', kind: 'video', clips: [{ id: 'c-2', mediaId: 'overlay', start: 0.5, duration: 1 }] });

    render(
      <ClipCompositePreviewStage
        project={project}
        playheadSec={1}
        isPlaying={false}
        aspectRatio="16:9"
        selectedClipIds={[]}
        selectedCreationId={null}
        avoidFaces={[{ id: 'f1', x: 100, y: 800, width: 120, height: 150, normX: 0.4, normY: 0.78, normW: 0.2, normH: 0.18, confidence: 0.96 }]}
      />,
    );
    const stageSub = screen.getByTestId('clip-stage-subtitle');
    expect(screen.getAllByRole('img').map(image => image.getAttribute('alt'))).toEqual(['Shot 1', 'Overlay']);
    expect(stageSub.getAttribute('data-subtitle-placement')).toBe('top');
    expect(stageSub.style.top).toBe('6%');

    // 2. 9:16 Face-centered auto-reframe
    const left = { normX: 0, normY: 0.2, normW: 0.1, normH: 0.3, confidence: 0.95 };
    const tf = computeFaceCenteredReframeTransform([left], undefined, 1920, 1080);
    expect(tf.x).toBeCloseTo((1920 * 1920 / 1080 - 1080) / 2);

    let savedProj = project;
    const host = new OscClipEditingHost({
      load: () => savedProj,
      save: (next) => { savedProj = next; },
    });
    const reframed = host.applyAction({
      type: 'auto_reframe_9_16',
      samplesByClipId: new Map([['c-1', { imageWidth: 1920, imageHeight: 1080, faces: [
        { ...left, normX: 0.9, id: 'f1', x: 1728, y: 216, width: 192, height: 324 },
      ] }]]),
    });
    expect(reframed.settings?.aspectRatio).toBe('9:16');
    expect(reframed.timeline.tracks[0].clips[0].transform).toMatchObject({ x: -tf.x, fit: 'cover' });
    host.undo();
    expect(savedProj).toEqual({ ...project, revision: savedProj.revision });

    // 3. QualityGate + CanvasQaService face issue scoring & findings
    const badCharNode = fixtureNode('char-no-face', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '林雾 · 形象',
      imageUrl: '/bad-char.png',
      aspectRatio: '16:9',
      prompt: '林雾四视图纯白背景设定图高细节',
      assetType: 'character',
      detectedFaceCount: 0,
      qaFaceIssue: '未检测到清晰人脸，建议重抽',
    });
    const badSceneNode = fixtureNode('scene-extra-person', CANVAS_NODE_TYPES.imageEdit, {
      displayName: '雨夜茶馆',
      imageUrl: '/bad-scene.png',
      aspectRatio: '16:9',
      prompt: '雨夜茶馆无人空镜设定图高细节',
      assetType: 'scene',
      tags: ['无人空镜'],
      detectedFaceCount: 2,
      qaFaceIssue: '无人空镜检测到人物穿帮',
    }, { position: { x: 400, y: 0 } });
    const gateEval = evaluateCanvasAigcQualityGate({ nodes: [badCharNode], targetNodeId: 'char-no-face' });
    expect(gateEval.passed).toBe(false);
    expect(gateEval.failingDimensions.some((d) => d.key === 'characterConsistency' || d.key === 'anatomy')).toBe(true);

    const populatedScene = { ...badSceneNode, id: 'populated-scene', data: { ...badSceneNode.data, tags: [] } };
    const qaReport = await inspectCanvasQa({ scope: 'project' }, { nodes: [badCharNode, badSceneNode, populatedScene], bibleEntries: [] });
    expect(qaReport.findings.some((f) => f.nodeId === 'char-no-face' && f.message.includes('未检测到清晰人脸'))).toBe(true);
    expect(qaReport.findings.some((f) => f.nodeId === 'scene-extra-person' && f.message.includes('人物穿帮'))).toBe(true);
    expect(qaReport.findings.some((f) => f.nodeId === populatedScene.id && f.message.includes('穿帮'))).toBe(false);
  });
});
