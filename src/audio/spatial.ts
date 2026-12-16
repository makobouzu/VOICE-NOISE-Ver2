/**
 * VOICE effect — "voices arriving from all around you".
 * The signal is split into 4 HRTF-panned copies that slowly orbit the listener
 * at different radii/heights/delays, plus a synthetic hall reverb.
 * Best with headphones.
 */
export interface SpatialChain {
  input: GainNode;
  output: GainNode;
  dispose(): void;
}

function makeImpulse(ctx: BaseAudioContext, seconds = 2.8, decay = 3.2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (i < 200 ? i / 200 : 1);
    }
  }
  return buf;
}

export function createSurround(ctx: AudioContext): SpatialChain {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  dry.gain.value = 0.85;

  const voices = [
    { delay: 0.0, radius: 1.6, speed: 0.11, phase: 0, y: 0.0, gain: 0.9 },
    { delay: 0.023, radius: 2.4, speed: -0.07, phase: Math.PI * 0.5, y: 0.6, gain: 0.55 },
    { delay: 0.047, radius: 3.2, speed: 0.05, phase: Math.PI, y: -0.3, gain: 0.45 },
    { delay: 0.083, radius: 4.5, speed: -0.04, phase: Math.PI * 1.5, y: 1.2, gain: 0.35 },
  ].map((v) => {
    const d = ctx.createDelay(0.5);
    d.delayTime.value = v.delay;
    const g = ctx.createGain();
    g.gain.value = v.gain;
    const p = ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = 1;
    input.connect(d).connect(g).connect(p).connect(dry);
    return { ...v, panner: p, nodes: [d, g, p] as AudioNode[] };
  });

  const convolver = ctx.createConvolver();
  convolver.buffer = makeImpulse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.32;
  input.connect(convolver).connect(wet).connect(output);
  dry.connect(output);

  const t0 = ctx.currentTime;
  const tick = () => {
    const t = ctx.currentTime - t0;
    const at = ctx.currentTime + 0.05;
    for (const v of voices) {
      const a = v.phase + t * v.speed * Math.PI * 2;
      const p = v.panner;
      if (p.positionX) {
        p.positionX.linearRampToValueAtTime(Math.cos(a) * v.radius, at);
        p.positionY.linearRampToValueAtTime(v.y + Math.sin(t * 0.3 + v.phase) * 0.4, at);
        p.positionZ.linearRampToValueAtTime(Math.sin(a) * v.radius, at);
      } else {
        p.setPosition(Math.cos(a) * v.radius, v.y, Math.sin(a) * v.radius);
      }
    }
  };
  tick();
  const timer = window.setInterval(tick, 50);

  return {
    input,
    output,
    dispose() {
      window.clearInterval(timer);
      try {
        input.disconnect();
        output.disconnect();
        dry.disconnect();
        convolver.disconnect();
        wet.disconnect();
        voices.forEach((v) => v.nodes.forEach((n) => n.disconnect()));
      } catch {
        /* already disconnected */
      }
    },
  };
}
