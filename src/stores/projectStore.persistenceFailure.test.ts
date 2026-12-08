import { beforeEach, describe, expect, it, vi } from 'vitest';

const { upsertProjectRecord } = vi.hoisted(() => ({
  upsertProjectRecord: vi.fn(),
}));

vi.mock('@/commands/projectState', () => ({
  deleteProjectRecord: vi.fn(async () => {}),
  getProjectRecord: vi.fn(async () => null),
  listProjectSummaries: vi.fn(async () => []),
  renameProjectRecord: vi.fn(async () => {}),
  updateProjectViewportRecord: vi.fn(async () => {}),
  upsertProjectRecord,
}));

import { useProjectStore } from './projectStore';

describe('project persistence failure propagation', () => {
  beforeEach(() => {
    upsertProjectRecord.mockReset();
    useProjectStore.setState({
      projects: [],
      currentProjectId: null,
      currentProject: null,
      isHydrated: true,
      isOpeningProject: false,
    });
  });

  it('rejects the persistence checkpoint when the project record write fails', async () => {
    upsertProjectRecord.mockRejectedValueOnce(new Error('disk unavailable'));
    const projectId = useProjectStore.getState().createProject('Failure case');

    await expect(
      useProjectStore.getState().waitForProjectPersistence(projectId),
    ).rejects.toThrow('disk unavailable');
  });

  it('keeps the project open across repeated failures and retries the same snapshot', async () => {
    upsertProjectRecord.mockRejectedValueOnce(new Error('temporary failure'))
      .mockRejectedValueOnce(new Error('disk still full')).mockResolvedValue(undefined);
    const store = useProjectStore.getState();
    const projectId = store.createProject('Recoverable project');
    await expect(store.waitForProjectPersistence(projectId)).rejects.toThrow('temporary failure');
    await expect(store.closeProject()).resolves.toBe(false);
    expect(useProjectStore.getState().currentProjectId).toBe(projectId);
    await expect(store.closeProject()).resolves.toBe(true);
    expect(useProjectStore.getState().currentProjectId).toBeNull();
    expect(upsertProjectRecord.mock.calls.map(([record]) => record.id)).toEqual([projectId, projectId, projectId]);
  });
});
