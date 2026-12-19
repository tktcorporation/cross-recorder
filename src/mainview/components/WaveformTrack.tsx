import { useCallback, useEffect, useRef } from "react";
import { formatPlaybackTime } from "../lib/format.js";

export const SKIP_SECONDS = 5;

const BAR_WIDTH = 2;
const BAR_GAP = 1;
const MIN_BAR_HEIGHT = 2;

/** CSS変数が取得できなかった場合のフォールバック値 */
const FALLBACK_PLAYED_COLOR = "hsl(217, 91%, 60%)";
const FALLBACK_UNPLAYED_COLOR = "hsl(217, 33%, 20%)";

type Props = {
  label: string;
  bars: number[];
  progress: number; // 0〜1
  height: number;
  duration: number;
  onSkip: (seconds: number) => void;
  onPlayPause: () => void;
  onSeek: (progress: number) => void;
};

export function WaveformTrack({ label, bars, progress, height, duration, onSeek, onSkip, onPlayPause }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const playedColorRef = useRef(FALLBACK_PLAYED_COLOR);
  const unplayedColorRef = useRef(FALLBACK_UNPLAYED_COLOR);

  /** CSS変数から再生済み・未再生の色を取得する */
  const resolveColors = useCallback(() => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const playback = style.getPropertyValue("--playback").trim();
    const border = style.getPropertyValue("--border").trim();
    if (playback) playedColorRef.current = `hsl(${playback})`;
    if (border) unplayedColorRef.current = `hsl(${border})`;
  }, []);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const displayWidth = canvas.clientWidth;
    const displayHeight = canvas.clientHeight;

    canvas.width = displayWidth * dpr;
    canvas.height = displayHeight * dpr;
    ctx.scale(dpr, dpr);

    ctx.clearRect(0, 0, displayWidth, displayHeight);

    const centerY = displayHeight / 2;
    const maxBarHeight = displayHeight - 4;
    const progressX = progress * displayWidth;

    for (let i = 0; i < bars.length; i++) {
      const x = i * (BAR_WIDTH + BAR_GAP);
      if (x > displayWidth) break;

      const barHeight = Math.max(MIN_BAR_HEIGHT, bars[i]! * maxBarHeight);
      const halfBar = barHeight / 2;

      ctx.fillStyle = x < progressX ? playedColorRef.current : unplayedColorRef.current;
      ctx.beginPath();
      ctx.roundRect(x, centerY - halfBar, BAR_WIDTH, barHeight, 1);
      ctx.fill();
    }
  }, [bars, progress]);

  useEffect(() => {
    resolveColors();
    draw();
  }, [draw, resolveColors]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const clickX = e.clientX - rect.left;
      const newProgress = Math.max(0, Math.min(1, clickX / rect.width));
      onSeek(newProgress);
    },
    [onSeek],
  );

  return (
    <div ref={containerRef} className="flex flex-col">
      <span className="mb-1 text-[10px] font-medium tracking-wide text-muted-foreground">
        {label}
      </span>
      <canvas
        ref={canvasRef}
        onClick={handleClick}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return;
          switch (event.key) {
            case "ArrowLeft":
            case "ArrowDown": onSkip(-SKIP_SECONDS); break;
            case "ArrowRight":
            case "ArrowUp": onSkip(SKIP_SECONDS); break;
            case "Home": onSeek(0); break;
            case "End": onSeek(1); break;
            case " ":
              if (!event.repeat) onPlayPause();
              break;
            default: return;
          }
          event.preventDefault();
        }}
        className="w-full cursor-pointer rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        style={{ height }}
        tabIndex={0}
        role="slider"
        aria-label={`${label} waveform`}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuetext={`${formatPlaybackTime(progress * duration)} of ${formatPlaybackTime(duration)}`}
        aria-valuemin={0}
        aria-valuemax={100}
      />
    </div>
  );
}
