import type { Mode } from "@/lib/config";
import { audioCtx, loadRnnoise } from "./context";
import { createSurround, type SpatialChain } from "./spatial";

export interface LiveStats {
  /** RNNoise voice probability 0..1 */
  vad: number;
  voice: boolean;
  inRms: number;
  outRms: number;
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
 * Microphones that live on ANOTHER device. On a Mac, Continuity makes a nearby iPhone/iPad
 * show up as an input; its label is often just the phone's name ("Makoto's 15 Pro"),
 * so we cannot rely on the word "iPhone" alone.
 */
const REMOTE_MIC = /iphone|ipad|continuity|連係|’s |'s |の\s*(iphone|ipad)/i;
/** the device's own microphone */
const BUILTIN_MIC = /built-?in|internal|内蔵|macbook|imac|mac mini|mac studio|内部マイク/i;
/** headsets / external mics are connected to THIS device even if their name has "’s" in it */
const ATTACHED_MIC = /airpods|beats|headset|headphone|earphone|usb|bluetooth|external|外部|ヘッドセット|イヤホン/i;
const isRemote = (label: string) => REMOTE_MIC.test(label) && !BUILTIN_MIC.test(label) && !ATTACHED_MIC.test(label);
const MIC_KEY = "vn-mic-v2"; // v2: older saves could hold the pseudo "default" id
const isPseudo = (id: string) => id === "default" || id === "communications" || id === "";
const isDesktop = () => !/iphone|ipad|android|mobile/i.test(navigator.userAgent) && !("ontouchend" in document && /mac/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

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

function savedMic(): string | undefined {
  try {
    const v = localStorage.getItem(MIC_KEY);
    return v && !isPseudo(v) ? v : undefined;
  } catch {
    return undefined; // storage blocked (e.g. iframe)
  }
}

/**
 * Open the microphone of THIS device, never the system "default" alias:
 * 1. the mic the user explicitly picked in the MIC menu (remembered per browser)
 * 2. on desktop: the built-in microphone
 * 3. otherwise the first real local microphone
 */
async function openLocalMic(): Promise<MediaStream> {
  // permission first (labels/ids are hidden until granted)
  let stream = await navigator.mediaDevices.getUserMedia(audioConstraints());
  const current = stream.getAudioTracks()[0]?.getSettings().deviceId ?? "";
  const mics = await listMics();
  const saved = savedMic();
  const pick =
    (saved && mics.find((m) => m.id === saved)) ||
    (isDesktop() ? mics.find((m) => BUILTIN_MIC.test(m.label)) : undefined) ||
    mics.find((m) => m.id === current) ||
    mics[0];
  if (pick && pick.id !== current) {
    stream.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia(audioConstraints(pick.id));
  }
  return stream;
}

function pickMime(): string {
  const cands = ["audio/webm;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];
  for (const m of cands) if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

/**
 * Always-on microphone chain, started once when the user enters the site.
 *
 *  mic ─► RNNoise worklet (mode: VOICE keeps voice / NOISE keeps residual)
 *           ├─► MediaStreamDestination ─► MediaRecorder   (only while recording)
 *           └─► [VOICE: surround | NOISE: direct] ─► monitorGain ─► duckGain ─► speakers/headphones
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
  private spatial: SpatialChain | null = null;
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
    this.stream = await openLocalMic();
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, "rnnoise-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { mode: this.mode, threshold: 0.6, wasmBinary: wasm.slice(0) },
    });
    this.node.port.onmessage = (e) => {
      const d = e.data;
      if (d?.type === "stats") this.handleStats(d);
      else if (d?.type === "error" || d?.type === "warn") console.warn("[rnnoise]", d.message);
    };
    this.source.connect(this.node);

    this.dest = ctx.createMediaStreamDestination();
    this.node.connect(this.dest);

    this.monitorOn = monitor;
    this.monitorGain = ctx.createGain();
    this.monitorGain.gain.value = monitor ? 1 : 0;
    this.duckGain = ctx.createGain();
    this.monitorGain.connect(this.duckGain).connect(ctx.destination);
    this.wireMonitor();
  }

  private handleStats(d: { vad: number; voice: number; inRms: number; outRms: number }) {
    const s: LiveStats = { vad: d.vad, voice: !!d.voice, inRms: d.inRms, outRms: d.outRms };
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

  /** VOICE → surround chain, NOISE → direct */
  private wireMonitor() {
    const ctx = audioCtx();
    if (!this.node || !this.monitorGain) return;
    try {
      this.node.disconnect(this.monitorGain);
    } catch {
      /* not connected */
    }
    if (this.spatial) {
      try {
        this.node.disconnect(this.spatial.input);
      } catch {
        /* noop */
      }
      this.spatial.dispose();
      this.spatial = null;
    }
    if (this.mode === "voice") {
      this.spatial = createSurround(ctx);
      this.node.connect(this.spatial.input);
      this.spatial.output.connect(this.monitorGain);
    } else {
      this.node.connect(this.monitorGain);
    }
  }

  /** id of the microphone in use */
  get deviceId(): string {
    return this.stream?.getAudioTracks()[0]?.getSettings().deviceId ?? "";
  }

  /** switch to another microphone without interrupting recording */
  async setDevice(id: string) {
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
    try {
      localStorage.setItem(MIC_KEY, id);
    } catch {
      /* storage blocked */
    }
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
    this.spatial?.dispose();
    this.node = null;
    this.stream = null;
  }
}
