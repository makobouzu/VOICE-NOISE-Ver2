import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { VectorTile, classifyRings } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import type { Mode } from "@/lib/config";
import { toLatLng, toLocal } from "@/lib/geo";
import { lineMaterials } from "./recordings";

/**
 * Real ground information from GSI (国土地理院) vector tiles:
 *   roads (RdCL), railways (RailCL), water areas (WA)
 * - roads/rails on bridges or viaducts are lifted, tunnels/subways are drawn faintly
 * - tiles are streamed around the camera target (zoom 16 ≈ 500 m per tile)
 *
 * Source: 国土地理院ベクトルタイル (Geospatial Information Authority of Japan). Attribution required.
 * Japan only — outside Japan simply nothing is drawn.
 */

const Z = 16;
const TEMPLATES = (process.env.NEXT_PUBLIC_GSI_VT_URL
  ? [process.env.NEXT_PUBLIC_GSI_VT_URL]
  : [
      "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/{z}/{x}/{y}.pbf",
      "https://cyberjapandata.gsi.go.jp/xyz/experimental_bvmap/{z}/{x}/{y}.pbf",
    ]
);
// layer names differ between the "optimal" and "experimental" tile sets
const LAYERS = {
  road: ["RdCL", "road"],
  rail: ["RailCL", "railway"],
  water: ["WA", "waterarea"],
};

type Kind = "roadMajor" | "roadMid" | "roadMinor" | "roadUnder" | "rail" | "railUnder";

const STYLE: Record<Kind, { width: number; voice: string; noise: string; opacity: number }> = {
  roadMajor: { width: 2.4, voice: "#3a3a3c", noise: "#c9ced8", opacity: 0.9 },
  roadMid: { width: 1.6, voice: "#5a5a5e", noise: "#8d93a0", opacity: 0.85 },
  roadMinor: { width: 0.9, voice: "#8c8c90", noise: "#4b505c", opacity: 0.8 },
  roadUnder: { width: 1.0, voice: "#a0a0a4", noise: "#3a3e48", opacity: 0.45 },
  rail: { width: 2.2, voice: "#0b0b0c", noise: "#ff7a33", opacity: 0.95 },
  railUnder: { width: 1.4, voice: "#6a6a70", noise: "#8a4a2a", opacity: 0.5 },
};
const WATER = { voice: new THREE.Color("#c9d2da"), noise: new THREE.Color("#04070d") };

const ELEVATED_Y = 8;
const GROUND_Y = 0.35;

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? NaN));

function lngLat(tx: number, ty: number, px: number, py: number, extent: number) {
  const n = 2 ** Z;
  const lng = ((tx + px / extent) / n) * 360 - 180;
  const k = Math.PI - (2 * Math.PI * (ty + py / extent)) / n;
  const lat = (Math.atan(Math.sinh(k)) * 180) / Math.PI;
  return { lat, lng };
}

function tileOf(lat: number, lng: number) {
  const n = 2 ** Z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { x, y };
}

function classifyRoad(p: Record<string, unknown>): { kind: Kind; elevated: boolean } {
  const code = num(p.vt_code ?? p.ftCode);
  const ctg = str(p.vt_rdctg ?? p.rdCtg);
  const width = str(p.vt_rnkwidth ?? p.rnkWidth);
  const motorway = num(p.vt_motorway ?? p.motorway) === 1;
  const variant = Number.isFinite(code) ? code % 10 : 1; // x1 normal, x2 tunnel, x3 bridge/elevated
  if (variant === 2) return { kind: "roadUnder", elevated: false };
  const elevated = variant === 3;
  if (motorway || /高速|国道/.test(ctg)) return { kind: "roadMajor", elevated };
  if (/都道府県|県道/.test(ctg) || /13m|19\.5m/.test(width)) return { kind: "roadMid", elevated };
  return { kind: "roadMinor", elevated };
}

