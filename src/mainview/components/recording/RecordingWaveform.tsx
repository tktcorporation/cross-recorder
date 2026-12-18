import { useEffect, useRef } from "react";

type RecordingWaveformProps = {
  micLevel: number;
  systemLevel: number;
  isRecording: boolean;
};

// Idle is a static dotted illustration. A live trace always uses measured audio.
function drawIdle(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
) {
  const mid = height / 2;
  const points = Math.floor(width / 4);
  for (let i = 0; i <= points; i++) {
    const x = i / points;
    const envelope = Math.sin(Math.PI * x) ** 3;
    for (let j = 0; j < 11; j++) {
      const t = (j - 5) / 5;
      const wave = Math.sin(x * 13.5 + t * 2.2) * Math.cos(9 * x - t * 1.4);
      const y = mid + mid * envelope * (wave * 0.72 + 0.21 * t + 0.09);
      ctx.globalAlpha =
        (0.04 + 0.96 * Math.sin(Math.PI * x)) * (1 - 0.72 * Math.abs(t));
      ctx.beginPath();
      ctx.arc(width * x, y, 0.85, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export function RecordingWaveform({
  micLevel,
  systemLevel,
  isRecording,
}: RecordingWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const peak = useRef(0);
  const latest = useRef(0);
  latest.current = Math.max(micLevel, systemLevel);
  peak.current = Math.max(peak.current, latest.current);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const history = new Float32Array(100);

    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 4 || !height) return;
      ctx.clearRect(0, 0, width, height);
      const color = getComputedStyle(canvas).color;
      ctx.fillStyle = color;

      if (!isRecording) {
        drawIdle(ctx, width, height);
        return;
      }

      // Each peak travels outwards from the center. Silence is a dotted baseline.
      const count = Math.floor(width / 10);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      for (let i = -count; i <= count; i++) {
        const age = Math.abs(i);
        const taper = Math.cos((Math.PI * age) / (2 * (count + 1)));
        const amplitude = Math.sqrt(history[age] ?? 0) * taper;
        const x = width / 2 + i * 5;
        const half = Math.max(0.1, amplitude * height * 0.46);
        ctx.globalAlpha = 0.15 + 0.85 * taper;
        ctx.beginPath();
        ctx.moveTo(x, height / 2 - half);
        ctx.lineTo(x, height / 2 + half);
        ctx.stroke();
      }
    };

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const timer = isRecording
      ? setInterval(() => {
          history.copyWithin(1, 0);
          history[0] = Math.min(1, peak.current);
          peak.current = latest.current;
          draw();
        }, 50)
      : undefined;
    return () => {
      observer.disconnect();
      clearInterval(timer);
      peak.current = 0;
    };
  }, [isRecording]);

  return (
    <canvas
      ref={canvasRef}
      className="audio-trace"
      aria-label={isRecording ? "Recording waveform" : undefined}
      aria-hidden={!isRecording}
    />
  );
}
