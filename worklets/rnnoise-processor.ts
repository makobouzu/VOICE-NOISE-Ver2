/**
 * VOICE | NOISE — RNNoise AudioWorklet
 *
 * RNNoise (Xiph, RNN-based) runs per 480-sample frame @48kHz (10ms).
 * Each frame returns a voice-activity probability (VAD) and a denoised frame.
 *
 *   VOICE mode : denoised signal, gated open only while VAD says "voice"
 *   NOISE mode : residual (input − denoised) = what the AI threw away,
 *                additionally ducked while voice is detected
 *
 * Built into /public/worklets/rnnoise-processor.js by scripts/build-worklet.mjs.
 * The 112KB rnnoise.wasm is fetched on the main thread and handed over via
 * processorOptions.wasmBinary (keeps the worklet script ~15KB).
 */
// @ts-expect-error - emscripten module has no types
import createRNNWasmModule from "@jitsi/rnnoise-wasm/dist/rnnoise.js";

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

type Mode = "voice" | "noise";

interface RnnModule {
  _rnnoise_create(model?: number): number;
  _rnnoise_destroy(state: number): void;
  _rnnoise_process_frame(state: number, out: number, input: number): number;
  _malloc(size: number): number;
  _free(ptr: number): void;
  HEAPF32: Float32Array;
}

const FRAME = 480;
const SCALE = 32768;
const QUEUE = FRAME * 8;

class RnnoiseProcessor extends AudioWorkletProcessor {
  private mod: RnnModule | null = null;
  private state = 0;
  private inPtr = 0;
  private outPtr = 0;

  private mode: Mode = "voice";
  private threshold = 0.8; // RNNoise voice probability needed to count as "human"
  private holdFrames = 20; // keep the voice gate open 200ms after the last voiced frame (word endings)
  private attackFrames = 2; // need 2 voiced frames in a row (20ms) to open — ignores clicks / clatter
  private hold = 0;
  private attack = 0;
  private gate = 0;

  private frame = new Float32Array(FRAME);
  private prevIn = new Float32Array(FRAME); // RNNoise output lags input by one frame
  private framePos = 0;

  private queue = new Float32Array(QUEUE);
  private qRead = 0;
  private qWrite = FRAME; // one frame of pre-roll latency
  private qSize = FRAME;

  // ---- automatic input level (before the AI filter) ----------------------------------
  // Phones deliver a much quieter signal than laptops. Lift it towards a common level, but never
  // so far that the room's own hiss gets loud (that would read as NOISE everywhere).
  private agcOn = true;
  private trim = 1; // manual sensitivity (menu), linear
  private peak = 0.02; // level of what is happening (fast up, ~1.5 s down)
  private floor = 0.002; // the room's background hiss (fast down, slow up)
  private agc = 1; // the gain applied
  private applied = 1; // last frame's total gain (for click-free ramps)

  // stats posted to the main thread
  private statVad = 0;
  private statIn = 0;
  private statOut = 0;
  private statFrames = 0;
  private alive = true;

