// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { openClipWorkspacePanel, subscribeOpenClipWorkspacePanel } from './clipEvents';

describe('clipEvents', () => {
  it('openClipWorkspacePanel notifies subscribers', () => {
    const handler = vi.fn();
    const unsubscribe = subscribeOpenClipWorkspacePanel(handler);
    openClipWorkspacePanel({ preferStudioView: true });
    expect(handler).toHaveBeenCalledWith({ preferStudioView: true });
    unsubscribe();
  });
});