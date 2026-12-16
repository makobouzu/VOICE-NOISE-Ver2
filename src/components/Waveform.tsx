"use client";

import { useCallback, useEffect, useRef } from "react";

const fmt = (s: number) => {
  const v = Math.max(0, s);
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(Math.floor(v % 60)).padStart(2, "0")}`;
};

/**
 * Waveform seek bar: tap or drag anywhere to jump to that time.
 * `onSeek(fraction)` is called continuously while dragging.
 */
export function SeekBar({
  levels,
  progress,
  duration,
  color,
  onSeek,
}: {
  levels: number[];
  progress: number;
  duration: number;
  color: string;
  onSeek?: (fraction: number, final: boolean) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio);
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const fg = getComputedStyle(c).color;
    const n = Math.max(1, levels.length);
    const bars = Math.max(1, Math.min(n, Math.floor(w / 3)));
    for (let i = 0; i < bars; i++) {
      const a = Math.floor((i / bars) * n);
      const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * n));
      let m = levels.length ? 0 : 0.15;
      for (let k = a; k < b; k++) m = Math.max(m, levels[k] ?? 0);
      const bh = Math.max(2, Math.sqrt(m) * h * 0.9);
      const played = i / bars <= progress;
      g.fillStyle = played ? color : fg;
      g.globalAlpha = played ? 1 : 0.3;
      g.fillRect(i * (w / bars), (h - bh) / 2, Math.max(1, w / bars - 1), bh);
    }
    // playhead
    g.globalAlpha = 1;
    g.fillStyle = color;
    g.fillRect(Math.min(w - 2, progress * w), 0, 2, h);
  }, [levels, progress, color]);

  const fracAt = useCallback((clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  }, []);

  return (
    <div className="seek">
      <canvas
        ref={ref}
        className="waveform"
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(progress * duration)}
        tabIndex={0}
        onPointerDown={(e) => {
          if (!onSeek) return;
          dragging.current = true;
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          onSeek(fracAt(e.clientX), false);
        }}
        onPointerMove={(e) => dragging.current && onSeek?.(fracAt(e.clientX), false)}
        onPointerUp={(e) => {
          if (!dragging.current) return;
          dragging.current = false;
          onSeek?.(fracAt(e.clientX), true);
        }}
        onKeyDown={(e) => {
          if (!onSeek || !duration) return;
          const step = 5 / duration;
          if (e.key === "ArrowRight") onSeek(Math.min(1, progress + step), true);
          if (e.key === "ArrowLeft") onSeek(Math.max(0, progress - step), true);
        }}
      />
      <div className="seekTimes">
        <span>{fmt(progress * duration)}</span>
        <span>{fmt(duration)}</span>
      </div>
    </div>
  );
}
