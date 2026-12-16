import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Mode } from "@/lib/config";
import { toLocal } from "@/lib/geo";
import type { PathPoint, Recording } from "@/lib/recordings";
import { ACCENT_HEX } from "./theme";

const BEAM_H = 110;
const LINE_Y = 2.0;

/** every fat-line material, so the scene can update their resolution on resize */
export const lineMaterials = new Set<LineMaterial>();

function lineMat(color: string, width: number, opts: { opacity?: number; depthTest?: boolean } = {}) {
  const m = new LineMaterial({
    color: new THREE.Color(color).getHex(),
    linewidth: width, // px
    transparent: true,
    opacity: opts.opacity ?? 1,
    depthTest: opts.depthTest ?? true,
    depthWrite: false,
  });
  m.resolution.set(window.innerWidth, window.innerHeight);
  lineMaterials.add(m);
  return m;
}

/** VOICE = blue □, NOISE = red □ (same shape, colour tells them apart) */
function iconTexture(mode: Mode) {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const g = c.getContext("2d")!;
  const col = ACCENT_HEX[mode];
  g.fillStyle = "#0a0a0c";
  g.fillRect(22, 22, 84, 84);
  g.strokeStyle = col;
  g.lineWidth = 12;
  g.strokeRect(22, 22, 84, 84);
  g.fillStyle = col;
  g.fillRect(s / 2 - 12, s / 2 - 12, 24, 24);
  // corner ticks
  g.lineWidth = 5;
  g.beginPath();
  for (const [x, y, dx, dy] of [
    [4, 4, 1, 1],
    [124, 4, -1, 1],
    [4, 124, 1, -1],
    [124, 124, -1, -1],
  ]) {
    g.moveTo(x, y + dy * 14);
    g.lineTo(x, y);
    g.lineTo(x + dx * 14, y);
  }
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let ICONS: Record<Mode, THREE.Texture> | null = null;
const icons = () => (ICONS ??= { voice: iconTexture("voice"), noise: iconTexture("noise") });

/** if the recorder didn't move, draw a small circle so it still reads as a line */
function expandStatic(path: PathPoint[]) {
  const loc = path.map((p) => ({ ...toLocal(p.lat, p.lng), t: p.t }));
  const span = loc.length > 1 ? Math.hypot(loc[loc.length - 1].x - loc[0].x, loc[loc.length - 1].z - loc[0].z) : 0;
  if (loc.length >= 2 && span > 2) return loc;
  const c = loc[0];
  const tEnd = Math.max(1, path[path.length - 1].t);
  return Array.from({ length: 33 }, (_, i) => {
    const a = (i / 32) * Math.PI * 2;
    return { x: c.x + Math.cos(a) * 8, z: c.z + Math.sin(a) * 8, t: (i / 32) * tEnd };
  });
}

export interface RecVisual {
  rec: Recording | null;
  mode: Mode;
  group: THREE.Group;
  pin: THREE.Sprite;
  route: Line2;
  xray: Line2;
  played: Line2;
  /** local-space points with time fraction (0..1) */
  local: { x: number; z: number; tf: number }[];
  setState(state: "normal" | "dim" | "selected"): void;
  /** routes are hidden until their recording is played */
  setRouteVisible(on: boolean): void;
  setProgress(frac: number): void;
}

export function buildRecVisual(rec: Pick<Recording, "mode" | "path">, live = false): RecVisual {
  const mode = rec.mode;
  const col = ACCENT_HEX[mode];
  const group = new THREE.Group();
  const pts = expandStatic(rec.path);
  const tEnd = Math.max(1, pts[pts.length - 1].t);
  const flat = pts.flatMap((p) => [p.x, LINE_Y, p.z]);

  // the route: bright fat line in the pin colour
  const geo = new LineGeometry();
  geo.setPositions(flat);
  const route = new Line2(geo, lineMat(col, live ? 5 : 3.5));
  route.computeLineDistances();
  route.renderOrder = 6;
  group.add(route);

  // x-ray copy so routes stay readable behind buildings
  const xray = new Line2(geo, lineMat(col, 2, { opacity: 0.5, depthTest: false }));
  xray.renderOrder = 5;
  group.add(xray);

  // played part (during playback)
  const playedGeo = new LineGeometry();
  playedGeo.setPositions(flat.slice(0, 6));
  const played = new Line2(playedGeo, lineMat("#ffffff", 6, { depthTest: false }));
  played.visible = false;
  played.renderOrder = 7;
  group.add(played);

  // beam + pin at the start
  const s = pts[0];
  const bg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(s.x, 0, s.z), new THREE.Vector3(s.x, BEAM_H, s.z)]);
  const beam = new THREE.Line(bg, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.75 }));
  group.add(beam);

  const pin = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: icons()[mode], sizeAttenuation: false, depthTest: false, transparent: true }),
  );
  pin.position.set(s.x, BEAM_H, s.z);
  pin.scale.setScalar(live ? 0.05 : 0.04);
  pin.renderOrder = 10;
  group.add(pin);

  // archived routes start hidden (shown when played); the live recording route is always shown
  route.visible = xray.visible = live;

  const local = pts.map((p) => ({ x: p.x, z: p.z, tf: p.t / tEnd }));
  let lastFrac = -2;

  return {
    rec: null,
    mode,
    group,
    pin,
    route,
    xray,
    played,
    local,
    setState(state) {
      const rm = route.material as LineMaterial;
      rm.linewidth = state === "selected" ? 5 : 3.5;
      rm.opacity = state === "dim" ? 0.3 : 1;
      (xray.material as LineMaterial).opacity = state === "dim" ? 0.12 : 0.5;
      pin.scale.setScalar(state === "selected" ? 0.058 : 0.04);
      (pin.material as THREE.SpriteMaterial).opacity = state === "dim" ? 0.5 : 1;
      if (state !== "selected") this.setProgress(-1);
    },
    setRouteVisible(on) {
      route.visible = xray.visible = on;
      if (!on) this.setProgress(-1);
    },
    setProgress(frac) {
      if (frac < 0 || !route.visible) {
        played.visible = false;
        lastFrac = -2;
        return;
      }
      if (Math.abs(frac - lastFrac) < 0.002) return;
      lastFrac = frac;
      // positions up to the playhead (interpolated last point)
      let i = 1;
      while (i < local.length - 1 && local[i].tf < frac) i++;
      const a = local[i - 1];
      const b = local[i];
      const k = b.tf > a.tf ? Math.min(1, Math.max(0, (frac - a.tf) / (b.tf - a.tf))) : 0;
      const arr: number[] = [];
      for (let j = 0; j < i; j++) arr.push(local[j].x, LINE_Y + 0.3, local[j].z);
      arr.push(a.x + (b.x - a.x) * k, LINE_Y + 0.3, a.z + (b.z - a.z) * k);
      if (arr.length < 6) arr.push(arr[0], arr[1], arr[2]);
      played.geometry.dispose();
      const g = new LineGeometry();
      g.setPositions(arr);
      played.geometry = g;
      (played.material as LineMaterial).color.set(mode === "voice" && document.body.dataset.mode !== "noise" ? "#0b0b0c" : "#ffffff");
      played.visible = true;
    },
  };
}

export function disposeVisual(v: RecVisual) {
  v.group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mat = m.material as THREE.Material | undefined;
    if (mat) {
      if (mat instanceof LineMaterial) lineMaterials.delete(mat);
      mat.dispose();
    }
  });
}
