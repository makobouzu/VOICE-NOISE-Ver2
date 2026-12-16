let ctx: AudioContext | null = null;
let wasm: Promise<ArrayBuffer> | null = null;
let workletLoaded: Promise<void> | null = null;

/** One shared 48kHz AudioContext (RNNoise's native rate). Create inside a user gesture. */
export function audioCtx(): AudioContext {
  if (!ctx) {
    const AC: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC({ sampleRate: 48000, latencyHint: "interactive" });
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export function loadRnnoise(): Promise<{ wasm: ArrayBuffer }> {
  const c = audioCtx();
  if (!workletLoaded) workletLoaded = c.audioWorklet.addModule("/worklets/rnnoise-processor.js");
  if (!wasm) wasm = fetch("/worklets/rnnoise.wasm").then((r) => r.arrayBuffer());
  return Promise.all([workletLoaded, wasm]).then(([, w]) => ({ wasm: w }));
}
