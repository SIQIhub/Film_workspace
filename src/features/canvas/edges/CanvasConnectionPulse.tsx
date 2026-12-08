import { useId } from 'react';

const DARK_PAUSE_SECONDS = 0.1;

export function CanvasConnectionPulse({ path, sweepDuration = 1.9 }: { path: string; sweepDuration?: number }) {
  const id = useId();
  const track = `${id}-track`;
  const light = `${id}-light`;
  const mask = `${id}-mask`;
  const period = sweepDuration + DARK_PAUSE_SECONDS;
  const sweepEnd = sweepDuration / period;
  const duration = `${period}s`;

  return (
    <>
      <defs>
        <path id={track} d={path} />
        <radialGradient id={light}>
          <stop offset="0" stopColor="white" />
          <stop offset="0.38" stopColor="white" stopOpacity={0.62} />
          <stop offset="0.72" stopColor="white" stopOpacity={0.17} />
          <stop offset="1" stopColor="white" stopOpacity={0} />
        </radialGradient>
        <mask id={mask} x="-25%" y="-25%" width="150%" height="150%">
          <circle r={64} fill={`url(#${light})`} opacity={0}>
            <animateMotion
              dur={duration}
              calcMode="linear"
              keyPoints="0;1;1"
              keyTimes={`0;${sweepEnd};1`}
              repeatCount="indefinite"
            >
              <mpath href={`#${track}`} />
            </animateMotion>
            <animate
              attributeName="opacity"
              dur={duration}
              repeatCount="indefinite"
              keyTimes={`0;${0.16 * sweepEnd};${0.7 * sweepEnd};${sweepEnd};1`}
              values="0;1;1;0;0"
            />
          </circle>
        </mask>
      </defs>
      <g mask={`url(#${mask})`}>
        {/* Keep an area for the mask even when the path is perfectly horizontal or vertical. */}
        <use href={`#${track}`} transform="translate(32 32)" opacity={0} />
        <use href={`#${track}`} className="canvas-wire-light__stroke" />
      </g>
    </>
  );
}
