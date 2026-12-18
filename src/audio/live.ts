import type { Mode } from "@/lib/config";
import { audioCtx, loadRnnoise } from "./context";

export interface LiveStats {
  /** RNNoise voice probability 0..1 */
  vad: number;
  voice: boolean;
  inRms: number;
  outRms: number;
  /** total input gain applied before the AI filter (automatic × manual) */
  gain: number;
}

const TRIM_KEY = "vn-mic-trim";
export function storeTrim(db: number) {
  try {
    localStorage.setItem(TRIM_KEY, String(Math.max(-12, Math.min(12, Math.round(db)))));
  } catch {
    /* private mode */
  }
}
/** manual sensitivity in dB (−12…+12) on top of the automatic level, remembered per device */
export function savedTrim(): number {
  try {
    const v = Number(localStorage.getItem(TRIM_KEY));
    return Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0;
  } catch {
    return 0;
  }
}

export interface CaptureResult {
  blob: Blob;
  mimeType: string;
  duration: number;
}

export interface MicInfo {
  id: string;
  label: string;
}

/** microphones that live on ANOTHER device (Mac ↔ iPhone/iPad Continuity) */
/**
 * Choosing THIS device's microphone.
 * On a Mac, Continuity makes a nearby iPhone/iPad appear as an input, and macOS may make it
 * the system default. Its label is often just the phone's name ("Makoto's 15 Pro"), so every
 * microphone is scored and the most "local" one wins unless the user picked one explicitly.
 */
const REMOTE_MIC = /iphone|ipad|continuity|連係|’s |'s |の\s*(iphone|ipad)|\b\d{1,2} pro\b|\bpro max\b/i;
const BUILTIN_MIC =
  /built-?in|internal|内蔵|内部マイク|macbook|imac|studio display|display audio|ディスプレイ|realtek|intel|array|マイク配列/i;
/** headsets / external mics are attached to THIS device even if their name has "’s" in it */
const ATTACHED_MIC = /airpods|beats|headset|headphone|earphone|usb|bluetooth|external|外部|ヘッドセット|イヤホン|yeti|shure|rode|focusrite|audio interface/i;
const MIC_KEY = "vn-mic-v3"; // stores {id,label}
const isPseudo = (id: string) => id === "default" || id === "communications" || id === "";
const isDesktop = () =>
  !/iphone|ipad|android|mobile/i.test(navigator.userAgent) &&
  !(/mac/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function score(label: string): number {
  let sc = 0;
  if (BUILTIN_MIC.test(label)) sc += 100;
  if (ATTACHED_MIC.test(label)) sc += 60;
  if (REMOTE_MIC.test(label) && !BUILTIN_MIC.test(label) && !ATTACHED_MIC.test(label)) sc -= 200;
  return sc;
}
const isRemote = (label: string) => score(label) < 0;

const audioConstraints = (deviceId?: string): MediaStreamConstraints => ({
  audio: {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    channelCount: 1,
    // turn off the browser's own processing: the AI filter alone decides voice / noise
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  },
});

/** real microphones of this device: no "default"/"communications" aliases, no Continuity mics */
export async function listMics(): Promise<MicInfo[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  const real = all.filter((d) => d.kind === "audioinput" && !isPseudo(d.deviceId));
  const local = real.filter((d) => !isRemote(d.label));
  return (local.length ? local : real).map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}

function savedMic(): { id: string; label: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(MIC_KEY) ?? "null");
    return v && typeof v.id === "string" ? v : null;
  } catch {
    return null; // storage blocked (e.g. iframe) or bad JSON
  }
}
function saveMic(m: MicInfo) {
  try {
    localStorage.setItem(MIC_KEY, JSON.stringify(m));
  } catch {
    /* storage blocked */
  }
}

/**
 * Open the microphone of THIS device, never the system "default" alias:
 * 1. the mic the user picked in the MIC menu (matched by id, then by name — Safari rotates ids)
 * 2. on desktop: the highest-scoring local mic (built-in > attached headset/USB > others; phones excluded)
 * 3. on phones/tablets: the device's own default
 */
