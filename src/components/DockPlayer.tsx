"use client";

import { fmtDate } from "@/lib/format";
import type { Recording } from "@/lib/recordings";
import { ACCENT_HEX } from "@/three/theme";
import { SeekBar } from "./Waveform";

interface Props {
  rec: Recording;
  playing: boolean;
  loading: boolean;
  progress: number;
  onToggle(): void;
  onSeek(f: number, final: boolean): void;
  onClose(): void;
}

/** phones: the bottom dock turns into this player while a recording is open (the map stays visible) */
export function DockPlayer({ rec, playing, loading, progress, onToggle, onSeek, onClose }: Props) {
  return (
    <div className={`dockPlayer ${rec.mode}`}>
      <div className="dpHead">
        <span className="chip" style={{ background: ACCENT_HEX[rec.mode] }}>
          {rec.mode.toUpperCase()}
        </span>
        <b className="dpTitle">{rec.title}</b>
        <button className="dpClose" onClick={onClose} aria-label="Close player">
          ×
        </button>
      </div>
      <div className="dpMeta">
        {fmtDate(rec.createdAt)} · {rec.distance}M{rec.description ? ` · ${rec.description}` : ""}
      </div>
      <div className="dpRow">
        <button className="dpPlay" onClick={onToggle} disabled={loading} aria-label={playing ? "Pause" : "Play"} style={{ background: ACCENT_HEX[rec.mode] }}>
          {loading ? "…" : playing ? "❚❚" : "▶"}
        </button>
        <SeekBar levels={rec.levels} progress={progress} duration={rec.duration} color={ACCENT_HEX[rec.mode]} onSeek={onSeek} />
      </div>
      <p className="dpNote">MIC RETURN MUTED WHILE A RECORDING IS OPEN</p>
    </div>
  );
}
