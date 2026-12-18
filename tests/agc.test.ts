/**
 * The input level stage in the AI-filter worklet (public/worklets, built by `yarn worklet`).
 * Synthetic signals stand in for a quiet phone mic and a hot laptop mic.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const JS = path.resolve(__dirname, "../public/worklets/rnnoise-processor.js");
const WASM = path.resolve(__dirname, "../public/worklets/rnnoise.wasm");
type Stats = { gain: number; inRms: number; outRms: number };
let Ctor: new (o: unknown) => { process(i: Float32Array[][], o: Float32Array[][]): boolean; port: { onmessage: ((e: { data: unknown }) => void) | null } };
const stats: Stats[] = [];

beforeAll(async () => {
  if (!existsSync(JS)) throw new Error("run `yarn worklet` first");
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = 48000;
  g.registerProcessor = (_n: string, c: typeof Ctor) => (Ctor = c);
  g.AudioWorkletProcessor = class {
    port = { postMessage: (m: { type: string } & Stats) => m.type === "stats" && stats.push(m), onmessage: null };
  };
  await import(pathToFileURL(JS).href);
});

async function run(mode: "voice" | "noise", seconds: number, sample: (t: number) => number) {
  stats.length = 0;
  const wasm = readFileSync(WASM).buffer;
  const p = new Ctor({ processorOptions: { mode, wasmBinary: wasm } });
  await new Promise((r) => setTimeout(r, 150));
  let t = 0;
  for (let b = 0; b < (48000 / 128) * seconds; b++) {
    const inp = new Float32Array(128);
    for (let i = 0; i < 128; i++, t++) inp[i] = sample(t / 48000);
    p.process([[inp]], [[new Float32Array(128)]]);
  }
  return (s: number) => stats[Math.min(stats.length - 1, Math.floor(s * 20))];
}

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const voice = (amp: number) => (t: number) => {
  if (t < 3) return rnd() * 0.0004;
  const f0 = 140 + 20 * Math.sin(t * 6);
  let v = 0;
  for (let k = 1; k < 12; k++) v += Math.sin(2 * Math.PI * f0 * k * t) / k;
  return v * amp * (0.6 + 0.4 * Math.sin(t * 9)) + rnd() * amp * 0.6 + rnd() * 0.0004;
};

describe("VOICE: phone and laptop end up at a similar level", () => {
  it("a quiet phone is lifted, a hot laptop is turned down", async () => {
    const phone = (await run("voice", 8, voice(0.012)))(7.9);
    const laptop = (await run("voice", 8, voice(0.18)))(7.9);
    expect(phone.gain).toBeGreaterThan(4);
    expect(laptop.gain).toBeLessThan(1);
    expect(phone.inRms / laptop.inRms).toBeGreaterThan(0.6);
    expect(phone.inRms / laptop.inRms).toBeLessThan(1.6);
  });
  it("a silent room's hiss is never lifted above about -50 dBFS", async () => {
    const at = await run("voice", 6, () => rnd() * 0.0007);
    expect(at(5.9).inRms).toBeLessThan(0.0035);
  });
});

describe("NOISE: the surroundings become audible", () => {
  it("street ambience on a phone is lifted to a listening level", async () => {
    let lp = 0;
    const at = await run("noise", 6, () => ((lp += (rnd() - lp) * 0.08), lp * 0.0075));
    expect(at(5.5).gain).toBeGreaterThan(8);
    expect(at(5.5).outRms).toBeGreaterThan(0.008);
  });
});