function classifyRail(p: Record<string, unknown>): { kind: Kind; elevated: boolean } | null {
  const state = str(p.vt_railstate ?? p.railState);
  const type = str(p.vt_rtcode ?? p.rtCode ?? p.railType);
  const sngl = str(p.vt_sngldbl ?? p.snglDbl);
  if (/非表示/.test(sngl)) return null;
  if (/トンネル|地下/.test(state) || /地下鉄/.test(type)) return { kind: "railUnder", elevated: false };
  return { kind: "rail", elevated: /橋|高架/.test(state) };
}

interface TileEntry {
  key: string;
  group: THREE.Group | null;
  center: { x: number; z: number };
  aborted?: boolean;
}

export class GroundMap {
  readonly object = new THREE.Group();
  private mats = new Map<Kind, LineMaterial>();
  private waterMat = new THREE.MeshBasicMaterial({ color: WATER.voice, depthWrite: false, side: THREE.DoubleSide });
  private tiles = new Map<string, TileEntry>();
  private queue: { tx: number; ty: number; key: string; d: number }[] = [];
  private active = 0;
  private template = 0;
  private failures = 0;
  private lastCenter = { x: Infinity, z: Infinity };
  private radius = window.innerWidth < 760 ? 950 : 1350;
  private mode: Mode = "voice";
  private generation = 0;

  constructor() {
    (Object.keys(STYLE) as Kind[]).forEach((k) => {
      const s = STYLE[k];
      const m = new LineMaterial({
        color: new THREE.Color(s.voice).getHex(),
        linewidth: s.width,
        transparent: true,
        opacity: s.opacity,
        depthWrite: false,
      });
      m.resolution.set(window.innerWidth, window.innerHeight);
      lineMaterials.add(m);
      this.mats.set(k, m);
    });
    this.object.renderOrder = 0;
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.mats.forEach((m, k) => m.color.set(STYLE[k][mode]));
    this.waterMat.color.copy(WATER[mode]);
  }

  /** drop everything (origin moved) */
  reset() {
    this.generation++;
    this.tiles.forEach((t) => this.disposeTile(t));
    this.tiles.clear();
    this.queue = [];
    this.lastCenter = { x: Infinity, z: Infinity };
  }

