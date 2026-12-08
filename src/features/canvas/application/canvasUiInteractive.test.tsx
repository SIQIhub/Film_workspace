import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as nodeSkills from './nodeSkillRunner';
import { clickButton, flowNodeProps, renderFlow } from './__fixtures__/flowNodeProps';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { skillsFsDelete, skillsFsSaveFiles } from '@/commands/skillsFs';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import { CANVAS_NODE_TYPES, type CanvasNode, type GroupNodeData } from '@/features/canvas/domain/canvasNodes';
import { CharacterGroupNode } from '@/features/canvas/nodes/CharacterGroupNode';
import { GroupNode } from '@/features/canvas/nodes/GroupNode';
import { TextAnnotationNode } from '@/features/canvas/nodes/TextAnnotationNode';
import { resolveTextNodePresets } from './prompts/productionPrompts';
import { canvasNodeFactory } from './canvasServices';
import { AiVideoNode, MOTION_GRAPHIC_STYLES, MOTION_QUICK_ENTRIES } from '@/features/canvas/nodes/AiVideoNode';
import { SCRIPT_VISUAL_STYLES, STORYBOARD_QUICK_ENTRIES } from '@/features/canvas/siqi/batch/canvas-batch-table-node';
import { BatchTableNode } from '@/features/canvas/nodes/BatchTableNode';
import { buildStoryboardBatchTableData } from '../siqi/batch/hostStoryboardImport';
import { createStoryboardRow } from '../siqi/batch/storyboard-model';
import { FilmPreviewInlineTimelineBar, InlineMediaPostEditBars } from '@/features/canvas/overlays/InlineMediaPostEditBars';
import {
  DraftVideoSurfaceWidgets,
  InPlaceGridCropOverlay,
  InPlaceSubtitleMaskOverlay,
} from '@/features/canvas/overlays/InPlaceMediaOverlays';
import { CanvasSelectionPromptBar } from '@/features/canvas/overlays/CanvasSelectionPromptBar';
import {
  classifyNodeForPickSession,
  handleCanvasNodePickClick,
  useCanvasPickSessionStore,
} from '@/features/canvas/state/canvasPickSessionStore';
import { CanvasPromptOptimizerDrawer } from '@/features/canvas/siqi/canvas-prompt-optimizer-drawer';
import { optimizeAudioPromptText, TtsVoiceLibraryModal, AudioModelControls } from '@/features/canvas/composer/AudioParams';
import { collectInputReferences } from '@/features/canvas/application/graphReferenceResolver';
import { collectUpstreamScriptContext, sanitizeWebLinkUrl } from '@/features/canvas/application/canvasProductionWorkflows';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { useCanvasStore } from '@/stores/canvasStore';

vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));
vi.mock('@/features/channels/application/channelCatalog', async (importOriginal) => {
  const providers = [{
    id: 'fixture', label: 'Fixture', mediaType: 'chat', baseUrl: 'https://model.test',
    apiKey: '', apiStyle: 'openai-compatible', models: ['local-text'], supportsWebSearch: false,
    extraParams: { allowNoApiKey: true },
  }];
  return { ...await importOriginal<typeof import('@/features/channels/application/channelCatalog')>(),
    getChannelCatalogProviders: () => providers, useChannelCatalogProviders: () => providers };
});

function mkNode(id: string, type: CanvasNode['type'], data: Record<string, unknown>, parentId?: string): CanvasNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: data as CanvasNode['data'],
    ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  };
}

function storyboardView(node: CanvasNode) {
  return <BatchTableNode {...flowNodeProps} id={node.id} type={CANVAS_NODE_TYPES.batchTable} data={node.data as never} />;
}

async function selectSkillInDialog(name: string, dialog: string) {
  const card = (await screen.findByText(name)).closest('article')!;
  fireEvent.click(within(card).getByRole('button', { name: '选择' }));
  fireEvent.keyDown(screen.getByRole('dialog', { name: dialog }), { key: 'Escape' });
}

