"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { audioCtx } from "@/audio/context";
import { listMics, LiveInput, savedTrim, storeTrim, type CaptureResult, type LiveStats, type MicInfo } from "@/audio/live";
import { Player } from "@/audio/player";
import { LEVEL_HZ, MAX_RECORD_SEC, type Mode } from "@/lib/config";
import { LEAD, STATEMENT } from "@/lib/copy";
import { demoRecordings } from "@/lib/demo";
import { firebaseEnabled } from "@/lib/firebase";
import { distanceM, fmtCoord, getOrigin, pathLength, toLatLng } from "@/lib/geo";
import { LocationService, type Fix, type LocStatus } from "@/lib/location";
import { saveRecording, subscribeRecordings, type PathPoint, type Recording } from "@/lib/recordings";
import { PathTracker } from "@/lib/tracker";
import { CityScene, type Filter, type SceneStats } from "@/three/CityScene";
import { ACCENT_HEX } from "@/three/theme";
import { SeekBar } from "./Waveform";

type RecState = "idle" | "starting" | "recording" | "review" | "saving";
type Sheet = "none" | "list" | "detail";

const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
};
const fmtDate = (d: Date) =>
  d.toLocaleString("en-GB", { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" }).toUpperCase();
const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};
/** re-centre the world when something is farther than this from the current origin */
const RECENTER_M = 3000;

export default function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CityScene | null>(null);
  const liveRef = useRef<LiveInput | null>(null);
  const locRef = useRef<LocationService | null>(null);
  const trackerRef = useRef<PathTracker | null>(null);
  const playerRef = useRef<Player | null>(null);
  const levelsRef = useRef<number[]>([]);
  const peakRef = useRef(0);
  // no fixed default: every visit starts in VOICE or NOISE at random
  const [initialMode] = useState<Mode>(() => {
    const m = (window as unknown as { __vnMode?: Mode }).__vnMode;
    return m === "voice" || m === "noise" ? m : Math.random() < 0.5 ? "voice" : "noise";
  });
  const modeRef = useRef<Mode>(initialMode);
  const wakeRef = useRef<{ release(): Promise<void> } | null>(null);

  const [entered, setEntered] = useState(false);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [filter, setFilter] = useState<Filter>("all");
  const [recs, setRecs] = useState<Recording[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>("none");

  const [micReady, setMicReady] = useState(false);
  const [mics, setMics] = useState<MicInfo[]>([]);
  const [micId, setMicId] = useState("");
  const [monitor, setMonitor] = useState(true);
  const [stats, setStats] = useState<LiveStats>({ vad: 0, voice: false, inRms: 0, outRms: 0, gain: 1 });
  // manual mic sensitivity (dB) on top of the automatic level; remembered on this device
  const [trim, setTrimState] = useState(0);
  useEffect(() => setTrimState(savedTrim()), []);
  const changeTrim = useCallback((db: number) => {
    setTrimState(db);
    if (liveRef.current) liveRef.current.setTrim(db);
    else storeTrim(db);
  }, []);
  const [recState, setRecState] = useState<RecState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [livePath, setLivePath] = useState<PathPoint[]>([]);
  const [result, setResult] = useState<(CaptureResult & { path: PathPoint[]; levels: number[]; mode: Mode }) | null>(null);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");

  const [fix, setFix] = useState<Fix | null>(null);
  const [locStatus, setLocStatus] = useState<LocStatus>("idle");

  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const openRef = useRef(false); // a recording is open (player shown)
  const [progress, setProgress] = useState(0);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const previewUrlRef = useRef<string | null>(null);
  const [hud, setHud] = useState<SceneStats | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [embedded, setEmbedded] = useState(false);
  const [isDemo] = useState(() => typeof location !== "undefined" && new URLSearchParams(location.search).has("demo"));
  useEffect(() => {
    try {
      setEmbedded(window.self !== window.top);
    } catch {
      setEmbedded(true); // cross-origin parent
    }
  }, []);

  const selected = useMemo(() => recs.find((r) => r.id === selectedId) ?? null, [recs, selectedId]);
  const visibleRecs = useMemo(() => recs.filter((r) => filter === "all" || r.mode === filter), [recs, filter]);
  const counts = useMemo(
    () => ({ all: recs.length, voice: recs.filter((r) => r.mode === "voice").length, noise: recs.filter((r) => r.mode === "noise").length }),
    [recs],
  );

  const flash = useCallback((msg: string, ms = 4200) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), ms);
  }, []);

  /* ---------------------------------------------------------- scene */
  useEffect(() => {
    if (!mountRef.current) return;
    const s = new CityScene(mountRef.current);
    sceneRef.current = s;
    s.onFollowChange = setFollowing;
    s.onTravelChange = (on) => flash(on ? "MOVING FAST — WIDER VIEW, LIGHTER CITY" : "BACK TO THE WALKING VIEW", 3500);
    const iv = window.setInterval(() => setHud(s.getStats()), 300);
    return () => {
      window.clearInterval(iv);
      s.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    modeRef.current = mode;
    document.body.dataset.mode = mode;
    sceneRef.current?.setMode(mode);
    liveRef.current?.setMode(mode);
  }, [mode]);
  useEffect(() => sceneRef.current?.setFilter(filter), [filter]);
  useEffect(() => sceneRef.current?.setRecordings(recs), [recs]);

  /* ------------------------------------------------------- firestore */
  useEffect(() => {
    const demo = new URLSearchParams(location.search).has("demo") ? demoRecordings() : [];
    return subscribeRecordings(
      (list) => setRecs([...list, ...demo]),
      (e) => flash(`ARCHIVE ERROR: ${e.message}`),
    );
  }, [flash]);

  /* -------------------------------------------------- mic (live input) */
  const startMic = useCallback(async () => {
    if (liveRef.current?.running) return true;
    const live = new LiveInput(modeRef.current);
    live.onStats = (s) => {
      setStats(s);
      peakRef.current = Math.max(peakRef.current, s.outRms);
      if (!playingRef.current && !openRef.current) sceneRef.current?.setLevel(Math.min(1, s.outRms * 7), live.mode);
    };
    live.onFeedback = () => {
      setMonitor(false);
      flash("FEEDBACK DETECTED — RETURN MUTED. USE HEADPHONES.", 6000);
    };
    try {
      await live.start(monitor);
      liveRef.current = live;
      setMicReady(true);
      setMicId(live.deviceId);
      listMics().then(setMics).catch(() => {});
      return true;
    } catch (e) {
      live.stop();
      setMicReady(false);
      flash(
        embedded
          ? "MIC BLOCKED IN EMBED — OPEN FULL SCREEN ↗"
          : `MIC UNAVAILABLE: ${(e as Error).message}`,
        6000,
      );
      return false;
    }
  }, [monitor, flash, embedded]);

  useEffect(() => liveRef.current?.setMonitor(monitor), [monitor]);

  // the live mic return is silenced whenever a recording is open / playing / being previewed,
  // so you never confuse the archive sound with what the mic hears
  useEffect(() => {
    openRef.current = !!selectedId;
    if (selectedId && !playing) sceneRef.current?.setLevel(0, modeRef.current);
    liveRef.current?.duck(!!selectedId || playing || recState === "review" || recState === "saving");
  }, [selectedId, playing, recState, micReady]);

  // keep the microphone list fresh (e.g. headset plugged in / iPhone came near)
  useEffect(() => {
    if (!micReady) return;
    const onChange = () => listMics().then(setMics).catch(() => {});
    navigator.mediaDevices.addEventListener("devicechange", onChange);
    return () => navigator.mediaDevices.removeEventListener("devicechange", onChange);
  }, [micReady]);

  const changeMic = useCallback(
    async (id: string) => {
      try {
        await liveRef.current?.setDevice(id);
        setMicId(id);
      } catch (e) {
        flash(`MIC SWITCH FAILED: ${(e as Error).message}`);
      }
    },
    [flash],
  );

  useEffect(() => {
    return () => {
      liveRef.current?.stop();
      locRef.current?.stop();
    };
  }, []);

  /* ------------------------------------------------------------ GPS */
  const startLocation = useCallback(async () => {
    const loc = new LocationService();
    locRef.current = loc;
    loc.onStatus(setLocStatus);
    // the city is built where the user is: wait for the first real fix instead of opening
    // somewhere else (on a train or indoors the first fix can take a while)
    const anchor = (f: Fix) => {
      const s = sceneRef.current;
      if (!s || anchoredRef.current) return;
      anchoredRef.current = true;
      s.setOrigin(f.lat, f.lng, f.alt);
      s.setUser(f);
      if (enteredRef.current) {
        // started without a location: jump to the user once the GPS answers
        s.flyToUser();
        s.setFollowUser(true);
      } else s.frameUser();
      setLoadStage((st) => (st === "locating" ? "city" : st));
    };
    loc.subscribe((f) => {
      setFix(f);
      if (!anchoredRef.current) anchor(f);
      // the scene keeps its frame near the view on its own (see CityScene "shift"),
      // so travelling by train / car just moves the marker — and the camera when following
      sceneRef.current?.setUser(f);
    });
    loc.onStatus((st) => {
      // no permission: there is no location to wait for — open on the default area
      if (st === "denied" && !anchoredRef.current) {
        sceneRef.current?.ensureCity();
        setLoadStage((s) => (s === "locating" ? "city" : s));
      }
    });
    const first = await loc.start(10000);
    if (first) anchor(first);
    return first;
  }, []);
  const anchoredRef = useRef(false);
  const enteredRef = useRef(false);
  // still searching after a while: offer to start on the default area (the GPS keeps trying)
  const [offerSkip, setOfferSkip] = useState(false);
  const startWithoutLocation = useCallback(() => {
    setOfferSkip(false);
    sceneRef.current?.ensureCity();
    setLoadStage((s) => (s === "locating" ? "city" : s));
  }, []);

  /* ------------------------------------------------- loading gate (intro) */
  type LoadStage = "locating" | "city" | "ready";
  const [loadStage, setLoadStage] = useState<LoadStage>("locating");
  const [loadPct, setLoadPct] = useState(0);

  // 1. ask for the location as soon as the page opens (no gesture needed)
  useEffect(() => {
    sceneRef.current?.setAutoRotate(false);
    void startLocation();
  }, [startLocation]);
  useEffect(() => {
    if (loadStage !== "locating") return;
    const t = window.setTimeout(() => setOfferSkip(true), 15000);
    return () => window.clearTimeout(t);
  }, [loadStage]);
  useEffect(() => {
    if (locStatus === "unavailable" && loadStage === "locating") setOfferSkip(true);
  }, [locStatus, loadStage]);

  // 2. wait until buildings + streets for the opening view have finished streaming
  useEffect(() => {
    if (loadStage !== "city") return;
    const t0 = performance.now();
    let idleSince = 0;
    const iv = window.setInterval(() => {
      const s = sceneRef.current;
      if (!s) return;
      const r = s.readiness();
      setLoadPct((p) => Math.max(p, Math.round(r.progress * 100)));
      const now = performance.now();
      idleSince = r.idle ? idleSince || now : 0;
      const settled = idleSince && now - idleSince > 900 && now - t0 > 1200;
      const timedOut = now - t0 > 30000; // never trap people behind the intro
      if (settled || timedOut) {
        window.clearInterval(iv);
        setLoadPct(100);
        setLoadStage("ready");
        s.setAutoRotate(true);
      }
    }, 200);
    return () => window.clearInterval(iv);
  }, [loadStage]);

  const enter = useCallback(() => {
    if (loadStage !== "ready") return;
    audioCtx(); // unlock audio inside the user gesture (iOS)
    setEntered(true);
    enteredRef.current = true;
    sceneRef.current?.setAutoRotate(false);
    if (locRef.current?.current) sceneRef.current?.setFollowUser(true); // start in "follow me"
    void startMic();
    const st = locRef.current?.status;
    if (st === "denied") flash("LOCATION BLOCKED — SHOWING DEFAULT AREA", 5000);
    else if (!anchoredRef.current) flash("STILL SEARCHING FOR YOUR LOCATION — THE MAP MOVES THERE WHEN FOUND", 6000);
  }, [loadStage, startMic, flash]);

  const locate = useCallback(() => {
    const s = sceneRef.current;
    const f = locRef.current?.current;
    if (!s) return;
    if (!f) {
      flash(locStatus === "denied" ? "LOCATION BLOCKED — ALLOW IT IN BROWSER SETTINGS" : "SEARCHING GPS…");
      return;
    }
    if (distanceM(getOrigin(), f) > RECENTER_M) s.setOrigin(f.lat, f.lng, f.alt);
    s.setUser(f);
    s.flyToUser();
    s.setFollowUser(true);
  }, [flash, locStatus]);

  /* -------------------------------------------------------- selection */
  const stopPlayback = useCallback(() => {
    playerRef.current?.dispose();
    playerRef.current = null;
    playingRef.current = false;
    setPlaying(false);
    setProgress(0);
    sceneRef.current?.setPlayProgress(-1);
    sceneRef.current?.setLevel(0, modeRef.current);
  }, []);

  const select = useCallback(
    (id: string | null) => {
      stopPlayback();
      const s = sceneRef.current;
      const rec = id ? recs.find((r) => r.id === id) : null;
      if (id) s?.setFollowUser(false); // looking at a recording: stop chasing the user
      if (rec && s && distanceM(getOrigin(), rec.path[0]) > RECENTER_M) {
        s.setOrigin(rec.path[0].lat, rec.path[0].lng);
        const f = locRef.current?.current;
        s.setUser(f ?? null);
      }
      setSelectedId(id);
      s?.setSelected(id);
      setSheet(id ? "detail" : "none");
    },
    [recs, stopPlayback],
  );

  useEffect(() => {
    if (sceneRef.current) sceneRef.current.onPick = (id) => select(id);
  }, [select]);

  // demo mode: expose a tiny control surface for scripts/capture-screens.mjs
  useEffect(() => {
    if (!isDemo) return;
    (window as unknown as { __vn: unknown }).__vn = {
      scene: () => sceneRef.current,
      select,
      recs: () => recs.map((r) => ({ id: r.id, mode: r.mode, title: r.title })),
    };
  }, [isDemo, select, recs]);

  /* -------------------------------------------------------- playback */
  /** progress loop while a player is active */
  const runTicker = useCallback((p: Player, recMode: Mode, onProgress?: (f: number) => void) => {
    const tick = () => {
      if (playerRef.current !== p) return;
      const f = p.duration ? Math.min(1, p.currentTime / p.duration) : 0;
      setProgress(f);
      onProgress?.(f);
      sceneRef.current?.setLevel(Math.min(1, p.level() * 6), recMode);
      if (p.playing) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, []);

  /**
   * Play `url` from `fraction` (0..1). Re-uses the loaded player if it's the same file,
   * so seeking / pausing never re-downloads.
   */
  const playFrom = useCallback(
    async (url: string, recMode: Mode, durationHint: number, fraction: number | null, onProgress?: (f: number) => void) => {
      let p = playerRef.current;
      if (!p || p.loadedUrl !== url) {
        stopPlayback();
        p = new Player();
        playerRef.current = p;
        try {
          setLoadingAudio(true);
          await p.load(url, recMode, durationHint);
        } catch (e) {
          stopPlayback();
          flash(`PLAYBACK FAILED — ${(e as Error).message}`);
          return;
        } finally {
          setLoadingAudio(false);
        }
        const self = p;
        p.onEnded = () => {
          if (playerRef.current !== self) return;
          playingRef.current = false;
          setPlaying(false);
          setProgress(1);
          onProgress?.(1);
          sceneRef.current?.setLevel(0, modeRef.current);
        };
      }
      try {
        await p.play(fraction === null ? undefined : fraction * p.duration);
      } catch (e) {
        flash(`PLAYBACK FAILED — ${(e as Error).message}`);
        return;
      }
      playingRef.current = true;
      setPlaying(true);
      runTicker(p, recMode, onProgress);
    },
    [stopPlayback, flash, runTicker],
  );

  const pausePlayback = useCallback(() => {
    playerRef.current?.pause();
    playingRef.current = false;
    setPlaying(false);
    sceneRef.current?.setLevel(0, modeRef.current);
  }, []);

  /** seek bar handler shared by the detail sheet and the save dialog */
  const seekTo = useCallback(
    (url: string, recMode: Mode, duration: number, f: number, final: boolean, onProgress?: (f: number) => void) => {
      const p = playerRef.current;
      setProgress(f);
      onProgress?.(f);
      if (p && p.loadedUrl === url) {
        if (!final) return; // update the UI while dragging, seek on release
        if (p.playing) p.seek(f * p.duration);
        else void playFrom(url, recMode, duration, f, onProgress);
      } else if (final) {
        void playFrom(url, recMode, duration, f, onProgress);
      }
    },
    [playFrom],
  );

  const scenePlayProgress = useCallback((f: number) => {
    sceneRef.current?.showRoute(true); // the route appears once its recording is played
    sceneRef.current?.setPlayProgress(f);
  }, []);

  const togglePlay = useCallback(() => {
    if (!selected) return;
    if (playing) return pausePlayback();
    const p = playerRef.current;
    const atEnd = progress >= 0.999;
    void playFrom(
      selected.audioUrl,
      selected.mode,
      selected.duration,
      atEnd ? 0 : p && p.loadedUrl === selected.audioUrl ? null : progress,
      scenePlayProgress,
    );
  }, [selected, playing, progress, pausePlayback, playFrom, flash, scenePlayProgress]);

  const onSeekSelected = useCallback(
    (f: number, final: boolean) => {
      if (!selected) return;
      seekTo(selected.audioUrl, selected.mode, selected.duration, f, final, scenePlayProgress);
    },
    [selected, seekTo, scenePlayProgress],
  );

  /* ------------------------------------------------------- recording */
  const startRecording = useCallback(async () => {
    if (recState !== "idle") return;
    select(null);
    setRecState("starting");
    const ok = await startMic();
    const live = liveRef.current;
    if (!ok || !live) {
      setRecState("idle");
      return;
    }
    if (!locRef.current) void startLocation();
    levelsRef.current = [];
    peakRef.current = 0;
    live.startRecording();
    const scene = sceneRef.current;
    const tracker = new PathTracker(
      locRef.current!,
      (pts) => {
        setLivePath([...pts]);
        scene?.setLive(pts, modeRef.current, levelsRef.current);
      },
      () => scene?.getTarget() ?? { x: 0, z: 0 },
    );
    trackerRef.current = tracker;
    tracker.start();
    try {
      const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } };
      wakeRef.current = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      /* optional */
    }
    setElapsed(0);
    setLivePath([...tracker.points]);
    setRecState("recording");
  }, [recState, select, startMic, startLocation]);

  const stopRecording = useCallback(async () => {
    const live = liveRef.current;
    const tracker = trackerRef.current;
    if (!live || !tracker) return;
    const path = tracker.stop();
    trackerRef.current = null;
    const res = await live.stopRecording();
    void wakeRef.current?.release();
    wakeRef.current = null;
    setResult({ ...res, path, levels: [...levelsRef.current], mode: modeRef.current });
    setProgress(0);
    setTitle(`${modeRef.current.toUpperCase()}_${stamp()}`);
    setDesc("");
    setRecState("review");
  }, []);

  useEffect(() => {
    if (recState !== "recording") return;
    const iv = window.setInterval(() => {
      const e = liveRef.current?.elapsed ?? 0;
      setElapsed(e);
      levelsRef.current.push(Math.min(1, peakRef.current * 5));
      peakRef.current = 0;
      if (e >= MAX_RECORD_SEC) void stopRecording();
    }, 1000 / LEVEL_HZ);
    return () => window.clearInterval(iv);
  }, [recState, stopRecording]);

  const clearLive = useCallback(() => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setResult(null);
    setLivePath([]);
    setElapsed(0);
    sceneRef.current?.setLive(null, modeRef.current, []);
    setRecState("idle");
  }, []);

  const previewUrl = useCallback(() => {
    if (!result) return "";
    if (!previewUrlRef.current) previewUrlRef.current = URL.createObjectURL(result.blob);
    return previewUrlRef.current;
  }, [result]);

  const preview = useCallback(() => {
    if (!result) return;
    if (playing) return pausePlayback();
    void playFrom(previewUrl(), result.mode, result.duration, progress >= 0.999 ? 0 : null);
  }, [result, playing, progress, pausePlayback, playFrom, previewUrl]);

  const onSeekPreview = useCallback(
    (f: number, final: boolean) => {
      if (!result) return;
      seekTo(previewUrl(), result.mode, result.duration, f, final);
    },
    [result, seekTo, previewUrl],
  );

  const save = useCallback(async () => {
    if (!result) return;
    if (!firebaseEnabled) return flash("FIREBASE NOT CONFIGURED — see README");
    stopPlayback();
    setRecState("saving");
    try {
      const id = await saveRecording({
        mode: result.mode,
        title: title.trim() || `${result.mode.toUpperCase()}_${stamp()}`,
        description: desc.trim(),
        duration: result.duration,
        path: result.path,
        levels: result.levels,
        distance: pathLength(result.path),
        blob: result.blob,
        mimeType: result.mimeType,
      });
      clearLive();
      flash("ARCHIVED.");
      window.setTimeout(() => {
        setSelectedId(id);
        sceneRef.current?.setSelected(id);
        setSheet("detail");
      }, 800);
    } catch (e) {
      setRecState("review");
      flash(`SAVE FAILED: ${(e as Error).message}`);
    }
  }, [result, title, desc, stopPlayback, clearLive, flash]);

  const download = useCallback(() => {
    if (!result) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(result.blob);
    a.download = `${title || "recording"}.${result.mimeType.includes("mp4") ? "m4a" : "webm"}`;
    a.click();
  }, [result, title]);

  /* ------------------------------------------------------------- UI */
  const busy = recState !== "idle";
  const last = livePath[livePath.length - 1];
  const tgt = hud ? toLatLng(hud.target.x, hud.target.z) : null;
  const gpsLabel =
    locStatus === "gps" && fix
      ? `GPS ±${Math.round(fix.acc)}M`
      : locStatus === "simulated"
        ? "GPS SIM"
        : locStatus === "searching"
          ? "GPS …"
          : locStatus === "denied"
            ? "GPS BLOCKED"
            : "NO GPS";

  return (
    <main className="app">
      <div ref={mountRef} className="stage" />
      <div className="scan" aria-hidden />

      {/* ---------------- top bar */}
      <header className="top">
        <div className="brand">
          <div className="modes" role="tablist" aria-label="Mode">
            <button
              role="tab"
              aria-selected={mode === "voice"}
              className={`modeBtn ${mode === "voice" ? "on" : ""}`}
              disabled={busy}
              onClick={() => setMode("voice")}
            >
              voice
            </button>
            <span className="bar">|</span>
            <button
              role="tab"
              aria-selected={mode === "noise"}
              className={`modeBtn ${mode === "noise" ? "on" : ""}`}
              disabled={busy}
              onClick={() => setMode("noise")}
            >
              noise
            </button>
          </div>
          <p className="tagline">
            {mode === "voice" ? "ONLY WHAT THE AI FILTER HEARS AS HUMAN" : "ONLY WHAT THE AI FILTER THROWS AWAY"}
          </p>
        </div>
      </header>

      <div className="toolbar">
        <div className="topActions">
          {embedded && (
            <a className="iconBtn" href={typeof window !== "undefined" ? window.location.href : "/"} target="_blank" rel="noopener" aria-label="Open full screen" title="Open full screen">
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
                <path d="M14 4h6v6M20 4l-8 8M10 5H4v15h15v-6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </a>
          )}
          <button
            className={`iconBtn ${following ? "on" : ""}`}
            onClick={locate}
            aria-label="Follow my location"
            aria-pressed={following}
            title={following ? "Following your location" : "Follow my location"}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <circle cx="12" cy="12" r="4" fill="currentColor" />
              <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M12 1v4M12 19v4M1 12h4M19 12h4" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
          <button
            className={`iconBtn ${sheet === "list" ? "on" : ""}`}
            onClick={() => setSheet((v) => (v === "list" ? "none" : "list"))}
            aria-label="Menu"
            title="Menu"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
        </div>
      </div>

      {/* ---------------- desktop telemetry */}
      <aside className="telemetry">
        <div>CITY ⟶ {hud?.city ?? "…"}</div>
        <div>
          HDG {hud ? hud.heading.toFixed(0).padStart(3, "0") : "---"}° · ALT {hud ? hud.dist.toFixed(0) : "--"}M
        </div>
        <div>{tgt ? `${fmtCoord(tgt.lat, "N", "S")} ${fmtCoord(tgt.lng, "E", "W")}` : ""}</div>
        <div>
          ARCHIVE {counts.all} · {gpsLabel}
        </div>
      </aside>

      {/* ---------------- sheets (list / detail) */}
      {sheet === "list" && (
        <section className="sheet list">
          <header>
            <h3>MENU</h3>
            <button className="close" onClick={() => setSheet("none")} aria-label="Close">
              ×
            </button>
          </header>
          <button
            className="menuAbout"
            onClick={() => {
              setSheet("none");
              setShowAbout(true);
            }}
          >
            <span>ABOUT THE WORK</span>
            <i>→</i>
          </button>
          <div className="menuSens">
            <h4 className="menuLabel">
              MIC SENSITIVITY
              <span>
                AUTO{stats.gain > 0 ? ` ×${(stats.gain / Math.pow(10, trim / 20)).toFixed(1)}` : ""}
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
                onChange={(e) => changeTrim(Number(e.target.value))}
                aria-label="Microphone sensitivity, decibels on top of the automatic level"
              />
              <span>HIGH</span>
              {trim !== 0 && (
                <button className="sensReset" onClick={() => changeTrim(0)}>
                  AUTO
                </button>
              )}
            </div>
          </div>
          <h4 className="menuLabel">ARCHIVE — show on map</h4>
          <nav className="seg menuFilter" aria-label="Filter recordings">
            {(["all", "voice", "noise"] as Filter[]).map((f) => (
              <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
                {f !== "all" && <b className={`pin ${f}`} />}
                {f.toUpperCase()}
                <i>{counts[f]}</i>
              </button>
            ))}
          </nav>
          {!firebaseEnabled && !isDemo && <p className="muted">Firebase not configured — archive is empty.</p>}
          <ul>
            {visibleRecs.map((r) => (
              <li key={r.id}>
                <button onClick={() => select(r.id)} className={r.id === selectedId ? "on" : ""}>
                  <b className={`pin ${r.mode}`} />
                  <span className="t">{r.title}</span>
                  <span className="m">
                    {fmtDate(r.createdAt)} · {fmtTime(r.duration)}
                    {fix ? ` · ${(distanceM(fix, r.path[0]) / 1000).toFixed(1)}KM` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sheet === "detail" && selected && recState === "idle" && (
        <section className={`sheet detail ${selected.mode} ${playing || progress > 0 ? "compact" : ""}`}>
          <header>
            <div className="chip" style={{ background: ACCENT_HEX[selected.mode] }}>
              {selected.mode.toUpperCase()}
            </div>
            <button className="close" onClick={() => select(null)} aria-label="Close">
              ×
            </button>
          </header>
          <h2>{selected.title}</h2>
          <div className="meta">
            {fmtDate(selected.createdAt)} · {fmtTime(selected.duration)} · {selected.distance}M
            <br />
            {fmtCoord(selected.path[0].lat, "N", "S")} {fmtCoord(selected.path[0].lng, "E", "W")}
          </div>
          {selected.description && <p className="desc">{selected.description}</p>}
          <SeekBar
            levels={selected.levels}
            progress={progress}
            duration={selected.duration}
            color={ACCENT_HEX[selected.mode]}
            onSeek={onSeekSelected}
          />
          <button className="play" onClick={togglePlay} disabled={loadingAudio}>
            {loadingAudio ? "LOADING…" : playing ? "❚❚ PAUSE" : progress > 0 && progress < 0.999 ? "▶ RESUME" : "▶ PLAY"}
          </button>
        </section>
      )}

      {/* ---------------- dock */}
      <section className={`dock ${recState} ${selected && recState === "idle" ? "hasPlayer" : ""}`}>
        {/* phones: the dock becomes the player while a recording is selected (map stays visible) */}
        {selected && recState === "idle" && (
          <div className={`dockPlayer ${selected.mode}`}>
            <div className="dpHead">
              <span className="chip" style={{ background: ACCENT_HEX[selected.mode] }}>
                {selected.mode.toUpperCase()}
              </span>
              <b className="dpTitle">{selected.title}</b>
              <button className="dpClose" onClick={() => select(null)} aria-label="Close player">
                ×
              </button>
            </div>
            <div className="dpMeta">
              {fmtDate(selected.createdAt)} · {selected.distance}M
              {selected.description ? ` · ${selected.description}` : ""}
            </div>
            <div className="dpRow">
              <button
                className="dpPlay"
                onClick={togglePlay}
                disabled={loadingAudio}
                aria-label={playing ? "Pause" : "Play"}
                style={{ background: ACCENT_HEX[selected.mode] }}
              >
                {loadingAudio ? "…" : playing ? "❚❚" : "▶"}
              </button>
              <SeekBar
                levels={selected.levels}
                progress={progress}
                duration={selected.duration}
                color={ACCENT_HEX[selected.mode]}
                onSeek={onSeekSelected}
              />
            </div>
            <p className="dpNote">MIC RETURN MUTED WHILE A RECORDING IS OPEN</p>
          </div>
        )}
        <div className="live" aria-live="off">
          <Meter label="AI VOICE" value={stats.vad} hot={stats.voice} />
          <Meter
            label={mode === "voice" ? "KEPT VOICE" : "KEPT NOISE"}
            value={Math.min(1, stats.outRms * 6)}
            hot
          />
        </div>
        {mics.length > 1 && (
          <label className="micSelect">
            <span>MIC</span>
            <select value={micId} onChange={(e) => void changeMic(e.target.value)} aria-label="Microphone">
              {mics.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="modeSwitch" role="radiogroup" aria-label="Recording mode">
          {(["voice", "noise"] as Mode[]).map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={mode === m}
              className={`${m} ${mode === m ? "on" : ""}`}
              disabled={busy}
              onClick={() => setMode(m)}
            >
              <b className={`pin ${m}`} />
              {m.toUpperCase()}
              <small>{m === "voice" ? "human voices only" : "everything else"}</small>
            </button>
          ))}
        </div>
        <div className="dockRow">
          <button
            className={`returnBtn ${monitor ? "on" : ""}`}
            onClick={() => setMonitor((v) => !v)}
            aria-pressed={monitor}
            disabled={!entered}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
              <path d="M4 14v-2a8 8 0 0 1 16 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <rect x="3" y="13" width="4" height="7" rx="1" fill="currentColor" />
              <rect x="17" y="13" width="4" height="7" rx="1" fill="currentColor" />
              {!monitor && <path d="M3 3l18 18" stroke="currentColor" strokeWidth="1.8" />}
            </svg>
            <span>
              RETURN
              <br />
              <b>{monitor ? "ON" : "OFF"}</b>
            </span>
          </button>
          <button
            className={`recBtn ${mode}`}
            disabled={recState === "starting" || recState === "review" || recState === "saving" || !entered}
            onClick={recState === "recording" ? stopRecording : startRecording}
            aria-label={recState === "recording" ? "Stop recording" : "Start recording"}
          >
            <span className="core" />
          </button>
          <div className="recInfo">
            <div className="time">{fmtTime(elapsed)}</div>
            <div className="sub">
              {recState === "recording"
                ? `● REC · ${pathLength(livePath).toFixed(0)}M`
                : recState === "starting"
                  ? "STARTING…"
                  : micReady
                    ? `LIVE · ${mode.toUpperCase()}`
                    : "MIC OFF"}
            </div>
            <div className="sub">{gpsLabel}</div>
          </div>
        </div>
        {recState === "recording" && last && (
          <div className="coords">
            {fmtCoord(last.lat, "N", "S")} {fmtCoord(last.lng, "E", "W")} · {livePath.length} PTS
          </div>
        )}
      </section>

      {/* ---------------- save dialog */}
      {(recState === "review" || recState === "saving") && result && (
        <section className="modal">
          <div className={`dialog ${result.mode}`}>
            <div className="chip" style={{ background: ACCENT_HEX[result.mode] }}>
              {result.mode.toUpperCase()} · {fmtTime(result.duration)} · {pathLength(result.path).toFixed(0)}M
            </div>
            <SeekBar
              levels={result.levels}
              progress={progress}
              duration={result.duration}
              color={ACCENT_HEX[result.mode]}
              onSeek={onSeekPreview}
            />
            <button className="ghost" onClick={preview}>
              {playing ? "❚❚ PAUSE" : "▶ PREVIEW"}
            </button>
            <label>
              TITLE
              <input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              DESCRIPTION
              <textarea value={desc} maxLength={500} rows={3} onChange={(e) => setDesc(e.target.value)} />
            </label>
            <p className="notice">
              Saved recordings are public, with their route. Don&apos;t publish private conversations or anything that
              identifies a person without consent.
            </p>
            <div className="actions">
              <button className="ghost" onClick={() => (stopPlayback(), clearLive())} disabled={recState === "saving"}>
                DISCARD
              </button>
              <button className="ghost" onClick={download}>
                SAVE FILE
              </button>
              <button className="primary" onClick={save} disabled={recState === "saving"}>
                {recState === "saving" ? "UPLOADING…" : "ARCHIVE ⟶"}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ---------------- intro */}
      {(!entered || showAbout) && (
        <section className={`intro ${entered ? "aboutView" : ""}`}>
          {entered && (
            <button className="aboutClose" onClick={() => setShowAbout(false)} aria-label="Back to the map">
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
              {embedded && (
                <>
                  {" · "}
                  <a href={typeof window !== "undefined" ? window.location.href : "/"} target="_blank" rel="noopener">
                    open full screen ↗
                  </a>
                </>
              )}
            </p>
            <p className="modeNote">
              You enter as <b className={mode}>{mode.toUpperCase()}</b> — switch anytime at the bottom.
            </p>
            <details className="about" open={entered ? true : undefined}>
              <summary>ABOUT THE WORK</summary>
              <p>
                Noise-cancelling AI splits the city in two: what it decides is a human voice, and everything else. This
                archive records both halves — separately.
              </p>
              {STATEMENT.map((t, i) => (
                <p key={i}>{t}</p>
              ))}
              <p className="credits">
                CREDITS — 3D city model: 3D都市モデル（国土交通省 PLATEAU）を加工して作成 / Cesium ion Japan 3D Buildings ·
                roads, railways, water: 出典 国土地理院ベクトルタイル (GSI Japan) · outside Japan: OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · buildings where PLATEAU has no data and outside Japan: © OpenStreetMap contributors (Cesium OSM Buildings) · AI
                filter: RNNoise (Xiph.Org)
              </p>
            </details>
            {entered ? (
              <button className="enter ready" onClick={() => setShowAbout(false)}>
                <span className="enterLabel">BACK TO THE MAP ⟶</span>
              </button>
            ) : (
            <button
              className={`enter ${loadStage === "ready" ? "ready" : "loading"}`}
              onClick={enter}
              disabled={loadStage !== "ready"}
              aria-busy={loadStage !== "ready"}
            >
              <span className="enterBar" style={{ transform: `scaleX(${loadStage === "locating" ? 0.04 : loadPct / 100})` }} />
              <span className="enterLabel">
                {loadStage === "locating"
                  ? "SEARCHING FOR YOUR LOCATION…"
                  : loadStage === "city"
                    ? `BUILDING THE CITY  ${String(loadPct).padStart(2, "0")}%`
                    : "ENTER ⟶"}
              </span>
            </button>
            )}
            {loadStage === "locating" && offerSkip && (
              <button className="skipLoc" onClick={startWithoutLocation}>
                GPS IS SLOW HERE — START WITHOUT LOCATION
              </button>
            )}
          </div>
        </section>
      )}

      {toast && <div className="toast">{toast}</div>}

    </main>
  );
}

function Meter({ label, value, hot }: { label: string; value: number; hot?: boolean }) {
  return (
    <div className={`meter ${hot ? "hot" : ""}`}>
      <span>{label}</span>
      <div className="track">
        <div className="fill" style={{ transform: `scaleX(${Math.max(0, Math.min(1, value))})` }} />
      </div>
    </div>
  );
}
