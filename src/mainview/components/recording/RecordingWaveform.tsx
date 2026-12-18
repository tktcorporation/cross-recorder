import { useEffect, useRef } from "react";

type RecordingWaveformProps = {
  micLevel: number;
  systemLevel: number;
};

export function RecordingWaveform({
  micLevel,
  systemLevel,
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
      // Leave the center free for the stop button. The freshest peak
      // sits at its edge, with older samples moving outwards.
      const radius = height / 2 + 18;
      const count = Math.floor((width / 2 - radius) / 5);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      for (let age = 0; age <= count; age++) {
        const taper = Math.cos((Math.PI * age) / (2 * (count + 1)));
        const amplitude = Math.sqrt(history[age] ?? 0) * taper;
        const offset = radius + age * 5;
        const half = Math.max(0.1, amplitude * height * 0.46);
        ctx.globalAlpha = 0.15 + 0.85 * taper;
        ctx.beginPath();
        ctx.moveTo(width / 2 - offset, height / 2 - half);
        ctx.lineTo(width / 2 - offset, height / 2 + half);
        ctx.moveTo(width / 2 + offset, height / 2 - half);
        ctx.lineTo(width / 2 + offset, height / 2 + half);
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

    const timer = setInterval(() => {
      history.copyWithin(1, 0);
      history[0] = Math.min(1, peak.current);
      peak.current = latest.current;
      draw();
    }, 50);
    return () => {
      observer.disconnect();
      clearInterval(timer);
      peak.current = 0;
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="audio-trace"
      aria-label="Recording waveform"
    />
  );
}
