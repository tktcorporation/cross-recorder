import type { FloatingState } from "@shared/floating.js";

export type FloatingColors = {
  surface: string;
  border: string;
  shadow: string;
  text: string;
  recording: string;
  meeting: string;
};

/** Canvas cannot use CSS variables directly, so resolve the floating tokens on the element. */
export function readFloatingColors(element: Element): FloatingColors {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(`--floating-${name}`).trim();
  return {
    surface: token("surface"),
    border: token("border"),
    shadow: token("shadow"),
    text: token("text"),
    recording: token("recording"),
    meeting: token("meeting"),
  };
}

// Repaint the whole transparent surface even when only the level changes.
// A meter-only update can leave stale edges after the floating window reopens.
export function paintLiveBar(
  ctx: CanvasRenderingContext2D, dpr: number, mode: FloatingState["mode"],
  clock: string, samples: readonly number[], reducedMotion: boolean,
  colors: FloatingColors,
) {
  const { canvas } = ctx;
  const width = Math.round(176 * dpr);
  const height = Math.round(54 * dpr);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.setTransform(width / 176, 0, 0, height / 54, 0, 0);
  ctx.clearRect(0, 0, 176, 54);

  ctx.beginPath();
  ctx.roundRect(10.5, 10.5, 155, 33, 16.5);
  ctx.save();
  ctx.shadowColor = colors.shadow;
  ctx.shadowBlur = 4 * dpr;
  ctx.shadowOffsetY = dpr;
  ctx.fillStyle = colors.surface;
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = colors.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const compact = clock.length > 5;
  const waveWidth = reducedMotion ? 0 : compact ? 28 : 52;
  const clockWidth = compact ? Math.min(80, 60 + (clock.length - 8) * 8) : 36;
  // Center the 7px recording dot, optional wave and timer with 11px gaps.
  const left = (176 - 18 - (waveWidth ? waveWidth + 11 : 0) - clockWidth) / 2;
  ctx.beginPath();
  ctx.arc(left + 3.5, 27, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = colors.recording;
  ctx.fill();

  if (waveWidth) {
    const center = compact ? 3 : 6;
    ctx.beginPath();
    for (let index = 0; index <= center * 2; index++) {
      const age = Math.abs(index - center);
      const amplitude = (samples[age] ?? 0) * (10 - 6 * age / center);
      const x = left + 18 + index * 4 + 2;
      ctx.moveTo(x, 27 - amplitude);
      ctx.lineTo(x, 27 + amplitude + 0.1);
    }
    ctx.strokeStyle = mode === "meeting" ? colors.meeting : colors.recording;
    ctx.lineWidth = 2.25;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  ctx.fillStyle = colors.text;
  ctx.font = '550 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = "center";
  ctx.fillText(clock, 176 - left - clockWidth / 2, 32, clockWidth + 4);
}
