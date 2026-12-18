"use client";

import type { Mode } from "@/lib/config";
import { fmtTime, hhmm } from "@/lib/format";
import { pathLength } from "@/lib/geo";
import { LIMIT, remaining, WINDOW_MS, type LimitState } from "@/lib/ratelimit";
import type { PathPoint } from "@/lib/recordings";
import { ACCENT_HEX } from "@/three/theme";
import { SeekBar } from "./Waveform";

interface Props {
  result: { mode: Mode; duration: number; path: PathPoint[]; levels: number[] };
  progress: number;
  playing: boolean;
  onSeek(f: number, final: boolean): void;
  onPreview(): void;
  title: string;
  onTitle(v: string): void;
  desc: string;
  onDesc(v: string): void;
  /** this person's posting window, to say how many uploads are left this hour */
  limit: LimitState | null;
  saving: boolean;
  onDiscard(): void;
  onDownload(): void;
  onSave(): void;
}

/** after recording: listen back, name it, then archive (or keep the file / discard) */
export function SaveDialog(p: Props) {
  const { result } = p;
  const left = remaining(p.limit, Date.now());
  return (
    <section className="modal">
      <div className={`dialog ${result.mode}`}>
        <div className="chip" style={{ background: ACCENT_HEX[result.mode] }}>
          {result.mode.toUpperCase()} · {fmtTime(result.duration)} · {pathLength(result.path).toFixed(0)}M
        </div>
        <SeekBar levels={result.levels} progress={p.progress} duration={result.duration} color={ACCENT_HEX[result.mode]} onSeek={p.onSeek} />
        <button className="ghost" onClick={p.onPreview}>
          {p.playing ? "❚❚ PAUSE" : "▶ PREVIEW"}
        </button>
        <label>
          TITLE
          <input value={p.title} maxLength={80} onChange={(e) => p.onTitle(e.target.value)} />
        </label>
        <label>
          DESCRIPTION
          <textarea value={p.desc} maxLength={500} rows={3} onChange={(e) => p.onDesc(e.target.value)} />
        </label>
        <p className={`limitInfo ${left === 0 ? "full" : ""}`}>
          {left > 0
            ? `${left} OF ${LIMIT} UPLOADS LEFT THIS HOUR`
            : `${LIMIT} UPLOADS THIS HOUR — THIS ONE WAITS ON YOUR DEVICE UNTIL ${p.limit ? hhmm(p.limit.windowStart + WINDOW_MS) : "LATER"}`}
        </p>
        <p className="notice">
          Saved recordings are public, with their route. Don&apos;t publish private conversations or anything that identifies a person
          without consent.
        </p>
        <div className="actions">
          <button className="ghost" onClick={p.onDiscard} disabled={p.saving}>
            DISCARD
          </button>
          <button className="ghost" onClick={p.onDownload}>
            SAVE FILE
          </button>
          <button className="primary" onClick={p.onSave} disabled={p.saving}>
            {p.saving ? "UPLOADING…" : "ARCHIVE ⟶"}
          </button>
        </div>
      </div>
    </section>
  );
}
