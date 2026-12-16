import type { Mode } from "./config";
import { toLatLng } from "./geo";
import type { Recording } from "./recordings";

/** `?demo=1` — synthetic walks around the centre to preview the visuals without Firebase (not saved). */
export function demoRecordings(n = 14): Recording[] {
  let s = 99;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: n }, (_, i) => {
    const mode: Mode = i % 2 ? "noise" : "voice";
    let x = (r() - 0.5) * 1400;
    let z = (r() - 0.5) * 1400;
    let h = r() * Math.PI * 2;
    const steps = 20 + Math.floor(r() * 120);
    const path = Array.from({ length: steps }, (_, k) => {
      h += (r() - 0.5) * 0.5;
      x += Math.cos(h) * 6;
      z += Math.sin(h) * 6;
      return { ...toLatLng(x, z), t: k * 2000 };
    });
    const duration = steps * 2;
    const levels = Array.from({ length: duration * 10 }, (_, k) =>
      Math.max(0, Math.sin(k * 0.07 + i) * 0.4 + r() * 0.5 - (mode === "voice" ? 0.2 : 0)),
    );
    return {
      id: `demo-${i}`,
      mode,
      title: `${mode.toUpperCase()}_DEMO_${String(i).padStart(2, "0")}`,
      description: "Demo data — not stored.",
      createdAt: new Date(Date.now() - i * 3_600_000),
      duration,
      path,
      levels,
      audioUrl: "",
      audioPath: "",
      mimeType: "",
      distance: steps * 6,
    };
  });
}
