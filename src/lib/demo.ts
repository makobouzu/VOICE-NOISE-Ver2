import type { Mode } from "./config";
import { toLatLng } from "./geo";
import type { Recording } from "./recordings";

/**
 * `?demo=1` — sample walks around the current origin to preview the visuals without Firebase.
 * Nothing is saved. Audio is synthesised in the browser (see Player: "demo:" URLs).
 */
const SAMPLES: { mode: Mode; title: string; description: string }[] = [
  { mode: "voice", title: "Scramble, 18:40", description: "Thousands of voices crossing at once. The filter kept only the fragments it was sure were human." },
  { mode: "noise", title: "Under the tracks", description: "Everything the AI threw away beneath the elevated line: steel, wind, brakes, a dog." },
  { mode: "voice", title: "Convenience store queue", description: "Greetings, a beep, a half sentence. Then silence where the music was." },
  { mode: "noise", title: "Rain on a vending machine", description: "Labelled noise. Listened to for six minutes." },
  { mode: "voice", title: "Late shift, back alley", description: "Two cooks on a break. Their laughter survived the filter; the extractor fans did not." },
  { mode: "noise", title: "Overpass hum", description: "The traffic the city has decided not to hear." },
  { mode: "voice", title: "Station announcement echo", description: "Is a recorded voice still a voice? The filter thought so." },
  { mode: "noise", title: "Construction, 07:15", description: "Hammers, a radio, a crane warning tone — all discarded." },
  { mode: "voice", title: "Park bench, Sunday", description: "Children counting, someone on the phone, a busker tuning." },
  { mode: "noise", title: "Air-conditioner alley", description: "Outdoor units breathing in unison between two towers." },
  { mode: "voice", title: "Crossing the bridge", description: "Snippets of three languages over the river." },
  { mode: "noise", title: "Night bus terminal", description: "Idling engines and the hiss of doors." },
  { mode: "voice", title: "Shotengai at dusk", description: "Shop calls and bargaining, stripped of the street around them." },
  { mode: "noise", title: "Pachinko doorway", description: "A wall of metal rain every time the doors slid open." },
];

export function demoRecordings(): Recording[] {
  let s = 99;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return SAMPLES.map((sample, i) => {
    let x = (r() - 0.5) * 1300;
    let z = (r() - 0.5) * 1300;
    let h = r() * Math.PI * 2;
    const steps = 24 + Math.floor(r() * 60);
    const path = Array.from({ length: steps }, (_, k) => {
      h += (r() - 0.5) * 0.5;
      x += Math.cos(h) * 7;
      z += Math.sin(h) * 7;
      return { ...toLatLng(x, z), t: k * 1000 };
    });
    const duration = steps;
    const levels = Array.from({ length: duration * 10 }, (_, k) =>
      Math.max(0, Math.sin(k * 0.07 + i) * 0.4 + r() * 0.5 - (sample.mode === "voice" ? 0.2 : 0)),
    );
    return {
      id: `demo-${i}`,
      mode: sample.mode,
      title: sample.title,
      description: sample.description,
      createdAt: new Date(Date.now() - i * 5_400_000),
      duration,
      path,
      levels,
      audioUrl: `demo:${sample.mode}:${i}`,
      audioPath: "",
      mimeType: "",
      distance: steps * 7,
    };
  });
}

/** synthesised stand-in audio for demo items */
export function synthDemo(ctx: BaseAudioContext, mode: Mode, seconds: number, seed: number): AudioBuffer {
  const sr = 22050;
  const n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(1, n, sr);
  const d = buf.getChannelData(0);
  let s = seed * 7919 + 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  if (mode === "voice") {
    // babble: syllable-shaped harmonic bursts with drifting pitch
    let f0 = 140;
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      if (i % 2205 === 0) f0 = 110 + rnd() * 140;
      const syl = Math.max(0, Math.sin(t * Math.PI * 4.3 + Math.sin(t * 1.3) * 2)) ** 2;
      const phrase = Math.sin(t * 0.9 + seed) > -0.3 ? 1 : 0.05;
      phase += (2 * Math.PI * f0) / sr;
      let v = 0;
      for (let k = 1; k < 9; k++) v += Math.sin(phase * k) * (k === 3 || k === 5 ? 0.6 : 0.25) / k;
      d[i] = v * syl * phrase * 0.35 + (rnd() * 2 - 1) * 0.004;
    }
  } else {
    // urban noise: brown rumble + hiss + clanks
    let b = 0;
    for (let i = 0; i < n; i++) {
      const w = rnd() * 2 - 1;
      b = (b + 0.02 * w) / 1.02;
      const t = i / sr;
      const swell = 0.5 + 0.5 * Math.sin(t * 0.4 + seed);
      d[i] = b * 3.2 * swell + w * 0.05 * (0.4 + swell);
      if (rnd() < 0.00004) for (let k = 0; k < 900 && i + k < n; k++) d[i + k] += Math.sin(k * 0.9) * Math.exp(-k / 180) * 0.5;
    }
  }
  return buf;
}
