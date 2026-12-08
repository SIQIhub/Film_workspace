/**
 * Frame-accurate timecode, logarithmic timeline zoom (`10..300 px/s`, default `60`),
 * and deterministic waveform/filmstrip helpers for Clip Studio.
 */

export const MIN_TIMELINE_PX_PER_SEC = 10;
export const MAX_TIMELINE_PX_PER_SEC = 300;
export const DEFAULT_TIMELINE_PX_PER_SEC = 60;

export function formatTimecodeHMSF(seconds: number, fps: number = 30): string {
  const safeSec = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const safeFps = Math.max(1, Math.round(fps));
  const totalFrames = Math.round(safeSec * safeFps);
  const frames = totalFrames % safeFps;
  const totalWholeSeconds = Math.floor(totalFrames / safeFps);
  const secs = totalWholeSeconds % 60;
  const mins = Math.floor(totalWholeSeconds / 60) % 60;
  const hours = Math.floor(totalWholeSeconds / 3600);
  return [
    String(hours).padStart(2, '0'),
    String(mins).padStart(2, '0'),
    String(secs).padStart(2, '0'),
    String(frames).padStart(2, '0'),
  ].join(':');
}

export function formatTimecodeMSF(seconds: number, fps: number = 30): string {
  const safeSec = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const safeFps = Math.max(1, Math.round(fps));
  const totalFrames = Math.round(safeSec * safeFps);
  const frames = totalFrames % safeFps;
  const totalWholeSeconds = Math.floor(totalFrames / safeFps);
  const secs = totalWholeSeconds % 60;
  const mins = Math.floor(totalWholeSeconds / 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frames).padStart(2, '0')}`;
}

export function formatRulerTick(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Logarithmic mapping between slider value `[0..100]` and timeline scale `[10..300] px/s`.
 */
export function zoomSliderToPxPerSec(sliderValue: number): number {
  const t = Math.min(100, Math.max(0, sliderValue)) / 100;
  const ratio = MAX_TIMELINE_PX_PER_SEC / MIN_TIMELINE_PX_PER_SEC;
  const raw = MIN_TIMELINE_PX_PER_SEC * Math.pow(ratio, t);
  return Math.round(raw * 10) / 10;
}

export function pxPerSecToZoomSlider(pxPerSec: number): number {
  const clamped = Math.min(MAX_TIMELINE_PX_PER_SEC, Math.max(MIN_TIMELINE_PX_PER_SEC, pxPerSec));
  const ratio = MAX_TIMELINE_PX_PER_SEC / MIN_TIMELINE_PX_PER_SEC;
  const t = Math.log(clamped / MIN_TIMELINE_PX_PER_SEC) / Math.log(ratio);
  return Math.round(t * 100);
}

export function stepZoomPxPerSec(current: number, direction: 'in' | 'out'): number {
  const slider = pxPerSecToZoomSlider(current);
  const nextSlider = direction === 'in' ? Math.min(100, slider + 12) : Math.max(0, slider - 12);
  return zoomSliderToPxPerSec(nextSlider);
}

/**
 * Generates deterministic pseudo-waveform peaks from a clip/media identifier when
 * decoded PCM peaks are not yet cached, so every clip renders a crisp Studio-style waveform bar.
 */
const waveformCache = new Map<string, number[]>();

export function getDeterministicWaveformPeaks(seed: string, barCount: number = 36): number[] {
  const cacheKey = `${seed}:${barCount}`;
  const cached = waveformCache.get(cacheKey);
  if (cached) return cached;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < barCount; i += 1) {
    hash ^= i + 0x9e3779b9;
    hash = Math.imul(hash, 2246822519);
    const normalized = ((hash >>> 0) % 1000) / 1000;
    const envelope = Math.sin(((i + 1) / (barCount + 1)) * Math.PI);
    peaks.push(Math.max(0.16, Math.min(0.96, 0.22 + normalized * 0.58 + envelope * 0.2)));
  }
  if (waveformCache.size > 500) waveformCache.clear();
  waveformCache.set(cacheKey, peaks);
  return peaks;
}
