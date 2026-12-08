// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createRef } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emitDraftEditingSkill,
  emitDraftTimelineCreation,
  emitDraftTimelineQuote,
  emitEditorFocus,
  insertCreationIntent,
  MINIMAX_EDITING_SCENES,
} from '@/features/clip/domain/openreelEngineBridge';
import { getOscClipEditingHost, resetOscClipEditingHostForTests } from '@/features/clip/application/oscClipEditingHost';
import { requestUserInputSchema } from '@/features/canvas/agent/application/agentUserInput';
import { AgentQuestionCard } from '@/features/agents/ui/AgentQuestionCard';
import { AgentTurnCard } from '@/features/agents/ui/agent-ui/AgentTurnCard';
import { StudioStarterViewport } from '@/features/agents/ui/StudioStarterViewport';
import { CanvasAgentComposer } from './CanvasAgentComposer';
import { CanvasAgentDock } from './CanvasAgentDock';
import { useCanvasAgentPanelStore } from './agentPanelStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('Task C5: Studio Assistant + MiniMax Composer Bridge + Turn Workbench', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    resetOscClipEditingHostForTests();
    emitEditorFocus(null);
    window.__OSC_CLIP_COMPOSER_DRAFT__ = null;
    useCanvasAgentPanelStore.setState({
      isOpen: false,
      dockMode: 'docked',
      projectId: 'proj-c5',
      activeView: 'conversation',
      feed: [],
    });
  });

  afterEach(() => {
    cleanup();
    emitEditorFocus(null);
    window.__OSC_CLIP_COMPOSER_DRAFT__ = null;
    vi.unstubAllGlobals();
  });

  it('renders 5 Studio primary starters, cycles AIGC prompts, and toggles 局部修改视频 cyan sub-mode pill + 3 sub-intents', () => {
    const onSelectIntent = vi.fn();
    render(<StudioStarterViewport onSelectIntent={onSelectIntent} />);

    expect(screen.getByText('今天想创作些什么？')).toBeTruthy();
    for (const label of ['粗剪素材', '整理素材库', '包装视频', '批量剪辑', '局部修改视频']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByText('从剧本生成分镜与资产')).toBeTruthy();
    expect(screen.getByText('角色一致性九宫格设定')).toBeTruthy();
    expect(screen.getByText('0.68 艺术审美与连续性审片')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '换一换' }));
    expect(screen.getByText('前后镜头运动桥接提示词')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '局部修改视频' }));
    const pill = screen.getByTestId('active-submode-pill');
    expect(pill.className).toContain('border-[#00c1cd]');
    expect(pill.textContent).toContain('局部修改视频');

    expect(screen.getByText('一键将目标元素替换为指定元素')).toBeTruthy();
    expect(screen.getByText('一键去除画面中杂乱元素')).toBeTruthy();
    expect(screen.getByText('一键修改背景并自然融光')).toBeTruthy();

    fireEvent.click(screen.getByText('一键修改背景并自然融光'));
    expect(onSelectIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        starterId: 'local-edit-video',
        composerModeId: 'video-edit',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '退出局部修改视频子模式' }));
    expect(screen.queryByTestId('active-submode-pill')).toBeNull();
    expect(screen.getByRole('button', { name: '粗剪素材' })).toBeTruthy();
  });

  it('bridges Clip Studio editing-skill, timeline-quote, editor-focus, Tab ghost materialization, and 5 Studio modes in CanvasAgentComposer', async () => {
    let draftValue = '';
    const onDraftChange = vi.fn((next: string) => {
      draftValue = next;
    });
    const textareaRef = createRef<HTMLTextAreaElement>();

    const composer = (draft: string) => (
      <CanvasAgentComposer
        textModels={[{ id: 'm1', providerLabel: 'OpenAI', modelLabel: 'GPT-5' }]}
        imageModels={[]}
        videoModels={[]}
        selectedTextModel={{ id: 'm1', providerLabel: 'OpenAI', modelLabel: 'GPT-5', supportsMultimodal: true }}
        selectedImageModelId={null}
        selectedVideoModelId={null}
        executionMode="manual"
        draft={draft}
        isRunning={false}
        hasPendingApproval={false}
        hasPendingPlan={false}
        contextEstimateTokens={0}
        onTextModelChange={vi.fn()}
        onImageModelChange={vi.fn()}
        onVideoModelChange={vi.fn()}
        onExecutionModeChange={vi.fn()}
        onDraftChange={onDraftChange}
        onAttach={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        onSettings={vi.fn()}
        textareaRef={textareaRef}
      />
    );
    const { rerender } = render(composer(draftValue));

    emitEditorFocus({
      capabilityId: 'plugin:clip-studio',
      target: { sourceResourceId: 'clip-doc-1', nodeId: 'node-clip-1', canvasId: 'workspace' },
      baseVersionId: 'v1',
      draftRevision: 3,
      editSessionId: 'sess-1',
      selection: { clipIds: ['c1', 'c2'], creationIds: [], trackIds: ['main'], playheadSec: 65 },
      availability: 'ready',
    });

    emitDraftEditingSkill({
      scene: MINIMAX_EDITING_SCENES[1], // 产品广告
      groupId: 'grp-1',
      groupName: '饮品广告组',
      materialLabel: '视频节点 19.mp4',
      playheadSec: 65,
    });

    await waitFor(() => {
      expect(screen.getByTestId('editor-focus-indicator').textContent).toContain('01:05');
      expect(screen.getByTestId('editor-focus-indicator').textContent).toContain('已选 2 片段');
      expect(screen.getByTestId('chip-editing-skill').textContent).toContain('剪辑台 | / 产品广告');
      expect(screen.getByTestId('chip-target-material').textContent).toContain('视频节点 19.mp4');
      expect(screen.getByTestId('composer-ghost-prompt').textContent).toBe('帮我剪辑这组素材 按 Tab 键入');
    });

    // Switch among the 7 editing scenes by clicking the skill chip
    fireEvent.click(screen.getByText('剪辑台 | / 产品广告'));
    fireEvent.click(screen.getByRole('option', { name: /MG动画/ }));
    expect(screen.getByTestId('chip-editing-skill').textContent).toContain('剪辑台 | / MG动画');

    // Press Tab on empty textarea -> materializes `帮我剪辑这组素材`
    const textarea = screen.getByRole('textbox');
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(onDraftChange).toHaveBeenCalledWith('帮我剪辑这组素材');

    // Timeline quote event
    emitDraftTimelineQuote({
      clipId: 'clip-hero',
      clipTitle: '雨夜拔剑镜头',
      startSec: 4,
      endSec: 12,
      groupName: '饮品广告组',
      playheadSec: 4,
    });

    await waitFor(() => {
      expect(screen.getByTestId('chip-timeline-quote').textContent).toContain('雨夜拔剑镜头 (00:04..00:12)');
    });

    // Studio `[⊞ 模式]` popover with 5 modes
    rerender(composer('帮我剪辑这组素材'));

    fireEvent.click(screen.getByRole('button', { name: '模式' }));
    for (const modeName of ['图片生成', '视频生成', '视频编辑', '智能粗剪', '视频包装']) {
      expect(screen.getByRole('option', { name: new RegExp(modeName) })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('option', { name: /智能粗剪/ }));
    expect(screen.getByTestId('composer-active-mode-badge').textContent).toContain('智能粗剪');
  });

  it('submits the exact creation-slot chip and preserves its timing when no model is configured', async () => {
    const host = getOscClipEditingHost();
    await host.ensureReady();
    const { project: withSlot, intent } = insertCreationIntent(host.getProject(), {
      id: 'slot-hero-01',
      kind: 'video',
      startSec: 8,
      durationSec: 4,
      label: '待生成片段',
    });
    host.commitProject(withSlot);

    render(<CanvasAgentDock projectId="proj-c5" />);

    emitDraftTimelineCreation({
      intent,
      groupName: '第一场分镜组',
    });

    await waitFor(() => {
      expect(useCanvasAgentPanelStore.getState().isOpen).toBe(true);
      expect(screen.getByTestId('chip-creation-slot').textContent).toContain('待生成槽位 #slot-her (video)');
    });

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: '雨夜霓虹巷口主角转身拔刀慢镜头' } });
    fireEvent.click(screen.getByRole('button', { name: 'canvasAgent.send' }));

    await screen.findByText('未取得可回填的生成媒体，槽位已保留。');
    const { timeline, mediaLibrary } = host.getProject();
    expect(timeline.creationIntents).toMatchObject([{ id: intent.id, start: 8, duration: 4, status: 'error' }]);
    expect(timeline.tracks).toEqual(withSlot.timeline.tracks);
    expect(mediaLibrary.items).toEqual(withSlot.mediaLibrary.items);
  });

  it('renders Turn Workbench: skill/ref badges, collapsible tool count, 5-step todo_list, 0.68 QA summary, and 4-question card', () => {
    const onSelectFollowUp = vi.fn();
    render(
      <AgentTurnCard
        userText="从剧本生成分镜与资产并执行质检"
        reasoningSummary="先拆解五步流水线并检查连续性"
        reasoningDetail="详细推理步骤"
        assistantText={[
          '<think>内部复核镜头衔接</think>',
          '已完成本集分镜与质检评估。',
          '',
          '问题项：',
          '- 镜头 2 手部握剑姿态轻微穿模',
          '',
          '接下来：',
          '1. 定向重绘修复第 2 镜手部区域（推荐）',
          '2. 通过并送入剪辑台顺片',
        ].join('\n')}
        skillIds={['script-to-storyboard-contract', 'global-qa']}
        linkedReferences={['references/shot-continuity-rubric.md']}
        toolEvents={[
          {
            toolName: 'todo_list',
            status: 'succeeded',
            output: {
              tasks: [
                { id: '1', title: 'STEP1 剧本框架', status: 'done' },
                { id: '2', title: 'STEP2 剧本分镜', status: 'done' },
                { id: '3', title: 'STEP3 本集资产生成', status: 'in_progress' },
                { id: '4', title: 'STEP4 分镜产物组', status: 'pending' },
                { id: '5', title: 'STEP5 最终拼接', status: 'paused' },
              ],
            },
          },
          {
            toolName: 'qa_inspect',
            status: 'succeeded',
            output: {
              summary: { error: 1, warning: 1, info: 0, findingCount: 2 },
              findings: [{ id: 'f1', message: '镜头 2 手部握剑姿态轻微穿模' }],
            },
          },
        ]}
        toolSteps={<div data-testid="inner-tool-rows">tool-step-detail</div>}
        onSelectFollowUp={onSelectFollowUp}
      />,
    );

    // 1. Reasoning collapsed by default as activity row, no `<think>` leaked
    expect(screen.getByText('思考过程')).toBeTruthy();
    expect(screen.queryByText(/内部复核镜头衔接/)).toBeNull();

    // 2. Skill & linked-reference pills
    expect(screen.getByText('skills/script-to-storyboard-contract')).toBeTruthy();
    expect(screen.getByText('skills/global-qa')).toBeTruthy();
    expect(screen.getByText('references/shot-continuity-rubric.md')).toBeTruthy();

    // 3. Collapsible tool call group (`已调用 2 个工具`)
    const toolDisclosure = screen.getByRole('button', { name: /已调用 2 个工具/ });
    expect(screen.queryByTestId('inner-tool-rows')).toBeNull();
    fireEvent.click(toolDisclosure);
    expect(screen.getByTestId('inner-tool-rows')).toBeTruthy();

    // 4. 5-step todo_list progress card
    const todoCard = screen.getByTestId('agent-todo-progress-card');
    expect(todoCard.textContent).toContain('STEP1');
    expect(todoCard.textContent).toContain('剧本框架');
    expect(todoCard.textContent).toContain('STEP5');
    expect(todoCard.textContent).toContain('最终拼接');
    expect(todoCard.textContent).toContain('in_progress');
    expect(todoCard.textContent).toContain('paused');

    // 5. Deliverable & 0.68 QA summary block
    const qaBadge = screen.getByTestId('agent-qa-score-badge');
    expect(qaBadge.textContent).toContain('< 0.68');
    fireEvent.click(screen.getByRole('button', { name: /定向重绘修复第 2 镜手部区域/ }));
    expect(onSelectFollowUp).toHaveBeenCalledWith('定向重绘修复第 2 镜手部区域（推荐）');

    // 6. AgentQuestionCard with 4 macro questions
    const fourQuestions = requestUserInputSchema.parse({
      questions: [
        { id: 'q1', title: '剧情方向', allowCustom: false, options: [{ label: '赛博复仇', value: 'cyber', description: '' }] },
        { id: 'q2', title: '画面风格', allowCustom: false, options: [{ label: '写实电影', value: 'cinema', description: '' }] },
        { id: 'q3', title: '本集总时长', allowCustom: false, options: [{ label: '60秒', value: '60s', description: '' }] },
        { id: 'q4', title: '画幅比例', allowCustom: true, options: [{ label: '16:9', value: '16:9', description: '' }] },
      ],
    });
    const onDecide = vi.fn();
    render(
      <AgentQuestionCard
        request={fourQuestions}
        binding={{ projectId: 'p1', runId: 'r1', callId: 'c1' }}
        status="pending"
        disabled={false}
        expiresAt={Date.now() + 60_000}
        onDecide={onDecide}
      />,
    );
    expect(screen.getByText('4. 画幅比例')).toBeTruthy();
  });
});