async function openLocalMic(): Promise<{ stream: MediaStream; picked: MicInfo | null; candidates: MicInfo[] }> {
  // permission first (labels/ids are hidden until granted)
  let stream = await navigator.mediaDevices.getUserMedia(audioConstraints());
  const current = stream.getAudioTracks()[0]?.getSettings().deviceId ?? "";
  const mics = await listMics();
  const saved = savedMic();
  let pick: MicInfo | undefined =
    (saved && (mics.find((m) => m.id === saved.id) || mics.find((m) => m.label === saved.label))) || undefined;
  if (!pick && isDesktop()) pick = [...mics].sort((a, b) => score(b.label) - score(a.label))[0];
  if (!pick) pick = mics.find((m) => m.id === current) ?? mics[0];
  if (pick && pick.id !== current) {
    stream.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia(audioConstraints(pick.id));
  }
  console.info(
    "[mic] found:",
    mics.map((m) => `${m.label} (${score(m.label)})`).join(" | ") || "(none)",
    "→ using:",
    stream.getAudioTracks()[0]?.label,
  );
  return { stream, picked: pick ?? null, candidates: mics };
}

function pickMime(): string {
  // MP4/AAC first: it plays on every browser (Chrome 126+ and Safari record it). WebM/Opus — Firefox,
  // older Chrome — does not decode reliably on iPhone, so it is only the fallback.
  // A plain "audio/mp4" without AAC (Chrome on Linux, no AAC encoder) means Opus inside MP4, which
  // older iPhones can't decode either — so plain mp4 comes after WebM.
  const cands = ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
  for (const m of cands) if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

/**
 * Always-on microphone chain, started once when the user enters the site.
 *
 *  mic ─► RNNoise worklet (mode: VOICE keeps voice / NOISE keeps residual)
 *           ├─► MediaStreamDestination ─► MediaRecorder   (only while recording)
 *           └─► monitorGain ─► duckGain ─► speakers/headphones   (no effects: what you hear = what is recorded)
 *
 * The monitor ("return") lets people hear exactly what will be recorded.
 * A feedback guard mutes it automatically if a speaker→mic howl builds up.
 */
export class LiveInput {
  mode: Mode;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private monitorGain: GainNode | null = null;
  private duckGain: GainNode | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private recStartedAt = 0;
  private hot = 0;
  monitorOn = true;

  onStats?: (s: LiveStats) => void;
  /** called when the feedback guard mutes the monitor */
  onFeedback?: () => void;

  constructor(mode: Mode) {
    this.mode = mode;
  }

  get running() {
    return !!this.node;
  }

  async start(monitor: boolean) {
    const ctx = audioCtx();
    const { wasm } = await loadRnnoise();
    const opened = await openLocalMic();
    this.stream = opened.stream;
    this.watchTrack();
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, "rnnoise-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { mode: this.mode, threshold: 0.8, wasmBinary: wasm.slice(0) },
    });
    this.node.port.onmessage = (e) => {
      const d = e.data;
      if (d?.type === "stats") this.handleStats(d);
      else if (d?.type === "error" || d?.type === "warn") console.warn("[rnnoise]", d.message);
    };
    this.source.connect(this.node);
    this.setTrim(savedTrim(), false);

    this.dest = ctx.createMediaStreamDestination();
    this.node.connect(this.dest);

    this.monitorOn = monitor;
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = monitor ? 1 : 0;
    this.duckGain = ctx.createGain();
    this.monitorGain.connect(this.duckGain).connect(ctx.destination);
    this.wireMonitor();
  }

  /** manual sensitivity (dB, −12…+12) on top of the automatic level */
  setTrim(db: number, remember = true) {
    const v = Math.max(-12, Math.min(12, Math.round(db)));
    this.node?.port.postMessage({ type: "trim", db: v });
    if (remember) storeTrim(v);
  }

  private handleStats(d: { vad: number; voice: number; inRms: number; outRms: number; gain?: number }) {
    const s: LiveStats = { vad: d.vad, voice: !!d.voice, inRms: d.inRms, outRms: d.outRms, gain: d.gain ?? 1 };
    // feedback guard: sustained very loud processed output while monitoring (≈0.6s)
    if (this.monitorOn && (this.duckGain?.gain.value ?? 1) > 0.5 && s.outRms > 0.22 && s.inRms > 0.25) {
      this.hot++;
      if (this.hot >= 12) {
        this.hot = 0;
        this.setMonitor(false);
        this.onFeedback?.();
      }
    } else {
      this.hot = Math.max(0, this.hot - 1);
    }
    this.onStats?.(s);
  }

  /** monitor = exactly what is being recorded, no effects (natural voice / natural noise) */
  private wireMonitor() {
    if (!this.node || !this.monitorGain) return;
    try {
      this.node.disconnect(this.monitorGain);
    } catch {
      /* not connected yet */
    }
    this.node.connect(this.monitorGain);
  }

  /** id of the microphone in use */
  get deviceId(): string {
    return this.stream?.getAudioTracks()[0]?.getSettings().deviceId ?? "";
  }

  /** label of the microphone in use */
  get deviceLabel(): string {
    return this.stream?.getAudioTracks()[0]?.label ?? "";
  }

  /** if the mic disappears (e.g. the iPhone walks away), fall back to a local one */
  private watchTrack() {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return;
    track.onended = async () => {
      if (!this.node || this.stream?.getAudioTracks()[0] !== track) return;
      try {
        const mics = await listMics();
        const best = [...mics].sort((a, b) => score(b.label) - score(a.label))[0];
        if (best) await this.setDevice(best.id, false);
      } catch (e) {
        console.warn("[mic] could not recover", e);
      }
    };
  }

  /** switch to another microphone without interrupting recording */
  async setDevice(id: string, remember = true) {
    if (!this.node) return;
    const ctx = audioCtx();
    const next = await navigator.mediaDevices.getUserMedia(audioConstraints(id));
    const src = ctx.createMediaStreamSource(next);
    src.connect(this.node);
    try {
      this.source?.disconnect();
    } catch {
      /* noop */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = next;
    this.source = src;
    this.watchTrack();
    if (remember) saveMic({ id, label: next.getAudioTracks()[0]?.label ?? "" });
  }

  setMode(mode: Mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.node?.port.postMessage({ type: "mode", mode });
    this.wireMonitor();
  }

  setMonitor(on: boolean) {
    this.monitorOn = on;
    if (this.monitorGain) this.monitorGain.gain.setTargetAtTime(on ? 1 : 0, audioCtx().currentTime, 0.04);
  }

  /** silence the monitor while an archive recording plays */
  duck(on: boolean) {
    if (this.duckGain) this.duckGain.gain.setTargetAtTime(on ? 0 : 1, audioCtx().currentTime, 0.06);
  }

  /* --------------------------------------------------------- recording */
  startRecording() {
    if (!this.dest) throw new Error("Microphone is not running");
    const mimeType = pickMime();
    this.recorder = new MediaRecorder(this.dest.stream, mimeType ? { mimeType, audioBitsPerSecond: 64_000 } : undefined);
    this.chunks = [];
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(1000);
    this.recStartedAt = performance.now();
  }

  /** what has been recorded so far, without stopping (for the on-device safety copy) */
  snapshot(): CaptureResult | null {
    if (!this.recorder || !this.chunks.length) return null;
    const mimeType = this.recorder.mimeType || "audio/webm";
    return { blob: new Blob(this.chunks, { type: mimeType }), mimeType, duration: this.elapsed };
  }

  get elapsed() {
    return this.recorder && this.recStartedAt ? (performance.now() - this.recStartedAt) / 1000 : 0;
  }

  get recording() {
    return this.recorder?.state === "recording";
  }

  stopRecording(): Promise<CaptureResult> {
    const rec = this.recorder;
    const duration = this.elapsed;
    return new Promise<CaptureResult>((resolve) => {
      const done = () => {
        const mimeType = rec?.mimeType || "audio/webm";
        this.recorder = null;
        this.recStartedAt = 0;
        resolve({ blob: new Blob(this.chunks, { type: mimeType }), mimeType, duration });
      };
      if (!rec || rec.state === "inactive") return done();
      rec.onstop = done;
      rec.stop();
    });
  }

  stop() {
    if (this.recorder?.state === "recording") this.recorder.stop();
    this.node?.port.postMessage({ type: "dispose" });
    this.stream?.getTracks().forEach((t) => t.stop());
    try {
      this.source?.disconnect();
      this.node?.disconnect();
      this.monitorGain?.disconnect();
      this.duckGain?.disconnect();
    } catch {
      /* noop */
    }
    this.node = null;
    this.stream = null;
  }
}
