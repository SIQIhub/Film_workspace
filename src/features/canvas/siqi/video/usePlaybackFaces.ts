import { useEffect, useState, type RefObject } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { detectImageFacesNative, type DetectedFaceBox } from '@/commands/faceDetect';

export function usePlaybackFaces(
  videoRef: RefObject<HTMLVideoElement | null> | null, identity: string, enabled: boolean,
  composite?: RefObject<{ time: number; read: () => string | undefined }>,
) {
  const [result, setResult] = useState<{ identity: string; faces: DetectedFaceBox[]; frame?: number }>();
  useEffect(() => {
    if (!enabled || !identity || !isTauri()) return;
    const video = videoRef?.current;
    const frameNumber = () => Math.floor((composite?.current.time ?? video?.currentTime ?? 0) * 4);
    let current = true;
    let pending = false;
    let lastSample = -1;
    let seekVersion = 0;
    const detect = async (source: string, frame: number) => {
      pending = true;
      const version = seekVersion;
      try {
        const { faces } = await detectImageFacesNative({ source });
        if (current && version === seekVersion && !video?.seeking && Math.abs(frameNumber() - frame) <= 1) {
          setResult({ identity, faces, frame });
        }
      } catch {
        if (current && version === seekVersion) setResult({ identity, faces: [] });
      } finally {
        pending = false;
        if (current) sample();
      }
    };
    const sample = () => {
      const frame = frameNumber();
      if (frame === lastSample || pending) return;
      if (composite) {
        const source = composite.current.read();
        if (source) {
          lastSample = frame;
          void detect(source, frame);
        }
        return;
      }
      if (!video?.videoWidth || !video.videoHeight || video.readyState < 2 || video.seeking) return;
      lastSample = frame;
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(320, video.videoWidth);
      canvas.height = Math.max(1, Math.round(canvas.width * video.videoHeight / video.videoWidth));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        void detect(canvas.toDataURL('image/jpeg', 0.75), frame);
      } catch {
        setResult({ identity, faces: [] });
      }
    };
    const invalidate = () => { seekVersion++; lastSample = -1; setResult(undefined); };
    const events = ['loadeddata', 'timeupdate', 'seeked'];
    video?.addEventListener('seeking', invalidate);
    events.forEach(event => video?.addEventListener(event, sample));
    const interval = composite ? window.setInterval(sample, 125) : undefined;
    sample();
    return () => {
      current = false;
      window.clearInterval(interval);
      video?.removeEventListener('seeking', invalidate);
      events.forEach(event => video?.removeEventListener(event, sample));
    };
  }, [enabled, identity, composite, videoRef]);
  const video = videoRef?.current;
  const fresh = result?.frame !== undefined && !video?.seeking
    && Math.abs(Math.floor((composite?.current.time ?? video?.currentTime ?? 0) * 4) - result.frame) <= 1;
  return enabled && fresh && result?.identity === identity ? result.faces : undefined;
}
