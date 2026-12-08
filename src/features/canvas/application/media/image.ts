import { canvasToPng, readMediaBlob, waitForMediaTask } from './resources';
import { checkMediaEditAbort, MediaEditError, type MediaEditCapability, type MediaEditOperation, type MediaEditOptions, type ProcessedMedia } from './types';

export function getTransformedImageDimensions(width: number, height: number, rotate: 0 | 90 | 180 | 270): { width: number; height: number } {
  return rotate === 90 || rotate === 270 ? { width: height, height: width } : { width, height };
}

async function decodeImage(blob: Blob, signal?: AbortSignal): Promise<{ image: CanvasImageSource; width: number; height: number; close(): void }> {
  checkMediaEditAbort(signal);
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap;
    try { bitmap = await waitForMediaTask(createImageBitmap(blob), signal, (late) => late.close()); }
    catch (cause) { checkMediaEditAbort(signal); throw new MediaEditError('no-image-decoder', { cause }); }
    if (signal?.aborted) { bitmap.close(); checkMediaEditAbort(signal); }
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  if (typeof Image === 'undefined') throw new MediaEditError('no-image-decoder');
  const image = new Image();
  const url = URL.createObjectURL(blob);
  let abort = () => { image.src = ''; };
  // Image loading must work on WebKit versions predating Promise.withResolvers.
  const promise = new Promise<void>((resolve, reject) => {
    abort = () => { image.src = ''; reject(new MediaEditError('aborted')); };
    image.onload = () => resolve();
    image.onerror = () => reject(new MediaEditError('no-image-decoder'));
    signal?.addEventListener('abort', abort, { once: true });
    image.src = url;
  });
  try {
    await promise;
    checkMediaEditAbort(signal);
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => { image.src = ''; URL.revokeObjectURL(url); } };
  } catch (error) { image.src = ''; URL.revokeObjectURL(url); throw error; }
  finally { image.onload = null; image.onerror = null; signal?.removeEventListener('abort', abort); }
}


export async function getImageEditCapability(source?: string, options: MediaEditOptions = {}): Promise<MediaEditCapability> {
  if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') return { supported: false, reason: 'no-canvas' };
  if (!source) return { supported: true };
  try {
    const decoded = await decodeImage(await readMediaBlob(source, options.signal), options.signal);
    try { return { supported: decoded.width > 0 && decoded.height > 0, reason: decoded.width > 0 && decoded.height > 0 ? undefined : 'no-image-decoder' }; }
    finally { decoded.close(); }
  } catch (cause) { return { supported: false, reason: cause instanceof MediaEditError ? cause.code : 'no-image-decoder' }; }
}
export async function processImageEdit(source: string, operation: Extract<MediaEditOperation, { kind: 'image.transform' | 'image.resize' | 'image.grid' }>, options: MediaEditOptions): Promise<ProcessedMedia> {
  const decoded = await decodeImage(await readMediaBlob(source, options.signal), options.signal);
  let canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
  try {
    if (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined') throw new MediaEditError('no-canvas');
    canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    if (operation.kind === 'image.grid') {
      if (operation.columns > decoded.width || operation.rows > decoded.height) throw new MediaEditError('invalid-range');
      const outputs: ProcessedMedia['outputs'] = [];
      for (let row = 0; row < operation.rows; row++) {
        for (let column = 0; column < operation.columns; column++) {
          checkMediaEditAbort(options.signal);
          const x = Math.floor(decoded.width * column / operation.columns);
          const y = Math.floor(decoded.height * row / operation.rows);
          const width = Math.floor(decoded.width * (column + 1) / operation.columns) - x;
          const height = Math.floor(decoded.height * (row + 1) / operation.rows) - y;
          canvas.width = width; canvas.height = height;
          const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
          if (!context) throw new MediaEditError('no-canvas');
          context.drawImage(decoded.image, x, y, width, height, 0, 0, width, height);
          const blob = await waitForMediaTask(canvasToPng(canvas), options.signal);
          outputs.push({ kind: 'image', blob, width, height });
        }
      }
      return { processing: 'image-transform', outputs };
    }
    const { width, height } = operation.kind === 'image.resize' ? operation : getTransformedImageDimensions(decoded.width, decoded.height, operation.rotate);
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new MediaEditError('no-canvas');
    if (operation.kind === 'image.resize') {
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.image, 0, 0, width, height);
    } else {
      context.translate(width / 2, height / 2);
      context.scale(operation.flipX ? -1 : 1, operation.flipY ? -1 : 1);
      context.rotate(operation.rotate * Math.PI / 180);
      context.drawImage(decoded.image, -decoded.width / 2, -decoded.height / 2);
    }
    checkMediaEditAbort(options.signal);
    const blob = await waitForMediaTask(canvasToPng(canvas), options.signal);
    checkMediaEditAbort(options.signal);
    return { processing: 'image-transform', outputs: [{ kind: 'image', blob, width, height }] };
  } finally {
    decoded.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
}
