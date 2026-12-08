// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AgentToolStep, buildAgentToolStepRaw, resolveAgentToolTag } from '../AgentToolStep';
import { AgentTurnCard } from './AgentTurnCard';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/assets/application/assetCatalog', () => ({
  resolveAsset: vi.fn(async () => null),
}));
vi.mock('@/features/assets/ui/AssetMedia', () => ({
  AssetMedia: ({ source, alt }: { source: string; alt?: string }) => <img src={source} alt={alt ?? ''} />,
}));

afterEach(cleanup);

describe('AgentTurnCard & W5 primitives', () => {
  it('renders user and assistant content in a turn shell with reference chips', () => {
    const onLocateReference = vi.fn();
    render(
      <AgentTurnCard
        userText="画一张分镜"
        assistantText="好的，我来整理提示词。"
        toolEvents={[
          { toolName: 'canvas_command', status: 'succeeded', output: { references: { nodeId: 'node-abc-123', title: 'Shot 1' } } },
        ]}
        onLocateReference={onLocateReference}
      />,
    );
    expect(screen.getByText('画一张分镜')).toBeTruthy();
    expect(screen.getByText('好的，我来整理提示词。')).toBeTruthy();
    const chip = screen.getByTitle('Shot 1');
    expect(chip).toBeTruthy();
    fireEvent.click(chip);
    expect(onLocateReference).toHaveBeenCalledWith('node-abc-123');
    expect(document.querySelector('.agent-user-bubble')).toBeTruthy();
    expect(document.querySelector('.agent-assistant-bubble')).toBeTruthy();
    expect(chip.textContent).toContain('节点');
    expect(chip.querySelector('svg.lucide-image-off')).toBeNull();
  });

  it('folds leaked English scratchpad into reasoning disclosure and keeps reasoning collapsed by default', () => {
    render(
      <AgentTurnCard
        userText="解释一下"
        reasoningSummary="先分析构图与光线"
        reasoningDetail="先分析构图与光线\n再归纳赛博武侠元素"
        assistantText={[
          '画面是赛博武侠风格三人组。',
          '',
          'The user wants an explanation of the attached image. I can describe it.',
        ].join('\n')}
      />,
    );
    expect(screen.getByText('画面是赛博武侠风格三人组。')).toBeTruthy();
    const bubble = document.querySelector('.agent-assistant-bubble');
    expect(bubble?.textContent).toContain('画面是赛博武侠风格三人组。');
    expect(bubble?.textContent).not.toContain('The user wants an explanation');
    const toggle = screen.getByRole('button', { expanded: false });
    expect(toggle).toBeTruthy();
    expect(screen.queryByText(/再归纳赛博武侠元素/)).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText(/再归纳赛博武侠元素/)).toBeTruthy();
  });

  it('renders user attachments once via AgentAttachmentCard even when userText is empty', () => {
    render(
      <AgentTurnCard
        userAttachments={[
          {
            referenceId: 'ref-1',
            runId: 'run-1',
            assetId: 'asset-1',
            title: 'hero.png',
            origin: 'canvas-asset',
            createdAt: 1,
            availability: 'available',
            previewSource: 'https://example.test/hero.png',
          },
        ]}
        assistantText="已收到参考图。"
      />,
    );
    expect(screen.getAllByTestId('agent-attachment-card')).toHaveLength(1);
    expect(screen.getByText('hero.png')).toBeTruthy();
  });

  it('shows semantic category, friendly summary, and expandable diagnostics on AgentToolStep', () => {
    const input = { type: 'node.create', input: { nodeType: 'imageNode' } };
    const output = { ok: false, error: { message: 'Invalid aspect ratio' } };
    render(
      <AgentToolStep
        title="修改画布"
        toolName={resolveAgentToolTag('canvas_command', input)}
        status="failed"
        raw={buildAgentToolStepRaw(input, output)}
        failure="Invalid aspect ratio"
      />,
    );
    expect(screen.getByText('创建节点')).toBeTruthy();
    expect(screen.getByText('canvasAgent.toolStatus.failed')).toBeTruthy();
    const stepToggle = screen.getAllByRole('button', { expanded: false })[0];
    expect(document.querySelector('.agent-raw')).toBeNull();
    fireEvent.click(stepToggle);
    expect(document.querySelector('.agent-raw')?.textContent).toContain('imageNode');
    expect(document.querySelector('.agent-raw')?.textContent).toContain('Invalid aspect ratio');
  });
});
