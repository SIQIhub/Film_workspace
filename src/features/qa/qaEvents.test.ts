// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { openQaReportPanel, subscribeOpenQaReportPanel } from './qaEvents';

describe('qaEvents', () => {
  it('openQaReportPanel notifies subscribers', () => {
    const handler = vi.fn();
    const unsubscribe = subscribeOpenQaReportPanel(handler);
    openQaReportPanel({ inspect: true, nodeIds: ['node-a'] });
    expect(handler).toHaveBeenCalledWith({ inspect: true, nodeIds: ['node-a'] });
    unsubscribe();
    openQaReportPanel();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});