  /** stream tiles around the camera target (local metres) */
  update(target: { x: number; z: number }) {
    if (Math.hypot(target.x - this.lastCenter.x, target.z - this.lastCenter.z) < 150) return;
    this.lastCenter = { ...target };
    const ll = toLatLng(target.x, target.z);
    if (!(ll.lat > 20 && ll.lat < 46.5 && ll.lng > 122 && ll.lng < 154)) return; // Japan only
    const c = tileOf(ll.lat, ll.lng);
    const span = 4;
    const wanted = new Set<string>();
    const add: typeof this.queue = [];
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const tx = c.x + dx;
        const ty = c.y + dy;
        const mid = toLocal(lngLat(tx, ty, 0.5, 0.5, 1).lat, lngLat(tx, ty, 0.5, 0.5, 1).lng);
        const d = Math.hypot(mid.x - target.x, mid.z - target.z);
        if (d > this.radius + 300) continue;
        const key = `${tx}/${ty}`;
        wanted.add(key);
        if (!this.tiles.has(key)) add.push({ tx, ty, key, d });
      }
    }
    // evict far tiles
    this.tiles.forEach((t, key) => {
      if (!wanted.has(key) && Math.hypot(t.center.x - target.x, t.center.z - target.z) > this.radius * 2) {
        this.disposeTile(t);
        this.tiles.delete(key);
      }
    });
    add.sort((a, b) => a.d - b.d);
    this.queue = add;
    for (const q of add) {
      const mid = toLocal(lngLat(q.tx, q.ty, 0.5, 0.5, 1).lat, lngLat(q.tx, q.ty, 0.5, 0.5, 1).lng);
      this.tiles.set(q.key, { key: q.key, group: null, center: mid });
    }
    this.pump();
  }

  private pump() {
    while (this.active < 6 && this.queue.length) {
      const q = this.queue.shift()!;
      this.active++;
      const gen = this.generation;
      this.load(q.tx, q.ty)
        .then((group) => {
          const entry = this.tiles.get(q.key);
          if (gen !== this.generation || !entry || !group) {
            group?.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
            return;
          }
          entry.group = group;
          this.object.add(group);
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async load(tx: number, ty: number): Promise<THREE.Group | null> {
    if (this.template >= TEMPLATES.length) return null;
    const url = TEMPLATES[this.template].replace("{z}", String(Z)).replace("{x}", String(tx)).replace("{y}", String(ty));
    let buf: ArrayBuffer;
    try {
      const res = await fetch(url);
      if (res.status === 404) return null; // no data (sea etc.)
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = await res.arrayBuffer();
    } catch (e) {
      // repeated failures on this tile set → try the next one
      if (++this.failures >= 4 && this.template < TEMPLATES.length - 1) {
        console.warn("[ground] switching GSI tile set", e);
        this.template++;
        this.failures = 0;
        this.lastCenter = { x: Infinity, z: Infinity };
        this.tiles.forEach((t, k) => !t.group && this.tiles.delete(k));
      }
      return null;
    }
    this.failures = 0;
    return this.build(tx, ty, new VectorTile(new PbfReader(new Uint8Array(buf))));
  }

  private build(tx: number, ty: number, tile: VectorTile): THREE.Group {
    const group = new THREE.Group();
    const seg = new Map<Kind, number[]>();
    const push = (k: Kind, a: { x: number; z: number }, b: { x: number; z: number }, y: number) => {
      let arr = seg.get(k);
      if (!arr) seg.set(k, (arr = []));
      arr.push(a.x, y, a.z, b.x, y, b.z);
    };
    const layer = (names: string[]) => names.map((n) => tile.layers[n]).find(Boolean);

    const lines = (names: string[], classify: (p: Record<string, unknown>) => { kind: Kind; elevated: boolean } | null) => {
      const l = layer(names);
      if (!l) return;
      for (let i = 0; i < l.length; i++) {
        const f = l.feature(i);
        if (f.type !== 2) continue;
        const c = classify(f.properties);
        if (!c) continue;
        const y = c.elevated ? ELEVATED_Y : GROUND_Y + (c.kind.startsWith("rail") ? 0.2 : 0);
        for (const ring of f.loadGeometry()) {
          let prev: { x: number; z: number } | null = null;
          for (const pt of ring) {
            const ll = lngLat(tx, ty, pt.x, pt.y, f.extent);
            const p = toLocal(ll.lat, ll.lng);
            if (prev) push(c.kind, prev, p, y);
            prev = p;
          }
        }
      }
    };
    lines(LAYERS.road, classifyRoad);
    lines(LAYERS.rail, classifyRail);

    seg.forEach((arr, k) => {
      const g = new LineSegmentsGeometry();
      g.setPositions(arr);
      const ls = new LineSegments2(g, this.mats.get(k)!);
      ls.renderOrder = k.startsWith("rail") ? 2 : 1;
      ls.frustumCulled = false;
      group.add(ls);
    });

    // water areas
    const wl = layer(LAYERS.water);
    if (wl) {
      const pos: number[] = [];
      for (let i = 0; i < wl.length; i++) {
        const f = wl.feature(i);
        if (f.type !== 3) continue;
        for (const poly of classifyRings(f.loadGeometry())) {
          const toV = (ring: { x: number; y: number }[]) =>
            ring.map((pt) => {
              const ll = lngLat(tx, ty, pt.x, pt.y, f.extent);
              const p = toLocal(ll.lat, ll.lng);
              return new THREE.Vector2(p.x, p.z);
            });
          const outer = toV(poly[0]);
          const holes = poly.slice(1).map(toV);
          const all = outer.concat(...holes);
          for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
            for (const v of [all[a], all[b], all[c]]) pos.push(v.x, 0.12, v.y);
          }
        }
      }
      if (pos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        const m = new THREE.Mesh(g, this.waterMat);
        m.renderOrder = 0;
        group.add(m);
      }
    }
    return group;
  }

  private disposeTile(t: TileEntry) {
    if (!t.group) return;
    this.object.remove(t.group);
    t.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    t.group = null;
  }
}
