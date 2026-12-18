"use client";

import type { Mode } from "@/lib/config";
import { LEAD, STATEMENT } from "@/lib/copy";

export type LoadStage = "locating" | "city" | "ready";

interface Props {
  /** after ENTER this is the ABOUT view (reopened from the menu) */
  entered: boolean;
  embedded: boolean;
  mode: Mode;
  loadStage: LoadStage;
  loadPct: number;
  /** GPS is slow: offer to start on the default area */
  offerSkip: boolean;
  onEnter(): void;
  onClose(): void;
  onSkipLocation(): void;
}

/** the opening screen (with the loading gate) — and the ABOUT view after entering */
export function Intro(p: Props) {
  const { entered, loadStage } = p;
  return (
    <section className={`intro ${entered ? "aboutView" : ""}`}>
      {entered && (
        <button className="aboutClose" onClick={p.onClose} aria-label="Back to the map">
          ×
        </button>
      )}
      <div className="introInner">
        <h1>
          voice <span>|</span> noise
        </h1>
        <p className="lead">{LEAD}</p>
        <ul className="introModes">
          <li>
            <b className="pin voice" />
            <span>
              <b>VOICE</b> only what the AI hears as human
            </span>
          </li>
          <li>
            <b className="pin noise" />
            <span>
              <b>NOISE</b> only what the AI throws away
            </span>
          </li>
        </ul>
        <p className="introHow">Listen live, walk &amp; record — your route becomes a line. Tap a pin to play.</p>
        <p className="notice">
          🎧 Headphones on · uses mic &amp; location · saved recordings are public
          {p.embedded && (
            <>
              {" · "}
              <a href={typeof window !== "undefined" ? window.location.href : "/"} target="_blank" rel="noopener">
                open full screen ↗
              </a>
            </>
          )}
        </p>
        <p className="modeNote">
          You enter as <b className={p.mode}>{p.mode.toUpperCase()}</b> — switch anytime at the bottom.
        </p>
        <details className="about" open={entered ? true : undefined}>
          <summary>ABOUT THE WORK</summary>
          <p>
            Noise-cancelling AI splits the city in two: what it decides is a human voice, and everything else. This archive records both
            halves — separately.
          </p>
          {STATEMENT.map((t, i) => (
            <p key={i}>{t}</p>
          ))}
          <p className="credits">
            CREDITS — 3D city model: 3D都市モデル（国土交通省 PLATEAU）を加工して作成 / Cesium ion Japan 3D Buildings · roads, railways,
            water: 出典 国土地理院ベクトルタイル (GSI Japan) · outside Japan: OpenFreeMap © OpenMapTiles © OpenStreetMap contributors ·
            buildings where PLATEAU has no data and outside Japan: © OpenStreetMap contributors (Cesium OSM Buildings) · AI filter: RNNoise
            (Xiph.Org)
          </p>
        </details>
        {entered ? (
          <button className="enter ready" onClick={p.onClose}>
            <span className="enterLabel">BACK TO THE MAP ⟶</span>
          </button>
        ) : (
          <button
            className={`enter ${loadStage === "ready" ? "ready" : "loading"}`}
            onClick={p.onEnter}
            disabled={loadStage !== "ready"}
            aria-busy={loadStage !== "ready"}
          >
            <span className="enterBar" style={{ transform: `scaleX(${loadStage === "locating" ? 0.04 : p.loadPct / 100})` }} />
            <span className="enterLabel">
              {loadStage === "locating"
                ? "SEARCHING FOR YOUR LOCATION…"
                : loadStage === "city"
                  ? `BUILDING THE CITY  ${String(p.loadPct).padStart(2, "0")}%`
                  : "ENTER ⟶"}
            </span>
          </button>
        )}
        {loadStage === "locating" && p.offerSkip && (
          <button className="skipLoc" onClick={p.onSkipLocation}>
            GPS IS SLOW HERE — START WITHOUT LOCATION
          </button>
        )}
      </div>
    </section>
  );
}
