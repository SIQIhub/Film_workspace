// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscribeOpenSkillCenterDialog } from '@/features/skills/skillEvents';
import { CanvasToolRail } from '@/features/canvas/chrome/CanvasToolRail';
import { useProjectStore } from '@/stores/projectStore';
import { parseAppLocation } from './appLocation';
import { StudioShell } from './StudioShell';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./StudioHome', () => ({
  StudioHome: () => <div data-testid="studio-home-stub" />,
}));

vi.mock('@xyflow/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('@xyflow/react')>(), useReactFlow: () => ({}),
}));

describe('StudioShell W2 & W4 entries', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });
  afterEach(() => { cleanup(); useProjectStore.setState({ currentProjectId: null, currentProject: null }); });

  it('parses #/clip location cleanly', () => {
    expect(parseAppLocation('#/clip')).toEqual({ view: 'clip' });
  });

  it('opens skills in the studio and the real clip panel from a canvas project', async () => {
    const onSkillCenter = vi.fn();
    const unsubscribe = subscribeOpenSkillCenterDialog(onSkillCenter);

    render(
      <StudioShell onSettings={vi.fn()}>
        <CanvasToolRail onOpenAddMenu={vi.fn()} onQuickAdd={vi.fn()} onOpenAssets={vi.fn()} />
      </StudioShell>,
    );

    fireEvent.click(screen.getByRole('button', { name: '技能中心' }));
    expect(onSkillCenter).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'rework.newCanvas' }));
    fireEvent.click((await screen.findAllByRole('button', { name: '剪辑' }))[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭剪辑台' })).toBeTruthy());

    unsubscribe();
  });
});