  constructor(options: {
    processorOptions?: { mode?: Mode; threshold?: number; wasmBinary?: ArrayBuffer };
  }) {
    super();
    const po = options?.processorOptions ?? {};
    this.mode = po.mode ?? "voice";
    this.threshold = po.threshold ?? 0.8;
    createRNNWasmModule({ wasmBinary: po.wasmBinary })
      .then((mod: RnnModule) => {
        if (!this.alive) return;
        this.mod = mod;
        this.state = mod._rnnoise_create();
        this.inPtr = mod._malloc(FRAME * 4);
        this.outPtr = mod._malloc(FRAME * 4);
        this.port.postMessage({ type: "ready" });
      })
      .catch((err: unknown) => {
        this.port.postMessage({ type: "error", message: String(err) });
      });

    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data || {};
      if (d.type === "mode") this.mode = d.mode;
      if (d.type === "threshold") this.threshold = d.value;
      if (d.type === "trim") this.trim = Math.pow(10, (Number(d.db) || 0) / 20);
      if (d.type === "agc") this.agcOn = !!d.on;
      if (d.type === "dispose") this.dispose();
    };
    if (sampleRate !== 48000) {
      this.port.postMessage({ type: "warn", message: `RNNoise expects 48kHz, got ${sampleRate}` });
    }
  }

  private dispose() {
    if (!this.alive) return;
    this.alive = false;
    if (!this.mod) return;
    this.mod._free(this.inPtr);
    this.mod._free(this.outPtr);
    this.mod._rnnoise_destroy(this.state);
  }

  private processFrame() {
    const m = this.mod;
    if (!m) return;
    const heap = m.HEAPF32; // re-read: memory may grow
    const inBase = this.inPtr >> 2;
    const outBase = this.outPtr >> 2;
    const f = this.frame;

    // automatic level: measure, decide, then apply with a ramp and a soft ceiling
    let e = 0;
    for (let i = 0; i < FRAME; i++) e += f[i] * f[i];
    const rms = Math.sqrt(e / FRAME);
    this.peak = Math.max(rms, this.peak * 0.9934); // ≈1.5 s release
    this.floor = rms < this.floor ? this.floor + (rms - this.floor) * 0.2 : this.floor * 1.0003; // ≈ ×2 in 2.3 s
    if (this.agcOn && this.mode === "noise") {
      // NOISE is about the surroundings: lift the ambient bed itself (traffic, wind, rooms) to a level
      // you can hear, as if listening closely — while loud events still stay clear of clipping
      const AMBIENT = 0.012; // ≈ −38 dBFS for the background
      const PEAK_MAX = 0.35; // loud moments never pushed above ≈ −9 dBFS
      const want = Math.min(16, Math.max(0.5, Math.min(AMBIENT / Math.max(this.floor, 1e-5), PEAK_MAX / Math.max(this.peak, 1e-5))));
      this.agc += (want - this.agc) * (want < this.agc ? 0.3 : 0.008);
    } else if (this.agcOn && this.peak > this.floor * 3 && this.peak > 0.0008) {
      // VOICE: level what is happening (a voice), but never lift the room's hiss
      const TARGET = 0.08; // ≈ −22 dBFS for what is happening
      const FLOOR_MAX = 0.003; // ≈ −50 dBFS: the hiss may never be lifted above this
      const want = Math.min(8, Math.max(0.5, Math.min(TARGET / this.peak, FLOOR_MAX / Math.max(this.floor, 1e-5))));
      // turn down quickly (no clipping), turn up slowly (no pumping)
      this.agc += (want - this.agc) * (want < this.agc ? 0.3 : 0.012);
    } else if (!this.agcOn) {
      this.agc = 1;
    }
    const total = this.agc * this.trim;
    for (let i = 0; i < FRAME; i++) {
      const g = this.applied + (total - this.applied) * (i / FRAME);
      let x = f[i] * g;
      const ax = Math.abs(x);
      if (ax > 0.8) x = Math.sign(x) * (0.8 + 0.2 * Math.tanh((ax - 0.8) / 0.2)); // soft ceiling
      f[i] = x;
    }
    this.applied = total;

    for (let i = 0; i < FRAME; i++) heap[inBase + i] = f[i] * SCALE;

    const vad = m._rnnoise_process_frame(this.state, this.outPtr, this.inPtr);
    const h = m.HEAPF32;

    if (vad >= this.threshold) {
      this.attack++;
      if (this.attack >= this.attackFrames || this.hold > 0) this.hold = this.holdFrames;
    } else {
      this.attack = 0;
      if (this.hold > 0) this.hold--;
    }
    const voiceOn = this.hold > 0 ? 1 : 0;
    const target = this.mode === "voice" ? voiceOn : 1 - 0.9 * voiceOn;

    let eIn = 0;
    let eOut = 0;
    const prev = this.prevIn;
    for (let i = 0; i < FRAME; i++) {
      // smooth gate (≈2ms ramp)
      this.gate += (target - this.gate) * 0.01;
      const den = h[outBase + i] / SCALE;
      const raw = prev[i];
      let y: number;
      if (this.mode === "voice") {
        y = den * this.gate;
      } else {
        y = (raw - den) * this.gate;
      }
      eIn += raw * raw;
      eOut += y * y;
      this.queue[this.qWrite] = y;
      this.qWrite = (this.qWrite + 1) % QUEUE;
    }
    this.qSize = Math.min(QUEUE, this.qSize + FRAME);
    this.prevIn.set(f);

    this.statVad = Math.max(this.statVad, vad);
    this.statIn += eIn / FRAME;
    this.statOut += eOut / FRAME;
    this.statFrames++;
    if (this.statFrames >= 5) {
      // ≈ every 50ms
      this.port.postMessage({
        type: "stats",
        vad: this.statVad,
        voice: voiceOn,
        inRms: Math.sqrt(this.statIn / this.statFrames),
        outRms: Math.sqrt(this.statOut / this.statFrames),
        gain: this.applied,
      });
      this.statVad = 0;
      this.statIn = 0;
      this.statOut = 0;
      this.statFrames = 0;
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (!this.alive) return false;
    const input = inputs[0]?.[0];
    const outChannels = outputs[0];
    const n = outChannels[0]?.length ?? 128;

    if (input) {
      for (let i = 0; i < input.length; i++) {
        this.frame[this.framePos++] = input[i];
        if (this.framePos === FRAME) {
          this.processFrame();
          this.framePos = 0;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      let s = 0;
      if (this.qSize > 0) {
        s = this.queue[this.qRead];
        this.qRead = (this.qRead + 1) % QUEUE;
        this.qSize--;
      }
      for (let c = 0; c < outChannels.length; c++) outChannels[c][i] = s;
    }
    return true;
  }
}

registerProcessor("rnnoise-processor", RnnoiseProcessor);
