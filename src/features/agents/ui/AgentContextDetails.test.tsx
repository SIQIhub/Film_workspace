// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentContextDetails } from './AgentContextDetails';
import type { AgentContextUsage } from '@/features/canvas/agent/application/agentContextUsage';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
  }),
}));

afterEach(cleanup);

const usage: AgentContextUsage = {
  requestId: 'request',
  modelId: 'model-a',
  measuredAt: 1,
  usedTokens: 12000,
  breakdown: { system: 2000, tools: 5000, conversation: 5000, media: 0 },
  basis: 'provider',
  cachedTokens: 10000,
  outputTokens: 420,
  images: 1,
};

describe('AgentContextDetails', () => {
  it('hides the previous model usage after switching models in the same session', () => {
    const view = render(<AgentContextDetails usage={usage} contextWindow={100000} modelId="model-a" />);
    expect(screen.getByText('12K / 100K')).toBeTruthy();
    expect(screen.getByText('上下文充足')).toBeTruthy();
    view.rerender(<AgentContextDetails usage={usage} contextWindow={200000} modelId="model-b" draftTokens={300} />);
    expect(screen.getByText('canvasAgent.context.empty')).toBeTruthy();
    expect(screen.queryByText('12K / 100K')).toBeNull();
    expect(screen.queryByText('canvasAgent.context.providerNote')).toBeNull();
  });

  it('renders token breakdown, phase badge, and sources without embedding session history', () => {
    render(
      <AgentContextDetails
        usage={usage}
        contextWindow={100000}
        modelId="model-a"
        draftTokens={250}
        sources={{
          messageCount: 4,
          attachmentCount: 2,
          referenceCount: 3,
          selectedNodeCount: 1,
          skillIds: ['storyboard-planning', 'global-qa'],
          hasProjectBrief: true,
        }}
      />,
    );

    expect(screen.getByText('12K / 100K')).toBeTruthy();
    expect(screen.getByText('上下文充足')).toBeTruthy();
    expect(screen.getByText('系统提示（含画布摘要）')).toBeTruthy();
    expect(screen.getByText('工具 schema')).toBeTruthy();
    expect(screen.getByText('会话消息（含工具结果）')).toBeTruthy();
    expect(screen.getByText('未使用')).toBeTruthy();
    expect(screen.getByTestId('agent-context-sources')).toBeTruthy();
    expect(screen.getByText('storyboard-planning')).toBeTruthy();
    expect(screen.getByText('global-qa')).toBeTruthy();
    expect(screen.queryByRole('option', { name: '角色设定讨论' })).toBeNull();
  });

  it('shows measured usage without inventing a window, remaining count or warning', () => {
    const { container } = render(<AgentContextDetails usage={usage} modelId="model-a" />);
    expect(screen.getByText('12K / —')).toBeTruthy();
    expect(screen.getByText('canvasAgent.context.providerNote')).toBeTruthy();
    expect(screen.getByText('工具 schema')).toBeTruthy();
    expect(container.textContent).not.toMatch(/剩余|压缩|未使用|上下文充足|nearLimit/);
    expect(container.querySelector('.agent-context-progress')).toBeNull();
  });
});
