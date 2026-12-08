// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AigcFilmAssetsPanel } from '@/features/bible/ui/AigcFilmAssetsPanel';
import { listBibleEntries, upsertBibleEntry } from '@/features/bible/bibleStore';
import { getProjectRecord, upsertProjectRecord } from '@/commands/projectState';
import type { BibleEntry } from '@/features/bible/types';
import { CanvasAgentDock } from '@/features/canvas/agent/ui/CanvasAgentDock';
import { useCanvasAgentPanelStore } from '@/features/canvas/agent/ui/agentPanelStore';
import { CANVAS_NODE_TYPES } from '@/features/canvas/domain/canvasNodes';
import type { ArtCritiqueReport } from '@/features/canvas/plugins/ai-art-critique/source/contracts';
import { subscribeOpenClipWorkspacePanel } from '@/features/clip/clipEvents';
import { getOscClipEditingHost, resetOscClipEditingHostForTests } from '@/features/clip/application/oscClipEditingHost';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { AigcQualityGatePanel } from './AigcQualityGatePanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/features/canvas/application/chatModelCatalog', () => ({
  useChatModelCatalog: () => [
    {
      id: 'test-vision-model',
      providerId: 'p1',
      providerLabel: 'TestProvider',
      modelId: 'gpt-5-vision',
      modelLabel: 'GPT-5 Vision',
      supportsMultimodal: true,
      supportsTools: true,
      supportsStreaming: true,
      supportsReasoningSummary: true,
      supportsToolSearch: false,
      agentProtocol: 'openai-chat-completions',
      usable: true,
    },
  ],
}));

