"use client";

import { distanceM } from "@/lib/geo";
import { fmtDate, fmtTime, hhmm } from "@/lib/format";
import type { OutboxStatus } from "@/lib/outbox";
import type { Recording } from "@/lib/recordings";
import type { Filter } from "@/three/CityScene";

interface Props {
  onClose(): void;
  onAbout(): void;
  outbox: OutboxStatus;
  onRetry(): void;
  saver: boolean;
  onSaver(on: boolean): void;
  /** total input gain reported by the mic (automatic × manual) */
  autoGain: number;
  trim: number;
  onTrim(db: number): void;
  filter: Filter;
  onFilter(f: Filter): void;
  counts: Record<Filter, number>;
  emptyNote: boolean;
  recs: Recording[];
  selectedId: string | null;
  onSelect(id: string): void;
  fix: { lat: number; lng: number } | null;
  /** listen-only embed: no microphone, so no sensitivity setting */
  listenOnly?: boolean;
}

/** ≡ menu: about, uploads waiting, battery saver, mic sensitivity, archive filter and list */
export function MenuSheet(p: Props) {
  const { outbox, trim } = p;
  return (
    <>
    {/* tap outside the menu to close it */}
    <div className="menuScrim" onClick={p.onClose} aria-hidden />
    <section className="sheet list" role="dialog" aria-label="Menu">
      <header>
        <h3>MENU</h3>
        <button className="close" onClick={p.onClose} aria-label="Close">
          ×
        </button>
      </header>
      <button className="menuAbout" onClick={p.onAbout}>
        <span>ABOUT THE WORK</span>
        <i>→</i>
      </button>
      {outbox.pending > 0 && (
        <div className="menuOutbox">
          <span>
            ⇪ {outbox.pending} WAITING TO UPLOAD
            {outbox.limitedUntil ? ` · LIMIT UNTIL ${hhmm(outbox.limitedUntil)}` : outbox.lastError ? " · OFFLINE?" : ""}
          </span>
          <button onClick={p.onRetry}>RETRY NOW</button>
        </div>
      )}
      <div className="menuSaver">
        <h4 className="menuLabel">
          BATTERY SAVER
          <span>30 FPS · LIGHTER CITY</span>
        </h4>
        <button className={p.saver ? "on" : ""} onClick={() => p.onSaver(!p.saver)} aria-pressed={p.saver}>
          {p.saver ? "ON" : "OFF"}
        </button>
      </div>
      {!p.listenOnly && (
      <div className="menuSens">
        <h4 className="menuLabel">
          MIC SENSITIVITY
          <span>
            AUTO{p.autoGain > 0 ? ` ×${(p.autoGain / Math.pow(10, trim / 20)).toFixed(1)}` : ""}
            {trim !== 0 ? ` · ${trim > 0 ? "+" : ""}${trim} dB` : ""}
          </span>
        </h4>
        <div className="sensRow">
          <span>LOW</span>
          <input
            type="range"
            min={-12}
            max={12}
            step={1}
            value={trim}
            onChange={(e) => p.onTrim(Number(e.target.value))}
            aria-label="Microphone sensitivity, decibels on top of the automatic level"
          />
          <span>HIGH</span>
          {trim !== 0 && (
            <button className="sensReset" onClick={() => p.onTrim(0)}>
              AUTO
            </button>
          )}
        </div>
      </div>
      )}
      <h4 className="menuLabel">ARCHIVE — show on map</h4>
      <nav className="seg menuFilter" aria-label="Filter recordings">
        {(["all", "voice", "noise"] as Filter[]).map((f) => (
          <button key={f} className={p.filter === f ? "on" : ""} onClick={() => p.onFilter(f)}>
            {f !== "all" && <b className={`pin ${f}`} />}
            {f.toUpperCase()}
            <i>{p.counts[f]}</i>
          </button>
        ))}
      </nav>
      {p.emptyNote && <p className="muted">Firebase not configured — archive is empty.</p>}
      <ul>
        {p.recs.map((r) => (
          <li key={r.id}>
            <button onClick={() => p.onSelect(r.id)} className={r.id === p.selectedId ? "on" : ""}>
              <b className={`pin ${r.mode}`} />
              <span className="t">{r.title}</span>
              <span className="m">
                {fmtDate(r.createdAt)} · {fmtTime(r.duration)}
                {p.fix ? ` · ${(distanceM(p.fix, r.path[0]) / 1000).toFixed(1)}KM` : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
    </>
  );
}
