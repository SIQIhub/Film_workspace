import { useEffect, useRef } from 'react';
import { Background, BackgroundVariant, useStoreApi } from '@xyflow/react';

const DOT_SIZE = 1.15;
const MAX_POINTER_PATCH_RADIUS = 192;
const POINTER_PATCH_GRID_RADIUS = 22;

export function CanvasBackground({ gridStep }: { gridStep: number }) {
  return (
    <>
      <Background
        id="canvas-dots"
        variant={BackgroundVariant.Dots}
        gap={gridStep}
        size={DOT_SIZE}
        bgColor="transparent"
        color="var(--canvas-grid-dot)"
      />
      <CanvasPointerGrid gridStep={gridStep} />
    </>
  );
}

function CanvasPointerGrid({ gridStep }: { gridStep: number }) {
  const patchRef = useRef<HTMLCanvasElement>(null);
  const flow = useStoreApi();

  useEffect(() => {
    const patch = patchRef.current;
    const surface = patch?.closest('.react-flow');
    if (!patch || !(surface instanceof HTMLElement)) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let pointer: { x: number; y: number } | null = null;
    let frame: number | null = null;
    let context: CanvasRenderingContext2D | null | undefined;
    let lastSize = 0;

    function paint() {
      frame = null;
      if (!pointer || !patch) return;
      context ??= patch.getContext('2d');
      if (!context) return;

      const [viewX, viewY, zoom] = flow.getState().transform;
      const pitch = gridStep * zoom;
      // Bound the number of dots drawn per frame even at the minimum zoom.
      const patchSize = Math.round(2 * Math.min(MAX_POINTER_PATCH_RADIUS, pitch * POINTER_PATCH_GRID_RADIUS));
      const center = patchSize / 2;
      const effectRadius = center * 0.8;
      const left = pointer.x - center;
      const top = pointer.y - center;
      const radius = DOT_SIZE * zoom / 2;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      const pixels = Math.round(patchSize * pixelRatio);
      if (patch.width !== pixels || patch.height !== pixels) patch.width = patch.height = pixels;
      if (patchSize !== lastSize) {
        lastSize = patchSize;
        patch.style.width = patch.style.height = `${patchSize}px`;
      }
      const style = getComputedStyle(patch);
      const dot = style.getPropertyValue('--canvas-grid-dot');
      const focusDot = style.getPropertyValue('--canvas-grid-focus');

      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, patchSize, patchSize);
      const light = context.createRadialGradient(center, center, 0, center, center, effectRadius);
      light.addColorStop(0, style.getPropertyValue('--canvas-grid-light').trim() || 'transparent');
      light.addColorStop(1, 'transparent');
      context.fillStyle = light;
      context.fillRect(0, 0, patchSize, patchSize);

      // Align the patch with React Flow's centered SVG pattern at the mask border.
      const firstX = (viewX - pitch / 2 + radius - left) % pitch;
      const firstY = (viewY - pitch / 2 + radius - top) % pitch;
      for (let y = firstY; y < patchSize; y += pitch) {
        for (let x = firstX; x < patchSize; x += pitch) {
          const dx = x - center;
          const dy = y - center;
          const distance = Math.hypot(dx, dy);
          const influence = Math.max(0, 1 - distance / effectRadius) ** 2;
          const shift = Math.min(3, pitch / 4) * influence / (distance || 1);
          context.fillStyle = dot;
          context.beginPath();
          context.arc(x + dx * shift, y + dy * shift, radius + Math.max(0.55, radius * 0.65) * influence, 0, 2 * Math.PI);
          context.fill();
          if (influence > 0) {
            context.fillStyle = focusDot;
            context.globalAlpha = influence;
            context.fill();
            context.globalAlpha = 1;
          }
        }
      }
      patch.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      patch.setAttribute('data-visible', '');
    }

    const schedulePaint = () => {
      if (pointer && frame === null) frame = requestAnimationFrame(paint);
    };
    const hide = () => {
      pointer = null;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      patch.removeAttribute('data-visible');
    };
    const move = (event: PointerEvent) => {
      if (reducedMotion?.matches || event.buttons || event.pointerType === 'touch'
        || !(event.target instanceof Element) || !event.target.matches('.react-flow__pane')) {
        hide();
        return;
      }

      const { left, top } = surface.getBoundingClientRect();
      pointer = { x: event.clientX - left, y: event.clientY - top };
      schedulePaint();
    };

    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform !== previous.transform) schedulePaint();
    });
    surface.addEventListener('pointermove', move, { passive: true });
    surface.addEventListener('pointerleave', hide);
    surface.addEventListener('pointerdown', hide);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      unsubscribe();
      surface.removeEventListener('pointermove', move);
      surface.removeEventListener('pointerleave', hide);
      surface.removeEventListener('pointerdown', hide);
      window.removeEventListener('blur', hide);
    };
  }, [flow, gridStep]);

  return <canvas ref={patchRef} className="canvas-pointer-grid" aria-hidden="true" />;
}
