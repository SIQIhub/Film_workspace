import { readMediaBlob, waitForMediaTask } from '../../application/media/resources';

/** Reads the original container with the existing media runtime; no decode, model or cloud upload. */
export async function readVideoProcessingMetadata(source: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const bunny = await waitForMediaTask(import('mediabunny'), signal);
  const input = new bunny.Input({ source: new bunny.BlobSource(await readMediaBlob(source, signal)), formats: bunny.ALL_FORMATS });
  const abort = () => input.dispose();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const video = await waitForMediaTask(input.getPrimaryVideoTrack(), signal);
    if (!video) throw new Error('原件没有可读取的视频轨道');
    const [durationSeconds, width, height] = await waitForMediaTask(Promise.all([
      input.computeDuration(), video.getDisplayWidth(), video.getDisplayHeight(),
    ]), signal);
    if (![durationSeconds,width,height].every(value => Number.isFinite(value) && value > 0)) throw new Error('原片时长或尺寸无效');
    return { durationSeconds, width, height };
  } finally { signal?.removeEventListener('abort', abort); input.dispose(); }
}
