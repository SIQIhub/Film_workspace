import { beforeEach, expect, it, vi } from 'vitest';
const runtime = vi.hoisted(() => ({
  depth: { status: vi.fn(), run: vi.fn() },
  lineart: { status: vi.fn(), run: vi.fn() },
  pose: { status: vi.fn(), run: vi.fn() },
}));
vi.mock('./depth-runtime', () => ({ readLocalDepthRuntimeStatus: runtime.depth.status, runLocalDepthEstimation: runtime.depth.run }));
vi.mock('./lineart-runtime', () => ({ readLocalLineartRuntimeStatus: runtime.lineart.status, runLocalLineartEstimation: runtime.lineart.run }));
vi.mock('./pose-runtime', () => ({ readLocalPoseRuntimeStatus: runtime.pose.status, runLocalPoseEstimation: runtime.pose.run }));
import { localConversionRuntime } from './adapter';
const result = { blob: new Blob(['result'], { type: 'image/png' }), width: 32, height: 16 };
beforeEach(() => {
  for (const module of Object.values(runtime)) {
    module.status.mockReset().mockResolvedValue({ configured: true, modelCached: true, ready: true, loaded: false });
    module.run.mockReset().mockResolvedValue(result);
  }
});
it.each(['depth', 'lineart', 'pose'] as const)('checks the %s service and returns only its real output', async operation => {
  const signal = new AbortController().signal;
  expect(await localConversionRuntime.run('original', operation, signal)).toBe(result);
  expect(runtime[operation].status).toHaveBeenCalledWith(signal);
  expect(runtime[operation].run).toHaveBeenCalledWith('original', signal);
});
it.each([
  [{ configured: false, modelCached: false, ready: false }, 'depth_model_not_configured'],
  [{ configured: true, modelCached: false, ready: false }, 'depth_model_missing'],
  [{ configured: true, modelCached: true, ready: false }, 'depth_runtime_not_ready'],
])('does not submit an original when the model is unavailable', async (status, code) => {
  runtime.depth.status.mockResolvedValue({ ...status, reason: '具体模型原因' });
  await expect(localConversionRuntime.run('original', 'depth', new AbortController().signal)).rejects.toMatchObject({ code, message: '具体模型原因' });
  expect(runtime.depth.run).not.toHaveBeenCalled();
});
it('does not start inference if canceled while querying model status', async () => {
  const controller = new AbortController();
  runtime.pose.status.mockImplementation(async () => { controller.abort(); return { ready: true, configured: true, modelCached: true }; });
  await expect(localConversionRuntime.run('original', 'pose', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(runtime.pose.run).not.toHaveBeenCalled();
});
