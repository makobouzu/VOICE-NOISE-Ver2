import type { Mode } from "@/lib/config";
import { audioCtx } from "./context";
import { synthDemo } from "@/lib/demo";

const cache = new Map<string, AudioBuffer>();

/**
 * Archive player with free seeking.
 * The file is fetched once and decoded to an AudioBuffer, so any position can be
 * played instantly (MediaRecorder WebM files have no seek index, so <audio> seeking is unreliable).
 * Falls back to <audio> if the browser cannot decode the format.
 * NOTE: needs CORS on the Firebase Storage bucket (README 3-6).
 */
export class Player {
  private mode: Mode = "voice";
  private input: GainNode | null = null;
  private out: GainNode | null = null;
  analyser: AnalyserNode | null = null;
  private buf = new Float32Array(1024);

  private buffer: AudioBuffer | null = null;
  private src: AudioBufferSourceNode | null = null;
  private startedAt = 0; // ctx time when offset 0 would have played
  private pausedAt = 0;
  private el: HTMLAudioElement | null = null; // fallback
  private elSrc: MediaElementAudioSourceNode | null = null;
  private url = "";
  private _playing = false;
  private fallbackDuration = 0;
  onEnded?: () => void;

  get loadedUrl() {
    return this.url;
  }

  private setupChain(mode: Mode) {
    const ctx = audioCtx();
    this.mode = mode;
    this.input = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.out = ctx.createGain();
    this.input.connect(this.analyser);
    // played back as recorded — no effects
    this.input.connect(this.out);
    this.out.connect(ctx.destination);
  }

  /** load (fetch + decode) without playing */
  async load(url: string, mode: Mode, durationHint = 0) {
    if (this.url === url && (this.buffer || this.el)) return;
    this.dispose();
    this.url = url;
    this.fallbackDuration = durationHint;
    this.setupChain(mode);
    const ctx = audioCtx();
    try {
      let b = cache.get(url);
      if (!b && url.startsWith("demo:")) {
        const [, m, seed] = url.split(":");
        b = synthDemo(ctx, m === "noise" ? "noise" : "voice", Math.max(5, durationHint), Number(seed) || 1);
        cache.set(url, b);
      }
      if (!b) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        b = await ctx.decodeAudioData(await res.arrayBuffer());
        cache.set(url, b);
        if (cache.size > 4) cache.delete(cache.keys().next().value as string);
      }
      this.buffer = b;
    } catch (e) {
      // fallback: streaming <audio>
      console.warn("[player] decode failed, using <audio>", e);
      const el = new Audio();
      el.crossOrigin = "anonymous";
      el.preload = "auto";
      el.src = url;
      this.el = el;
      this.elSrc = ctx.createMediaElementSource(el);
      this.elSrc.connect(this.input!);
      el.onended = () => {
        this._playing = false;
        this.pausedAt = 0;
        this.onEnded?.();
      };
      // neither way can read it: say so instead of staying silent
      await new Promise<void>((resolve, reject) => {
        const t = window.setTimeout(resolve, 15000); // slow network: let play() try anyway
        el.oncanplay = () => {
          window.clearTimeout(t);
          resolve();
        };
        el.onerror = () => {
          window.clearTimeout(t);
          const fmt = /\.webm|webm/i.test(url) ? "WEBM" : /\.ogg|ogg/i.test(url) ? "OGG" : "THIS FORMAT";
          reject(new Error(`${fmt} RECORDING CAN'T PLAY IN THIS BROWSER`));
        };
        el.load();
      });
    }
    this.pausedAt = 0;
  }

  get duration() {
    if (this.buffer) return this.buffer.duration;
    const d = this.el?.duration;
    return d && Number.isFinite(d) ? d : this.fallbackDuration;
  }

  get currentTime() {
    if (this.el) return this.el.currentTime;
    if (!this._playing) return this.pausedAt;
    return Math.min(this.duration, audioCtx().currentTime - this.startedAt);
  }

  get playing() {
    return this._playing;
  }

  /** play from `offset` seconds (defaults to the paused position) */
  async play(offset?: number) {
    const ctx = audioCtx();
    const at = Math.max(0, Math.min(offset ?? this.pausedAt, Math.max(0, this.duration - 0.05)));
    if (this.el) {
      this.el.currentTime = at;
      await this.el.play();
      this._playing = true;
      return;
    }
    if (!this.buffer || !this.input) return;
    this.killSource();
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.input);
    src.onended = () => {
      if (this.src !== src) return; // replaced by a seek
      this._playing = false;
      this.pausedAt = 0;
      this.src = null;
      this.onEnded?.();
    };
    src.start(0, at);
    this.src = src;
    this.startedAt = ctx.currentTime - at;
    this._playing = true;
  }

  pause() {
    if (this.el) {
      this.el.pause();
      this._playing = false;
      return;
    }
    this.pausedAt = this.currentTime;
    this.killSource();
    this._playing = false;
  }

  seek(t: number) {
    const at = Math.max(0, Math.min(t, this.duration));
    if (this._playing) void this.play(at);
    else {
      this.pausedAt = at;
      if (this.el) this.el.currentTime = at;
    }
  }

  private killSource() {
    if (!this.src) return;
    const s = this.src;
    this.src = null;
    try {
      s.stop();
      s.disconnect();
    } catch {
      /* noop */
    }
  }

  /** current RMS 0..~0.5 */
  level(): number {
    if (!this.analyser || !this._playing) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < this.buf.length; i++) s += this.buf[i] * this.buf[i];
    return Math.sqrt(s / this.buf.length);
  }

  dispose() {
    this.killSource();
    if (this.el) {
      this.el.pause();
      this.el.removeAttribute("src");
    }
    try {
      this.elSrc?.disconnect();
      this.input?.disconnect();
      this.analyser?.disconnect();
      this.out?.disconnect();
    } catch {
      /* noop */
    }
    this.el = null;
    this.elSrc = null;
    this.buffer = null;
    this.input = null;
    this.analyser = null;
    this._playing = false;
    this.pausedAt = 0;
    this.url = "";
    void this.mode;
  }
}