describe('Task C6: AIGC Film Assets (角色/场景/道具单元) & 0.68 Quality Gate Panel', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    resetOscClipEditingHostForTests();
    useSettingsStore.getState().setAgentDefaults({ modelId: 'test-vision-model', executionMode: 'manual' });
    useCanvasStore.getState().setCanvasData([], []);
    useCanvasAgentPanelStore.setState({
      isOpen: false,
      dockMode: 'docked',
      projectId: 'proj-c6',
      activeView: 'conversation',
      feed: [],
    });
  });

  afterEach(() => {
    cleanup();
    useCanvasStore.getState().setCanvasData([], []);
    vi.unstubAllGlobals();
  });

  it('renders each asset kind and reuses a selected character through the target project picker', async () => {
    const entries: BibleEntry[] = [
      {
        id: 'char-1',
        kind: 'character',
        title: '林澈',
        body: '冷峻机械师，深灰风衣配黄铜护目镜',
        tags: ['主角', '赛博蒸汽'],
        updatedAt: 1,
      },
      {
        id: 'scene-1',
        kind: 'scene',
        title: '雾港钟楼雨夜街巷',
        body: '青石板长街与巨型齿轮钟楼无人空镜',
        tags: ['无人空镜'],
        updatedAt: 2,
      },
      {
        id: 'prop-1',
        kind: 'prop',
        title: '裂纹青铜怀表',
        body: '带放射裂纹与发光擒纵轮的黄铜怀表',
        tags: ['核心道具'],
        updatedAt: 3,
      },
    ];

    const entry = await upsertBibleEntry(entries[0]);
    await upsertProjectRecord({ id: 'bible-reuse-dest', name: '目标项目', createdAt: 1, updatedAt: 1, nodeCount: 0,
      nodesJson: '[]', edgesJson: '[]', historyJson: '[]', viewportJson: '{"x":0,"y":0,"zoom":1}' });
    await useProjectStore.getState().refreshProjects();
    render(<AigcFilmAssetsPanel entries={entries} />);

    expect(screen.getByTestId('aigc-unit-character').textContent).toContain('林澈');
    expect(screen.getByTestId('aigc-unit-character').textContent).toContain('设定档案卡');
    expect(screen.getByTestId('aigc-unit-character').textContent).toContain('音色试听卡');

    expect(screen.getByTestId('aigc-unit-scene').textContent).toContain('雾港钟楼雨夜街巷');
    expect(screen.getByTestId('aigc-unit-scene').textContent).toContain('无人空镜图');

    expect(screen.getByTestId('aigc-unit-prop').textContent).toContain('裂纹青铜怀表');
    expect(screen.getByTestId('aigc-unit-prop').textContent).toContain('独立道具图');

    expect(screen.getByText('尚无可试听的音频')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '铺设到画布' })[0]);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'rework.mediaDrop.target' }));
    fireEvent.click(screen.getByRole('option', { name: '目标项目' }));
    fireEvent.click(screen.getByRole('button', { name: 'rework.libraryApply.apply' }));
    await screen.findByText('rework.mediaDrop.imported');
    const saved = await getProjectRecord('bible-reuse-dest');
    const canvasNodes = JSON.parse(saved!.nodesJson) as ReturnType<typeof useCanvasStore.getState>['nodes'];
    expect(canvasNodes.some((n) => n.type === CANVAS_NODE_TYPES.textAnnotation)).toBe(true);
    expect(canvasNodes.some((n) => n.type === CANVAS_NODE_TYPES.imageEdit || n.type === CANVAS_NODE_TYPES.exportImage)).toBe(true);
    expect(canvasNodes.some((n) => n.type === CANVAS_NODE_TYPES.aiAudio || n.type === CANVAS_NODE_TYPES.audio)).toBe(true);
    const [copy] = await listBibleEntries('character', 'bible-reuse-dest');
    expect(copy.id).not.toBe(entry.id);
    expect(canvasNodes.find((n) => n.type === CANVAS_NODE_TYPES.group && n.data.containerKind === 'character-group')?.data.bibleEntryId).toBe(copy.id);
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('evaluates 5 dimensions vs 0.68 threshold, routes 定向重绘修复 to Agent composer, and sends approved media to Clip Studio on 通过并送入剪辑台', async () => {
    useCanvasStore.getState().setCanvasData(
      [
        {
          id: 'vid-shot-01',
          type: CANVAS_NODE_TYPES.video,
          position: { x: 0, y: 0 },
          data: {
            displayName: '第一镜_雨夜追逐.mp4',
            videoUrl: 'https://assets.example/shot01.mp4',
            aspectRatio: '16:9',
            durationSeconds: 5,
          },
        },
      ],
      [],
    );

    const critiqueWithHandIssue: ArtCritiqueReport = {
      schemaVersion: 1,
      summary: '手部握刀指节存在畸变',
      strengths: ['冷暖光比扎实'],
      sourceFingerprint: 'v1-test',
      createdAt: '2026-11-30T00:00:00Z',
      issues: [
        {
          id: 'iss-hand',
          category: 'proportion',
          title: '右手握刀六指穿模畸变',
          explanation: '右手手指数量异常且与刀柄穿插',
          severity: 'high',
          confidence: 0.91,
          target: { type: 'box', points: [{ x: 0.4, y: 0.5 }, { x: 0.6, y: 0.7 }] },
          suggestion: {
            goal: '修正五指握持结构',
            actions: ['重绘右手局部区域'],
            preserve: ['人物面部与雨夜背景'],
            expectedEffect: '自然五指紧握刀柄',
          },
        },
      ],
    };

    let clipOpened = false;
    const unsubClip = subscribeOpenClipWorkspacePanel(() => {
      clipOpened = true;
    });

    try {
      render(
        <>
          <AigcQualityGatePanel
            nodes={useCanvasStore.getState().nodes}
            artCritiqueReport={critiqueWithHandIssue}
          />
          <CanvasAgentDock projectId="proj-c6" />
        </>,
      );

      expect(screen.getByTestId('aigc-gate-radar-svg')).toBeTruthy();
      for (const dimLabel of ['物理合理性', '解剖与手部', '构图与光影', '角色一致性', '运动连贯性']) {
        expect(screen.getByText(dimLabel)).toBeTruthy();
      }

      // Anatomy dropped from 0.82 - 0.24 = 0.58 (< 0.68) -> gate shows 待修复
      expect(screen.getByTestId('gate-dim-anatomy').textContent).toContain('0.58');
      expect(screen.getByTestId('aigc-gate-verdict-badge').textContent).toContain('待修复');

      // Click `定向重绘修复` -> opens CanvasAgentDock and populates targeted repair prompt
      fireEvent.click(screen.getByRole('button', { name: '定向重绘修复' }));
      await waitFor(() => {
        expect(useCanvasAgentPanelStore.getState().isOpen).toBe(true);
        const composerInput = screen.getByRole('textbox') as HTMLTextAreaElement;
        expect(composerInput.value).toContain('0.68 质检门禁 · 定向重绘修复');
        expect(composerInput.value).toContain('解剖与手部');
      });

      // Click `通过并送入剪辑台` -> imports canvas video into OscClipEditingHost timeline and opens Clip Studio
      fireEvent.click(screen.getByRole('button', { name: '通过并送入剪辑台' }));
      await waitFor(() => {
        expect(clipOpened).toBe(true);
        const clipProject = getOscClipEditingHost().getProject();
        const totalClips = clipProject.timeline.tracks.reduce((sum, t) => sum + t.clips.length, 0);
        expect(totalClips).toBeGreaterThanOrEqual(1);
      });
    } finally {
      unsubClip();
    }
  });
});