describe('Studio Alignment DOM Interactive Verification', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(submitCustomChatCompletion).mockReset();
    vi.unstubAllGlobals();
  });

  it.each(['image', 'video'] as const)('chooses an installed skill inside explicit %s polish and only submits on send', async (mode) => {
    const Observer = class { observe() {} unobserve() {} disconnect() {} };
    vi.stubGlobal('ResizeObserver', Observer);
    vi.stubGlobal('IntersectionObserver', Observer);
    const node = mkNode(`polish-${mode}`, mode === 'video' ? CANVAS_NODE_TYPES.aiVideo : CANVAS_NODE_TYPES.imageEdit, { promptOptimizerModel: 'custom:fixture:local-text' });
    useCanvasStore.setState({ nodes: [node] });
    const skillId = `manual-${mode}-polish-test`;
    await skillsFsSaveFiles(skillId, [{ op: 'write', path: 'SKILL.md', content: '---\nname: 润色技能测试\n---\n镜头靠近窗户。' }]);
    const completion = vi.mocked(submitCustomChatCompletion).mockResolvedValue({ raw: null, text: '{"optimizedPrompt":"夜色中缓慢推进"}' });
    try {
      render(<CanvasPromptOptimizerDrawer nodeId={node.id} open prompt="夜色中靠近窗户" generationMode={mode}
        references={[]} onClose={() => {}} onApply={() => {}}><button type="button">节点</button></CanvasPromptOptimizerDrawer>);
      fireEvent.click(await screen.findByRole('button', { name: '选择本次技能' }));
      await selectSkillInDialog('润色技能测试', '选择本次润色技能');
      expect(completion).not.toHaveBeenCalled();
      clickButton('发送优化请求');
      await waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(completion.mock.lastCall?.[1])).toContain('镜头靠近窗户。');
      expect(JSON.stringify(completion.mock.lastCall?.[1])).not.toMatch(/多模态视频生成与续接|位图生成与保真编辑/);
      await screen.findByRole('button', { name: '选择本次技能' });
    } finally {
      await skillsFsDelete(skillId);
    }
  });

  beforeEach(() => {
    useCanvasPickSessionStore.getState().exitSession(true);
    useCanvasPickSessionStore.getState().closeReplaceMenu();
    useCanvasPickSessionStore.getState().clearToast();
    useCanvasStore.setState({
      nodes: [],
      edges: [],
      selectedNodeId: null,
      revision: 0,
      history: { past: [], future: [] },
    });
  });

  it('shows the redacted native text error and keeps a newer draft when the prior reply arrives', async () => {
    const node = mkNode('text-retry', CANVAS_NODE_TYPES.textAnnotation, { content: '原稿' });
    useCanvasStore.setState({ nodes: [node] });
    const skill = vi.spyOn(nodeSkills, 'runNodeTextSkill').mockRejectedValueOnce('502 ECONNREFUSED api_key=privatevalue');
    try {
      renderFlow(<TextAnnotationNode {...flowNodeProps} id={node.id} type={node.type} data={node.data as never} />);
      const prompt = screen.getByPlaceholderText('输入你的生成要求');
      const send = screen.getByRole('button', { name: '发送文本生成请求' });
      fireEvent.change(prompt, { target: { value: '改写' } });
      fireEvent.click(send);
      const error = await screen.findByText(/502 ECONNREFUSED/);
      expect(error.textContent).not.toContain('privatevalue');
      let finish!: (value: string) => void;
      skill.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      fireEvent.click(send);
      fireEvent.change(prompt, { target: { value: '新任务' } });
      finish('旧回复');
      await screen.findByText('输入或原节点已改变，已保留当前内容');
      expect(useCanvasStore.getState().nodes[0].data.content).toBe('原稿');
    } finally { skill.mockRestore(); }
  });

  it('interacts with CharacterGroupNode 3 slots, double-click focus, viewport global replace HUD + candidate/blocked classification, save to character library, and shared voice binding', async () => {
    const nodes: CanvasNode[] = [
      mkNode('cg-1', CANVAS_NODE_TYPES.group, { label: '简宁', displayName: '简宁', containerKind: 'character-group' }),
      mkNode('cg-1-desc', CANVAS_NODE_TYPES.textAnnotation, { content: '冷峻女侠', containerSlot: 'description' }, 'cg-1'),
      mkNode('cg-1-img', CANVAS_NODE_TYPES.imageEdit, { imageUrl: '/a.png', prompt: '四视图设定', containerSlot: 'image' }, 'cg-1'),
      mkNode('cg-1-voice', CANVAS_NODE_TYPES.audio, { audioUrl: '/a.wav', displayName: '女侠音色', containerSlot: 'voice' }, 'cg-1'),
      mkNode('cg-2', CANVAS_NODE_TYPES.group, { label: '角色B', displayName: '角色B', containerKind: 'character-group' }),
      mkNode('cg-2-img', CANVAS_NODE_TYPES.imageEdit, { imageUrl: '/b.png', containerSlot: 'image' }, 'cg-2'),
      mkNode('free-img', CANVAS_NODE_TYPES.upload, { displayName: '候选替换图', imageUrl: '/candidate.png' }),
      mkNode('free-vid', CANVAS_NODE_TYPES.video, { displayName: '无关视频', videoUrl: '/v.mp4' }),
    ];
    useCanvasStore.setState({ nodes });

    renderFlow(
      <div data-testid="viewport-host">
        <div data-testid="card-host">
          <CharacterGroupNode id="cg-1" data={nodes[0].data as GroupNodeData} selected />
        </div>
        <CanvasSelectionPromptBar />
      </div>,
    );

    expect(screen.getByText('冷峻女侠')).toBeTruthy();
    expect(screen.getByRole('button', { name: '播放音色预览' })).toBeTruthy();
    expect(screen.getByTestId('character-group-image-slot').querySelector('img')).toBeTruthy();
    expect(within(screen.getByTestId('card-host')).queryAllByText('AI 生成')).toHaveLength(0);

    // Double-click image slot selects child image node so bottom NodeComposer opens
    fireEvent.doubleClick(screen.getByTestId('character-group-image-slot'));
    expect(useCanvasStore.getState().selectedNodeId).toBe('cg-1-img');

    // Double-click voice slot selects child voice node
    fireEvent.doubleClick(screen.getByTestId('character-group-voice-slot'));
    expect(useCanvasStore.getState().selectedNodeId).toBe('cg-1-voice');

    // Save character card to character library
    clickButton('角色卡保存到角色库');
    expect(await screen.findByTestId('character-library-saved-badge')).toBeTruthy();
    const saved = useCharacterLibraryStore.getState().characters.find(character => character.description === '冷峻女侠')!;
    const card = mkNode('reference', CANVAS_NODE_TYPES.textAnnotation, { variant: 'character', characterId: saved.id, content: '' });
    expect(collectUpstreamScriptContext('script', [card], [{ id: 'edge', source: card.id, target: 'script' }]).characters)
      .toEqual([{ name: saved.name, description: expect.stringContaining('冷峻女侠') }]);

    // Cross-group shared voice binding
    clickButton(/关联形象/);
    const targetBtn = screen.getByText('角色B').closest('button')!;
    fireEvent.click(targetBtn);

    const updatedBImg = useCanvasStore.getState().nodes.find((n) => n.id === 'cg-2-img');
    expect(updatedBImg?.data.voiceAssociationSourceId).toBe('cg-1-voice');

    // Global viewport replace pick mode (HUD rendered at viewport level, NOT inside character card)
    const replaceBtns = screen.getAllByRole('button', { name: '替换' });
    fireEvent.click(replaceBtns[0]);
    expect(screen.getByTestId('material-replace-source-menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '从画布选择' }));

    const hudBanner = screen.getByTestId('canvas-replace-pick-banner');
    expect(hudBanner.hasAttribute('data-canvas-selection-prompt-bar')).toBe(true);
    expect(hudBanner.textContent).toContain('从画布选择要替换的素材');
    expect(hudBanner.textContent).toContain('退出');
    expect(screen.getByTestId('card-host').contains(hudBanner)).toBe(false);

    const activeSession = useCanvasPickSessionStore.getState().session;
    const currentNodes = useCanvasStore.getState().nodes;
    expect(classifyNodeForPickSession(currentNodes, activeSession, 'cg-1')?.state).toBe('owner');
    expect(classifyNodeForPickSession(currentNodes, activeSession, 'free-img')?.state).toBe('candidate');
    expect(classifyNodeForPickSession(currentNodes, activeSession, 'free-vid')?.state).toBe('blocked');

    // Clicking a blocked node keeps pick mode active and surfaces rejection toast
    await handleCanvasNodePickClick('free-vid');
    expect(useCanvasPickSessionStore.getState().toastMessage).toBe('请选择图片素材');
    expect(useCanvasPickSessionStore.getState().session).not.toBeNull();

    // Clicking the candidate image node directly completes replacement & preserves generationHistory
    await handleCanvasNodePickClick('free-img');
    const replacedSlot = useCanvasStore.getState().nodes.find((n) => n.id === 'cg-1-img');
    expect(replacedSlot?.data.imageUrl).toBe('/candidate.png');
    const history = (replacedSlot?.data as { generationHistory?: Array<{ url?: string }> }).generationHistory ?? [];
    expect(history.some((h) => h.url === '/a.png')).toBe(true);
  });

  it('renders AssetOrganizer prompt-ready status, batch progress, associative badges, and StoryboardGroup placeholder shots & reordering', () => {
    const nodes: CanvasNode[] = [
      mkNode('org-1', CANVAS_NODE_TYPES.group, {
        label: '资产整理',
        containerKind: 'asset-organizer',
        batchGenerationOverlay: true,
      }),
      mkNode('img-cand-1', CANVAS_NODE_TYPES.imageEdit, { displayName: '场景_银河系', prompt: '深空星云全景' }, 'org-1'),
      mkNode('img-cand-2', CANVAS_NODE_TYPES.imageEdit, { displayName: '场景_银河系', imageUrl: '/done.png', prompt: '深空星云特写' }, 'org-1'),
      mkNode('sub-voice', CANVAS_NODE_TYPES.audio, {
        displayName: '从属共享音色',
        sourceReferenceAudioId: 'master-voice',
      }, 'org-1'),
      mkNode('sb-1', CANVAS_NODE_TYPES.group, {
        label: '分镜组',
        containerKind: 'storyboard-group',
        storyboardSort: true,
      }),
      mkNode('shot-1', CANVAS_NODE_TYPES.aiVideo, { displayName: '镜头一' }, 'sb-1'),
      mkNode('shot-2', CANVAS_NODE_TYPES.aiVideo, { displayName: '镜头二' }, 'sb-1'),
    ];
    useCanvasStore.setState({ nodes });

    const { unmount } = renderFlow(
      <GroupNode {...flowNodeProps} id="org-1" type={CANVAS_NODE_TYPES.group} data={nodes[0].data as GroupNodeData} />,
    );

    expect(screen.getByTestId('container-batch-progress-badge').textContent).toContain('已结束 1/2 · 1 个等待生成');
    expect(screen.getByTestId('container-associative-ref-badge').textContent).toContain('自动关联引用 · 1');
    unmount();

    renderFlow(
      <GroupNode {...flowNodeProps} id="sb-1" type={CANVAS_NODE_TYPES.group} data={nodes[4].data as GroupNodeData} />,
    );

    expect(screen.getByTestId('storyboard-sort-strip').textContent).toContain('镜头一');
    clickButton('镜头 1 后移');
    const reordered = useCanvasStore.getState().nodes.find((n) => n.id === 'sb-1');
    expect(reordered?.data.memberOrder).toEqual(['shot-2', 'shot-1']);
  });

  it('interacts with FilmPreviewInlineTimelineBar (empty state, connected clips, split, and delete)', () => {
    const filmNode = mkNode('film-1', CANVAS_NODE_TYPES.video, {
      displayName: '成片预览',
      filmPreview: true,
    });
    const clip1 = mkNode('v-1', CANVAS_NODE_TYPES.video, {
      displayName: '视频节点 22.mp4',
      videoUrl: '/22.mp4',
      durationSeconds: 6,
    });
    const clip2 = mkNode('v-2', CANVAS_NODE_TYPES.video, {
      displayName: '视频节点 21.mp4',
      videoUrl: '/21.mp4',
      durationSeconds: 6,
    });

    useCanvasStore.setState({ nodes: [filmNode, clip1, clip2], edges: [] });
    const { rerender } = render(<FilmPreviewInlineTimelineBar nodeId="film-1" />);
    expect(screen.getByTestId('film-preview-timeline-bar').textContent).toContain('用连线或添加到成片加入素材');

    useCanvasStore.setState({
      nodes: [filmNode, clip1, clip2],
      edges: [
        { id: 'e-1', source: 'v-1', target: 'film-1' },
        { id: 'e-2', source: 'v-2', target: 'film-1' },
      ],
    });
    rerender(<FilmPreviewInlineTimelineBar nodeId="film-1" />);
    expect(screen.getByTestId('film-preview-timeline-clips').textContent).toContain('视频节点 22.mp4');
    expect(screen.getByTestId('film-preview-timeline-clips').textContent).toContain('视频节点 21.mp4');

    // Split active clip
    clickButton('分割片段');
    const afterSplit = useCanvasStore.getState().nodes.find((n) => n.id === 'film-1')?.data.filmTimelineSegments as unknown[];
    expect(afterSplit).toHaveLength(3);

    // Delete active clip
    clickButton('删除片段');
    const afterDelete = useCanvasStore.getState().nodes.find((n) => n.id === 'film-1')?.data.filmTimelineSegments as unknown[];
    expect(afterDelete).toHaveLength(2);
  });

  it('verifies Web Link card, Text 4 presets, MotionGraphic 15 styles + 3 quick entries, Script 10 visual styles + 3 quick entries, and Audio prompt optimizer', () => {
    expect(resolveTextNodePresets(useMaterialLibraryStore.getState().entries).map((item) => item.label)).toEqual([
      '内容解析',
      '风格提取',
      '口播稿生成',
      '剧本生成',
    ]);
    expect(MOTION_GRAPHIC_STYLES).toHaveLength(15);
    expect(MOTION_QUICK_ENTRIES.map((item) => item.label)).toEqual([
      '参考动效风格库',
      '有声Vibe知识大赏',
      '生成图表动效',
    ]);
    expect(SCRIPT_VISUAL_STYLES).toHaveLength(10);
    expect(STORYBOARD_QUICK_ENTRIES.map((item) => item.label)).toEqual([
      '剧本生成分镜脚本',
      '角色生成分镜脚本',
      '一句话生成分镜脚本',
    ]);

    const optimized = optimizeAudioPromptText('{{role:lu_chen}} 男声低沉冷峻。台词：你好');
    expect(optimized).toContain('{{role:lu_chen}}');
    expect(optimized).toContain('高保真');

    const linkNode = mkNode('link-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: '网页链接',
      annotationKind: 'link',
      linkUrl: 'https://www.baidu.com/',
      linkTitle: '百度一下，你就知道',
      content: 'https://www.baidu.com/',
    });
    useCanvasStore.setState({ nodes: [linkNode] });
    renderFlow(
      <TextAnnotationNode {...flowNodeProps} id="link-1" type={CANVAS_NODE_TYPES.textAnnotation} data={linkNode.data as never} />,
    );
    expect(screen.getByTestId('web-link-node-card').textContent).toContain('百度一下，你就知道');
    expect(screen.getByTestId('web-link-inline-url-bar')).toBeTruthy();
  });

  it('interacts with GridCrop 5x5 matrix picker, subtitle removal, speed bar, and TTS voice library modal', () => {
    const imgNode = mkNode('img-1', CANVAS_NODE_TYPES.imageEdit, {
      isGridCropMode: true,
      subtitleRemovalMode: 'smart',
      audioSpeedEditMode: true,
      audioPlaybackRate: 1.5,
    });
    useCanvasStore.setState({ nodes: [imgNode] });

    render(<InlineMediaPostEditBars node={imgNode} />);
    expect(screen.getByTestId('grid-crop-bar')).toBeTruthy();
    expect(screen.getByTestId('subtitle-removal-bar')).toBeTruthy();
    expect(screen.getByTestId('audio-speed-bar')).toBeTruthy();

    clickButton('自定义 5×5');
    const cell1 = screen.getByRole('button', { name: '1' });
    fireEvent.click(cell1);
    clickButton('确定');

    const updated = useCanvasStore.getState().nodes.find((n) => n.id === 'img-1');
    expect(updated?.data.gridCropRows).toBe(5);
    expect((updated?.data.gridCropCustomMask as boolean[])[0]).toBe(false);

    let pickedVoice = '';
    let pickedRate = 1;
    render(
      <TtsVoiceLibraryModal
        open
        value="alloy"
        voices={[
          { id: 'alloy', name: 'Alloy (Neutral)', paramKey: 'voice' },
          { id: 'nova', name: 'Nova (Warm)', paramKey: 'voice' },
        ]}
        speechRate={1}
        favorites={new Set(['alloy'])}
        onClose={() => {}}
        onPick={(id) => { pickedVoice = id; }}
        onSpeechRateChange={(r) => { pickedRate = r; }}
        onToggleFavorite={() => {}}
      />,
    );
    expect(screen.getByText('TTS 音色库')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('语速'), { target: { value: '1.25' } });
    expect(pickedRate).toBe(1.25);
    const useButtons = screen.getAllByRole('button', { name: '使用' });
    fireEvent.click(useButtons[1]);
    expect(pickedVoice).toBe('nova');
  });

  it('verifies StoryboardScriptNodeView (240x240 empty -> connected icon -> 720x480 Overview + 6-col table + {{role:id}} pills), MotionGraphic auto-node creation, File node, and In-Place Overlays', async () => {
    const scriptNode = mkNode('script-1', CANVAS_NODE_TYPES.batchTable, {
      displayName: '分镜脚本',
    });
    useCanvasStore.setState({ nodes: [scriptNode], edges: [] });

    const { rerender, unmount } = renderFlow(storyboardView(scriptNode));
    expect(screen.getByTestId('storyboard-script-quick-entries').textContent).toContain('剧本生成分镜脚本');

    const editor = screen.getByRole('textbox', { name: '分镜脚本生成提示词' }) as HTMLTextAreaElement;
    const send = screen.getByRole('button', { name: '生成分镜脚本' }) as HTMLButtonElement;
    const card = screen.getByTestId('storyboard-script-node-view').parentElement;
    expect(card).toBe(screen.getByTestId('storyboard-script-composer-anchor').parentElement);
    expect(send.disabled).toBe(true);
    clickButton('一句话生成分镜脚本');
    expect(editor).toBe(document.activeElement);
    expect(editor.value).toBe('');
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(submitCustomChatCompletion).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    fireEvent.change(editor, { target: { value: '验收用一句话原文' } });
    expect(send.disabled).toBe(false);
    clickButton('放大分镜提示词');
    const expanded = within(screen.getByRole('dialog', { name: '分镜脚本生成提示词' })).getByRole('textbox');
    fireEvent.change(expanded, { target: { value: '验收用修改原文' } });
    fireEvent.keyDown(expanded, { key: 'Escape' });
    expect(useCanvasStore.getState().nodes[0].data).toMatchObject({ scriptPrompt: '验收用修改原文', scriptEntryMode: 'one-sentence' });
    act(() => useCanvasStore.getState().updateNodeData(scriptNode.id, { isGeneratingScript: true }));
    expect(screen.getByTestId('script-generating-state')).toBeTruthy();
    expect(screen.getByTestId('storyboard-script-composer-anchor').parentElement).toBe(card);
    expect(send.disabled).toBe(true);

    // Connect an upstream text node -> switches to centered document icon state
    const textNode = mkNode('txt-1', CANVAS_NODE_TYPES.aiText, { content: '测试剧本' });
    useCanvasStore.setState({
      nodes: [textNode, scriptNode],
      edges: [{ id: 'e-t-s', source: 'txt-1', target: 'script-1' }],
    });
    rerender(storyboardView(scriptNode));
    expect(screen.getByRole('button', { name: '点击生成分镜脚本' })).toBeTruthy();

    // Generated state: 2-row #262626 Overview + 6-column table + {{role:id}} pill rendering
    const generatedScript = mkNode(scriptNode.id, CANVAS_NODE_TYPES.batchTable, {
      displayName: '分镜脚本', visualStyle: '现代都市电影感', aspectRatio: '16:9', musicStyle: '电子悬疑低频脉冲',
      batchTable: buildStoryboardBatchTableData({ title: '测试分镜', rows: [createStoryboardRow(1, {
        id: 'row-1', durationSeconds: 4, plotDescription: '{{role:陆沉}} 推门走入雨夜街角',
        lightingAndAtmosphere: '冷蓝霓虹', motion: '缓慢推镜', dialogue: '{{role:陆沉}}：“开始吧。”',
      })] }),
    });
    useCanvasStore.setState({ nodes: [generatedScript], edges: [] });
    rerender(storyboardView(generatedScript));
    expect(screen.getByText('画面风格')).toBeTruthy();
    expect(screen.queryByTestId('storyboard-script-bottom-composer')).toBeNull();
    expect(screen.getAllByText('陆沉').length).toBeGreaterThanOrEqual(1);
    await act(() => useMaterialLibraryStore.getState().initialize());
    const materials = useMaterialLibraryStore.getState().entries;
    const style = materials.find(entry => entry.id === 'builtin:style:modern-realistic')!;
    fireEvent.click(screen.getByTestId('open-visual-style-presets'));
    try {
      act(() => useMaterialLibraryStore.setState({ entries: [{ ...style, previewAsset: undefined, previewVideoAsset: '/style-preview.mp4' }] }));
      const picker = screen.getByTestId('script-style-preset-popover');
      expect(picker.querySelector('video')?.getAttribute('src')).toBe('/style-preview.mp4');
      act(() => useMaterialLibraryStore.setState({ entries: [{ ...style, enabled: false }] }));
      expect(within(picker).queryByRole('button', { name: /现代写实/ })).toBeNull();
    } finally { act(() => useMaterialLibraryStore.setState({ entries: materials })); }
    unmount();

    // MotionGraphic "生成图表动效" switches the style and focuses the prompt. It does not insert sample copy or extra nodes.
    const mgNode = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, { x: 0, y: 0 }, {
      displayName: '动画动效',
      motionGraphicMode: true,
    });
    expect(mgNode.style).toMatchObject({ width: 360, height: 360 });
    expect(canvasNodeFactory.createNode(CANVAS_NODE_TYPES.aiVideo, mgNode.position).style).toMatchObject({ width: 560, height: 315 });
    useCanvasStore.setState({ nodes: [mgNode], edges: [] });
    const mgView = renderFlow(
      <AiVideoNode {...flowNodeProps} id={mgNode.id} type={mgNode.type} data={mgNode.data as never} />,
    );
    const frame = mgView.container.querySelector<HTMLElement>('.node-frame')!;
    expect([frame.style.width, frame.style.height]).toEqual(['360px', '360px']);
    clickButton(/生成图表动效/);
    expect(useCanvasStore.getState().nodes).toHaveLength(1);
    expect(useCanvasStore.getState().nodes[0].data.motionStylePreset).toBe('赛博 HUD / FUI');
    expect(useCanvasStore.getState().nodes[0].data.motionGraphicPresetId).toBe('chart-animation');
    expect(useCanvasStore.getState().nodes[0].data.prompt ?? '').toBe('');
    act(() => useCanvasStore.setState({ nodes: [{ ...mgNode, style: { width: 490, height: 275 } }] }));
    expect([frame.style.width, frame.style.height]).toEqual(['490px', '275px']);
    mgView.unmount();

    // Unified Text node (imported local document + style tag) + Empty Link node + In-Place Overlays
    const docTextNode = mkNode('doc-text-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: '项目大纲',
      sourceFileName: '项目大纲.pdf',
      annotationKind: 'style',
      content: '第一幕：雨夜重逢\n\n第二幕：真相浮出水面',
    });
    const emptyLinkNode = mkNode('link-empty-1', CANVAS_NODE_TYPES.textAnnotation, {
      displayName: '网页链接',
      annotationKind: 'link',
      content: '',
      linkUrl: '',
    });
    const imgCropNode = mkNode('img-crop', CANVAS_NODE_TYPES.imageEdit, {
      isGridCropMode: true,
      gridCropRows: 2,
      gridCropCols: 2,
      imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });
    const vidMaskNode = mkNode('vid-mask', CANVAS_NODE_TYPES.video, {
      subtitleRemovalMode: 'selection',
      isDraftSample: true,
      videoUrl: '/sample.mp4',
    });
    useCanvasStore.setState({ nodes: [docTextNode, emptyLinkNode, imgCropNode, vidMaskNode], edges: [] });

    renderFlow(
      <div>
        <TextAnnotationNode {...flowNodeProps} id="doc-text-1" type={CANVAS_NODE_TYPES.textAnnotation} data={docTextNode.data as never} />
        <TextAnnotationNode {...flowNodeProps} id="link-empty-1" type={CANVAS_NODE_TYPES.textAnnotation} data={emptyLinkNode.data as never} positionAbsoluteY={320} />
        <InPlaceGridCropOverlay
          nodeId="img-crop"
          imageUrl="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        />
        <InPlaceSubtitleMaskOverlay nodeId="vid-mask" />
        <DraftVideoSurfaceWidgets nodeId="vid-mask" createdAtMs={Date.now()} />
      </div>,
    );
    expect(screen.getByTestId('text-import-document-btn')).toBeTruthy();
    expect(screen.getByTestId('text-visual-style-pill').textContent).toBe('画风');
    expect(screen.getByTestId('web-link-empty-state')).toBeTruthy();
    expect(screen.getByPlaceholderText('在此输入网址')).toBeTruthy();
    expect(screen.getByTestId('in-place-grid-crop-overlay')).toBeTruthy();
    expect(screen.getByTestId('in-place-subtitle-mask-overlay')).toBeTruthy();
    expect(screen.getByText('样片')).toBeTruthy();
    expect(screen.getByRole('button', { name: /生成正片/ })).toBeTruthy();
  });


  it('verifies comma URL sanitization, graphReferenceResolver CharacterGroup/BatchTable unpacking, Audio single-dropdown composer, and clause-safe script breakdown', async () => {
    expect(sanitizeWebLinkUrl('https://www,baidu.com')).toBe('https://www.baidu.com');
    expect(sanitizeWebLinkUrl('www。baidu。com')).toBe('https://www.baidu.com');

    // Graph reference unpacking for CharacterGroup -> AiVideo ("打组连线—连接后状态")
    const cg = mkNode('cg-jianning', CANVAS_NODE_TYPES.group, {
      containerKind: 'character-group',
      displayName: '简宁',
      characterGroupSlots: { description: 'd-1', image: 'i-1', voice: 'a-1' },
    });
    const desc = mkNode('d-1', CANVAS_NODE_TYPES.textAnnotation, { content: '首席秘书', containerSlot: 'description' }, 'cg-jianning');
    const img = mkNode('i-1', CANVAS_NODE_TYPES.upload, { imageUrl: '/jianning.png', containerSlot: 'image' }, 'cg-jianning');
    const aud = mkNode('a-1', CANVAS_NODE_TYPES.aiAudio, { audioUrl: '/jianning.wav', containerSlot: 'voice' }, 'cg-jianning');
    const vidGen = mkNode('vid-target', CANVAS_NODE_TYPES.aiVideo, {});
    const unpacked = collectInputReferences(
      'vid-target',
      [cg, desc, img, aud, vidGen],
      [{ id: 'e-cg-v', source: 'cg-jianning', target: 'vid-target' }],
    );
    expect(unpacked.map((r) => r.kind).sort()).toEqual(['audio', 'image', 'text']);

    // Run the real workflow and use a fixture at the model boundary.
    const scriptText = '人物：简宁、陆沉\n【角色列表与服化道设定】\n1. 简宁（女主，25岁）：清冷干练。\n【正文剧情】\n陆沉快步上前扣住她的手腕，声音低沉沙哑：“就因为她回来了，你就要走？”\n简宁轻轻抽回手，眼神清醒而决绝，推门步入走廊夜色之中。';
    const scriptTable = mkNode('sc-table', CANVAS_NODE_TYPES.batchTable, { displayName: '分镜脚本' });
    useCanvasStore.setState({ nodes: [scriptTable, cg, desc, img, aud, vidGen], edges: [] });
    const selectedSkill = 'manual-storyboard-test';
    await skillsFsSaveFiles(selectedSkill, [{ op: 'write', path: 'SKILL.md', content: '---\nname: 逐句分镜测试\n---\n逐句保留剧情与对白' }]);
    const completion = vi.mocked(submitCustomChatCompletion).mockResolvedValueOnce({
      raw: null, text: JSON.stringify({ rows: [
        { shotNumber: 1, plotDescription: '声音低沉沙哑' },
        { shotNumber: 2, plotDescription: '眼神清醒而决绝' },
      ] }),
    });
    try {
      renderFlow(storyboardView(scriptTable));
      clickButton(/剧本生成分镜脚本/);
      const graph = useCanvasStore.getState();
      const source = graph.nodes.find(node => node.id === graph.selectedNodeId)!;
      expect(source.type).toBe(CANVAS_NODE_TYPES.textAnnotation);
      expect(source.position.x).toBeLessThan(scriptTable.position.x);
      act(() => graph.updateNodeData(source.id, { content: scriptText }));
      clickButton('添加分镜参考');
      const refs = within(screen.getByRole('dialog', { name: '添加分镜参考' }));
      expect(refs.queryByRole('button', { name: /视频/ })).toBeNull();
      fireEvent.click(refs.getByRole('button', { name: '简宁' }));
      expect(useCanvasStore.getState().edges.map(edge => [edge.source, edge.target])).toEqual([[source.id, scriptTable.id], [cg.id, scriptTable.id]]);
      expect(useCanvasStore.getState().nodes.find(n => n.id === source.id)?.data.content).toBe(scriptText);
      expect(useCanvasStore.getState().nodes.find(n => n.id === desc.id)?.data.content).toBe('首席秘书');
      expect(completion).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: '选择本次技能' })).toBeNull();
      nodeSkills.useNodeSkillSelections.setState({ [scriptTable.id]: [selectedSkill] });
      clickButton('点击生成分镜脚本');
      await waitFor(() => {
        const table = useCanvasStore.getState().nodes.find((n) => n.id === 'sc-table')?.data.batchTable as { rows: Array<{ cells: Record<string, string> }> };
        expect(table.rows.map((row) => row.cells['storyboard-plotDescription'])).toEqual(['声音低沉沙哑', '眼神清醒而决绝']);
      });
      expect(screen.queryByRole('button', { name: '已选技能 1' })).toBeNull();
      const payload = completion.mock.lastCall?.[1] as { messages: { content: string }[] };
      expect(payload.messages[0].content).not.toContain('逐句保留剧情与对白');
      expect(payload.messages[0].content).toContain('逐镜核验剧情承接、时长预算');
      expect(payload.messages[1].content).toContain('陆沉快步上前扣住她的手腕');
    } finally {
      nodeSkills.takeNodeSkillIds(scriptTable.id);
      await skillsFsDelete(selectedSkill);
    }

    // AudioModelControls single-dropdown mode trigger — no fake SeedAudio 1.0 placeholder
    render(
      <AudioModelControls
        selectedModelId=""
        channelCatalog={[]}
        channel={null}
        onPickChannelModel={() => {}}
        composerMode="effect"
        onComposerModeChange={() => {}}
      />,
    );
    expect(screen.getByTestId('audio-mode-dropdown-trigger').textContent).toContain('音频生成');
    expect(screen.getByTestId('audio-model-picker-trigger').textContent).toContain('未配置音频模型');
    expect(screen.getByTestId('audio-model-picker-trigger').textContent).not.toContain('SeedAudio 1.0');
  });
});
