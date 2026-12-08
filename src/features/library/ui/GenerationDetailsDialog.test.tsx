// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GenerationDetailsDialog } from './GenerationDetailsDialog';
import { loadGenerationDetails } from '../application/generationDetails';
import { requestHistoryNavigation } from '@/features/studio/studioNavigation';
import { useCanvasStore } from '@/stores/canvasStore';
import { recoverPersistedGenerationResult } from '@/features/canvas/application/generationRecovery';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('../application/generationDetails', () => ({ loadGenerationDetails: vi.fn(async () => ({
  source: { surface: 'canvas', nodeId: 'source' }, facts: [{ key: 'model', value: 'saved-model' }, { key: 'size' }],
  prompt: 'saved prompt', upstreamPrompt: undefined, jobs: [], outputs: [], records: [], errors: [], diagnostics: '{"safe":true}',
})) }));
vi.mock('@/features/studio/studioNavigation', () => ({ requestHistoryNavigation: vi.fn() }));
vi.mock('@/features/canvas/application/generationRecovery', () => ({ recoverPersistedGenerationResult: vi.fn(async () => ({})) }));
afterEach(cleanup);

it('shows missing evidence and locates the original source without a generation action', async () => {
  const close = vi.fn(); render(<GenerationDetailsDialog target={{ recordId: 'old' }} onClose={close} />);
  await screen.findByText('saved-model');
  expect(screen.getByText('ui.details.upstreamMissing')).toBeTruthy();
  expect(screen.getByText('ui.details.notRecorded')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'ui.details.retrieve' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'ui.details.locateSource' }));
  expect(requestHistoryNavigation).toHaveBeenCalledWith({ surface: 'canvas', nodeId: 'source' });
  expect(close).toHaveBeenCalledOnce();
  await waitFor(() => expect(loadGenerationDetails).toHaveBeenCalledOnce());
});

it('lets a completed canvas job restore legacy transient media without generating again', async () => {
  const details = await loadGenerationDetails({ recordId: 'legacy' });
  vi.mocked(loadGenerationDetails).mockResolvedValueOnce({ ...details,
    jobs: [{ job_id: 'stored-job', status: 'succeeded', created_at: 1, updated_at: 1 }] });
  const previous = useCanvasStore.getState().nodes;
  useCanvasStore.setState({ nodes: [{ id: 'result', type: 'exportImageNode', position: { x: 0, y: 0 },
    data: { generationLastJobId: 'stored-job', imageUrl: 'blob:expired', aspectRatio: '1:1' } }] });
  try {
    render(<GenerationDetailsDialog target={{ nodeId: 'result' }} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'ui.details.retrieve' }));
    await waitFor(() => expect(recoverPersistedGenerationResult).toHaveBeenCalledWith({ jobId: 'stored-job', nodeIds: ['result'] }));
  } finally { useCanvasStore.setState({ nodes: previous }); }
});
