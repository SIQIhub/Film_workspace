const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri \'none\'; form-action \'none\'">';

export const MOTION_GRAPHIC_RATIOS = ['16:9', '9:16', '1:1', '4:3'] as const;
export const MOTION_GRAPHIC_DURATIONS = [5, 8, 12, 15] as const;

export function readMotionGraphicHtml(raw: string): string {
  return /```html\s*([\s\S]*?)```/i.exec(raw)?.[1]?.trim()
    ?? (/<!doctype html|<html[\s>]/i.test(raw) ? raw.trim() : '');
}

export function validateMotionGraphicHtml(html: unknown): string | undefined {
  if (typeof html !== 'string' || readMotionGraphicHtml(html) !== html.trim() || !/<\/html\s*>/i.test(html)
    || ['mg:play', 'mg:pause', 'mg:seek'].some(event => !html.includes(event))) return '动效需要完整 HTML，且支持播放、暂停和跳播。';
  const source = html.replace(/http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml)(?=["'])/gi, '');
  if (/https?:\/\/|(?:src|href)\s*=\s*["']?\/\/|<(?:base|embed|iframe|object|form)\b|<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i.test(source)) return '动效必须离线运行，不能跳转或加载外部资源。';
}

const frameBridge = '<script>(' + function () {
  window.addEventListener('message', async event => {
    const port = event.ports[0];
    if (event.source !== window.parent || event.data?.type !== 'mg:capture' || !port) return;
    event.stopImmediatePropagation();
    try {
      const canvas = document.querySelector('canvas');
      if (canvas?.width && canvas.height) {
        const bitmap = await createImageBitmap(canvas);
        port.postMessage(bitmap, [bitmap]);
      } else {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.querySelector('svg')?.cloneNode(true) as SVGSVGElement | undefined;
        const frame = svg ?? document.createElementNS(ns, 'svg');
        frame.setAttribute('width', String(innerWidth));
        frame.setAttribute('height', String(innerHeight));
        const styles = document.createElementNS(ns, 'style');
        styles.textContent = Array.from(document.querySelectorAll('style'), style => style.textContent).join('\n');
        frame.prepend(styles);
        if (!svg) {
          const body = document.createElementNS(ns, 'foreignObject');
          body.setAttribute('width', '100%');
          body.setAttribute('height', '100%');
          body.append(document.body.cloneNode(true));
          frame.append(body);
        }
        const image = new Image();
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(frame));
        await image.decode();
        const bitmap = await createImageBitmap(image);
        port.postMessage(bitmap, [bitmap]);
      }
    } catch {
      port.postMessage(null);
    } finally {
      port.close();
    }
  }, true);
}.toString() + ')()</script>';

export function motionGraphicDocument(html: string, capture = false): string {
  return '<!doctype html>' + policy + (capture ? frameBridge : '') + html.replace(/^\s*<!doctype[^>]*>/i, '');
}

function captureFrame(frame: Window, time: number, duration: number): Promise<ImageBitmap> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error('动效画面没有按时返回。'));
    }, 3000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      channel.port1.close();
      if (data instanceof ImageBitmap) resolve(data);
      else reject(new Error('无法读取生成动效的画面。'));
    };
    frame.postMessage({ type: 'mg:seek', time, progress: time / duration }, '*');
    frame.postMessage({ type: 'mg:capture' }, '*', [channel.port2]);
  });
}

export async function encodeMotionGraphicVideo(
  html: string, ratio: string, height: number, duration: number, transparent: boolean, background: string,
): Promise<Blob> {
  const [x, y] = ratio.split(':').map(Number);
  if (!html || !Number.isFinite(x / y) || x <= 0 || y <= 0 || !Number.isFinite(duration) || duration <= 0) {
    throw new Error('请先生成动效并设置有效的画幅和时长。');
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(height * Math.max(1, x / y) / 2) * 2;
  canvas.height = Math.round(height * Math.max(1, y / x) / 2) * 2;
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('当前环境不支持动效合成。');
  const { ALL_FORMATS, BlobSource, BufferTarget, CanvasSource, Input, Mp4OutputFormat, Output, Quality, WebMOutputFormat } = await import('mediabunny');
  const format = transparent ? new WebMOutputFormat() : new Mp4OutputFormat();
  const target = new BufferTarget();
  const output = new Output({ format, target });
  const source = new CanvasSource(canvas, { codec: transparent ? 'vp9' : 'avc',
    quality: new Quality(transparent ? { quantizer: 0 } : 'high'), alpha: transparent ? 'keep' : 'discard' });
  const fps = 30;
  output.addVideoTrack(source, { frameRate: fps });
  const iframe = document.createElement('iframe');
  iframe.sandbox.add('allow-scripts');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;left:-10000px;top:0;border:0;width:' + canvas.width + 'px;height:' + canvas.height + 'px';
  iframe.srcdoc = motionGraphicDocument(html, true);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('加载动效超时。')), 5000);
      iframe.onload = () => { clearTimeout(timer); resolve(); };
      document.body.append(iframe);
    });
    const frame = iframe.contentWindow;
    if (!frame) throw new Error('无法打开动效画面。');
    frame.postMessage({ type: 'mg:pause', progress: 0 }, '*');
    await output.start();
    for (let i = 0; i < Math.round(duration * fps); i++) {
      const bitmap = await captureFrame(frame, i / fps, duration);
      try {
        drawing.clearRect(0, 0, canvas.width, canvas.height);
        if (!transparent) {
          drawing.fillStyle = background;
          drawing.fillRect(0, 0, canvas.width, canvas.height);
        }
        drawing.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally { bitmap.close(); }
      await source.add(i / fps, 1 / fps);
    }
    await output.finalize();
    if (!target.buffer?.byteLength) throw new Error('编码未生成视频。');
    const blob = new Blob([target.buffer], { type: format.mimeType });
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || await track.getDisplayWidth() !== canvas.width || await track.getDisplayHeight() !== canvas.height
        || Math.abs(await input.computeDuration() - duration) > 1 / fps) throw new Error('视频实际规格与所选画幅或时长不一致。');
      return blob;
    } finally { input.dispose(); }
  } catch (error) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => undefined);
    throw error;
  } finally {
    iframe.remove();
  }
}
