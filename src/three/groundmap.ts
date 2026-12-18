import * as THREE from "three";
import { VectorTile, classifyRings } from "@mapbox/vector-tile";
import * as pbfModule from "pbf";
import type { Mode } from "@/lib/config";
import { toLatLng, toLocal } from "@/lib/geo";
import { inJapan } from "@/lib/config";
import { GLSL_FOG, U } from "./theme";

/**
 * Real ground information from GSI (国土地理院) vector tiles, built as 3D surfaces:
 *   - roads (RdCL): ribbons with their real width class, edge lines + dashed centre line
 *   - railways (RailCL): track beds with two rails and sleepers
 *   - bridges / viaducts: solid decks on piers, using the same material as the buildings
 *   - tunnels / subways: faint dashed ribbons on the ground
 *   - water areas (WA): flat surfaces with a slow shimmer
 * Tiles are streamed around the camera target (zoom 16 ≈ 500 m per tile).
 *
 * Source: 国土地理院ベクトルタイル (Geospatial Information Authority of Japan). Attribution required.
 * Japan only — outside Japan simply nothing is drawn.
 */

// pbf v5 exports { PbfReader }, v3/v4 export a default class — support both
type PbfCtor = new (buf: Uint8Array) => unknown;
const pbfAny = pbfModule as unknown as { PbfReader?: PbfCtor; default?: PbfCtor | { PbfReader?: PbfCtor } };
const PbfReaderCtor: PbfCtor =
  pbfAny.PbfReader ??
  ((pbfAny.default as { PbfReader?: PbfCtor })?.PbfReader as PbfCtor) ??
  (pbfAny.default as PbfCtor);

const Z = 16; // GSI (Japan)
const WORLD_Z = 14; // OpenFreeMap / OpenMapTiles (everywhere else) — z14 holds every street
/** TileJSON of the worldwide street tiles (OpenFreeMap, built from OpenStreetMap) */
const WORLD_TILEJSON = process.env.NEXT_PUBLIC_WORLD_VT_TILEJSON || "https://tiles.openfreemap.org/planet";
let worldTemplate: Promise<string | null> | null = null;
function worldTiles(): Promise<string | null> {
  worldTemplate ??= fetch(WORLD_TILEJSON)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { tiles?: string[] } | null) => j?.tiles?.[0] ?? null)
    .catch((e) => {
      console.warn("[ground] world street tiles unavailable", e);
      worldTemplate = null; // try again later
      return null;
    });
  return worldTemplate;
}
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
const KIND_ID: Record<Kind, number> = { roadMajor: 0, roadMid: 1, roadMinor: 2, roadUnder: 3, rail: 4, railUnder: 5 };
const DEFAULT_WIDTH: Record<Kind, number> = { roadMajor: 16, roadMid: 10, roadMinor: 5, roadUnder: 6, rail: 7, railUnder: 6 };

const ELEVATED_Y = 9; // deck height for bridges / viaducts
const DECK_T = 1.4; // deck thickness
const PIER_EVERY = 32; // m

/** width class text → metres */
function widthFrom(p: Record<string, unknown>, kind: Kind): number {
  const w = String(p.vt_rnkwidth ?? p.rnkWidth ?? "");
  if (/19\.5m以上/.test(w)) return 24;
  if (/13m/.test(w)) return 16;
  if (/5\.5m/.test(w)) return 9;
  if (/3m-|3m以上/.test(w)) return 4.5;
  if (/3m未満/.test(w)) return 2.6;
  if (kind === "rail" || kind === "railUnder") {
    const sd = String(p.vt_sngldbl ?? p.snglDbl ?? "");
    return /単線/.test(sd) ? 4 : 7.5;
  }
  return DEFAULT_WIDTH[kind];
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? NaN));

function lngLat(tx: number, ty: number, px: number, py: number, extent: number, z = Z) {
  const n = 2 ** z;
  const lng = ((tx + px / extent) / n) * 360 - 180;
  const k = Math.PI - (2 * Math.PI * (ty + py / extent)) / n;
  const lat = (Math.atan(Math.sinh(k)) * 180) / Math.PI;
  return { lat, lng };
}

function tileOf(lat: number, lng: number, z = Z) {
  const n = 2 ** z;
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


/* ---- OpenMapTiles schema (OpenFreeMap): transportation / water / waterway ---- */

const OMT_ROAD: Record<string, [Kind, number]> = {
  motorway: ["roadMajor", 20], trunk: ["roadMajor", 16], primary: ["roadMid", 13], secondary: ["roadMid", 11],
  tertiary: ["roadMinor", 9], minor: ["roadMinor", 6], service: ["roadMinor", 4], busway: ["roadMinor", 6],
  raceway: ["roadMinor", 8], track: ["roadMinor", 3],
};
function classifyOmt(p: Record<string, unknown>): { kind: Kind; elevated: boolean; width: number } | null {
  const cls = str(p.class).replace(/_construction$/, "");
  const brunnel = str(p.brunnel);
  if (cls === "rail" || cls === "transit") {
    const sub = str(p.subclass);
    if (sub === "subway" || brunnel === "tunnel") return { kind: "railUnder", elevated: false, width: 6 };
    return { kind: "rail", elevated: brunnel === "bridge", width: sub === "tram" ? 4 : 7.5 };
  }
  const r = OMT_ROAD[cls];
  if (!r) return null; // paths, ferries, piers …
  if (brunnel === "tunnel") return { kind: "roadUnder", elevated: false, width: r[1] };
  return { kind: r[0], elevated: brunnel === "bridge", width: r[1] };
}
const WATERWAY_W: Record<string, number> = { river: 14, canal: 10, stream: 3, ditch: 2, drain: 2 };

/* --------------------------------------------------------------- materials */

/** road / rail / tunnel surfaces — one shader, kind chosen per vertex */
function createSurfaceMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 aUV; attribute float aKind; attribute float aWidth;
      varying vec2 vUV; varying float vKind; varying float vWidth; varying vec3 vWorld;
      void main(){
        vUV = aUV; vKind = aKind; vWidth = aWidth;
        vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uMode; uniform float uTime;
      varying vec2 vUV; varying float vKind; varying float vWidth; varying vec3 vWorld;
      ${GLSL_FOG}
      // anti-aliased line at distance d (metres) with half-width hw (metres)
      float aline(float d, float hw){ float px = max(fwidth(d), 1e-4); return 1.0 - smoothstep(hw, hw + px * 1.2, abs(d)); }
      void main(){
        float k = vKind + 0.5;
        float u = vUV.x;                 // metres along
        float acrossM = vUV.y * vWidth * 0.5; // metres from centre line
        float edgeM = vWidth * 0.5 - abs(acrossM);
        float far = smoothstep(0.25, 1.2, fwidth(u)); // detail fade with distance

        vec3 asphalt = mix(vec3(0.74, 0.74, 0.73), vec3(0.016, 0.017, 0.021), uMode);
        vec3 paint = mix(vec3(0.97), vec3(0.6, 0.63, 0.7), uMode);
        vec3 col = asphalt;
        float alpha = 1.0;

        if (k < 3.0) {
          // roads: hierarchy by tone, edge lines, dashed centre on major / mid roads
          col *= k < 1.0 ? mix(0.86, 1.6, uMode) : k < 2.0 ? mix(0.92, 1.3, uMode) : 1.0;
          float edge = aline(edgeM - 0.4, 0.12) * (1.0 - far);
          float dash = step(0.5, fract(u / 9.0));
          float centre = (k < 2.0) ? aline(acrossM, 0.12) * dash * (1.0 - far) : 0.0;
          col = mix(col, paint, max(edge, centre) * 0.85);
        } else if (k < 4.0) {
          // road tunnel: faint dashed band
          alpha = 0.28 * step(0.45, fract(u / 7.0));
        } else if (k < 5.0) {
          // railway: ballast bed, two rails per track, sleepers
          vec3 ballast = mix(vec3(0.55, 0.55, 0.56), vec3(0.03, 0.025, 0.025), uMode);
          vec3 rail = mix(vec3(0.05), vec3(1.0, 0.48, 0.2), uMode);
          col = ballast;
          float tracks = vWidth > 6.0 ? 2.0 : 1.0;
          float trackX = tracks > 1.5 ? (abs(acrossM) - 1.9) : acrossM; // centre of each track
          float sleepers = step(fract(u / 0.62), 0.32) * (1.0 - smoothstep(0.85, 1.25, abs(trackX))) * (1.0 - far);
          col = mix(col, mix(vec3(0.38), vec3(0.09, 0.08, 0.08), uMode), sleepers);
          float rails = max(aline(trackX - 0.72, 0.05), aline(trackX + 0.72, 0.05));
          rails = max(rails, far * (1.0 - smoothstep(0.5, 1.4, abs(trackX))) * 0.6);
          col = mix(col, rail, rails);
        } else {
          // subway / rail tunnel: faint dashed band in rail colour
          col = mix(vec3(0.25), vec3(1.0, 0.48, 0.2), uMode);
          alpha = 0.3 * step(0.5, fract(u / 5.0));
        }
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(applyFog(col, vWorld), alpha * fogAlpha(vWorld));
      }`,
  });
}

function createWaterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    depthWrite: false,
    transparent: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -1,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uMode; uniform float uTime;
      varying vec3 vWorld;
      ${GLSL_FOG}
      void main(){
        vec2 p = vWorld.xz;
        float s = sin(p.x * 0.11 + uTime * 0.6) * sin(p.y * 0.07 - uTime * 0.4) + sin((p.x + p.y) * 0.05 + uTime * 0.3);
        float shimmer = smoothstep(1.2, 1.9, s);
        vec3 base = mix(vec3(0.68, 0.74, 0.79), vec3(0.006, 0.012, 0.024), uMode);
        vec3 glint = mix(vec3(0.9, 0.94, 0.98), vec3(0.12, 0.2, 0.32), uMode);
        gl_FragColor = vec4(applyFog(mix(base, glint, shimmer * 0.6), vWorld), fogAlpha(vWorld));
      }`,
  });
}

/* ------------------------------------------------------------- geometry */

interface Buf {
  pos: number[];
  uv: number[];
  kind: number[];
  width: number[];
  idx: number[];
}
const newBuf = (): Buf => ({ pos: [], uv: [], kind: [], width: [], idx: [] });

type P = { x: number; z: number };

/** flat ribbon along a polyline (uv.x = metres along, uv.y = -1..1 across) */
function ribbon(b: Buf, pts: P[], w: number, y: number, kind: number) {
  if (pts.length < 2) return;
  let u = 0;
  const base = b.pos.length / 3;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const c = pts[Math.min(pts.length - 1, i + 1)];
    let dx = c.x - a.x;
    let dz = c.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    if (i > 0) u += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    const nx = -dz * (w / 2);
    const nz = dx * (w / 2);
    b.pos.push(pts[i].x + nx, y, pts[i].z + nz, pts[i].x - nx, y, pts[i].z - nz);
    b.uv.push(u, -1, u, 1);
    b.kind.push(kind, kind);
    b.width.push(w, w);
    if (i > 0) {
      const v = base + (i - 1) * 2;
      b.idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
}

/** solid deck (box swept along the polyline) + piers, for bridges / viaducts */
function deck(solid: number[], pts: P[], w: number, top: number) {
  const bottom = top - DECK_T;
  const quad = (a: number[], b: number[], c: number[], d: number[]) => solid.push(...a, ...b, ...c, ...a, ...c, ...d);
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * (w / 2);
    const nz = (dx / len) * (w / 2);
    const L0 = [p0.x + nx, top, p0.z + nz], R0 = [p0.x - nx, top, p0.z - nz];
    const L1 = [p1.x + nx, top, p1.z + nz], R1 = [p1.x - nx, top, p1.z - nz];
    const L0b = [L0[0], bottom, L0[2]], R0b = [R0[0], bottom, R0[2]];
    const L1b = [L1[0], bottom, L1[2]], R1b = [R1[0], bottom, R1[2]];
    quad(L0, L1, R1, R0); // top (covered by the surface ribbon)
    quad(L0b, R0b, R1b, L1b); // bottom
    quad(L0, L0b, L1b, L1); // left side
    quad(R0, R1, R1b, R0b); // right side
    // piers
    let s = PIER_EVERY - (acc % PIER_EVERY);
    while (s < len) {
      const t = s / len;
      const cx = p0.x + dx * t;
      const cz = p0.z + dz * t;
      const r = Math.min(1.2, w * 0.12);
      const c = [
        [cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r],
      ];
      for (let k = 0; k < 4; k++) {
        const a = c[k], b2 = c[(k + 1) % 4];
        quad([a[0], 0, a[1]], [b2[0], 0, b2[1]], [b2[0], bottom, b2[1]], [a[0], bottom, a[1]]);
      }
      s += PIER_EVERY;
    }
    acc += len;
  }
}

/* -------------------------------------------------------------- the layer */

interface TileEntry {
  key: string;
  /** gsi = Japan (国土地理院), world = OpenFreeMap everywhere else */
  src: "gsi" | "world";
  tx: number;
  ty: number;
  /** queued → loading → done | empty (no data) | failed (retried later with back-off) */
  state: "queued" | "loading" | "done" | "empty" | "failed";
  attempts?: number;
  retryAt?: number;
  group: THREE.Group | null;
  center: { x: number; z: number };
  d: number;
}

export class GroundMap {
  readonly object = new THREE.Group();
  private surfaceMat = createSurfaceMaterial();
  private waterMat = createWaterMaterial();
  private tiles = new Map<string, TileEntry>();
  private active = 0;
  private template = 0;
  private failures = 0;
  private lastCenter = { x: Infinity, z: Infinity };
  private lastRadius = 0;
  private lastCheck = 0;
  private generation = 0;
  private requested = 0;
  private finished = 0;

  /** @param solidMaterial material for bridge decks / piers (the building material) */
  constructor(private solidMaterial: THREE.Material) {}

  /** 0..1 share of requested street tiles that have arrived */
  progress() {
    return this.requested === 0 ? 1 : Math.min(1, this.finished / this.requested);
  }
  idle() {
    return this.active === 0 && ![...this.tiles.values()].some((t) => t.state === "queued");
  }

  /** kept for API compatibility — colours follow the shared uMode uniform */
  setMode(_mode: Mode) {
    void _mode;
  }

  /** drop everything (origin moved) */
  reset() {
    this.generation++;
    this.tiles.forEach((t) => this.disposeTile(t));
    this.tiles.clear();
    this.requested = 0;
    this.finished = 0;
    this.lastCenter = { x: Infinity, z: Infinity };
  }

  /**
   * Stream tiles around the camera target (local metres). `viewDist` = camera distance:
   * zoomed out → load a wider ring.
   */
  update(target: { x: number; z: number }, viewDist = 600, fogFar = 3000) {
    // no point loading streets that sit inside the fog
    const radius = Math.min(
      fogFar * 0.75,
      THREE.MathUtils.clamp(viewDist * 1.6, window.innerWidth < 760 ? 800 : 1100, window.innerWidth < 760 ? 1600 : 2400),
    );
    const moved = Math.hypot(target.x - this.lastCenter.x, target.z - this.lastCenter.z);
    const now = performance.now();
    if (moved < 120 && Math.abs(radius - this.lastRadius) < 200 && now - this.lastCheck < 5000) return;
    this.lastCheck = now;
    this.lastCenter = { x: target.x, z: target.z };
    this.lastRadius = radius;
    const ll = toLatLng(target.x, target.z);
    // Japan: the GSI street map; anywhere else: OpenFreeMap (OpenStreetMap)
    const src: TileEntry["src"] = inJapan(ll.lat, ll.lng) ? "gsi" : "world";
    const z = src === "gsi" ? Z : WORLD_Z;
    const c = tileOf(ll.lat, ll.lng, z);
    const tileM = 40075016 * Math.cos((ll.lat * Math.PI) / 180) / 2 ** z;
    const span = Math.ceil(radius / tileM) + 1;
    const centerOf = (tx: number, ty: number) => {
      const m = lngLat(tx, ty, 0.5, 0.5, 1, z);
      return toLocal(m.lat, m.lng);
    };
    const wanted = new Set<string>();
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const tx = c.x + dx;
        const ty = c.y + dy;
        const mid = centerOf(tx, ty);
        const d = Math.hypot(mid.x - target.x, mid.z - target.z);
        if (d > radius + tileM * 0.7) continue;
        const key = `${src}/${tx}/${ty}`;
        wanted.add(key);
        const t = this.tiles.get(key);
        if (t) {
          t.d = d; // re-prioritise
          if (t.state === "failed" && performance.now() > (t.retryAt ?? 0)) t.state = "queued";
        } else {
          this.tiles.set(key, { key, src, tx, ty, state: "queued", group: null, center: mid, d });
          this.requested++;
        }
      }
    }
    // forget queued tiles that are no longer wanted (they will be re-queued if we come back),
    // and free far loaded tiles
    this.tiles.forEach((t, key) => {
      if (wanted.has(key)) return;
      if (t.state === "queued") {
        this.tiles.delete(key);
        this.requested = Math.max(this.finished, this.requested - 1);
      } else if (t.state !== "loading" && Math.hypot(t.center.x - target.x, t.center.z - target.z) > radius * 1.5) {
        this.disposeTile(t); // left behind → free the GPU buffers
        this.tiles.delete(key);
      }
    });
    // hard cap: if still too many, drop the farthest finished tiles
    const MAX = window.innerWidth < 760 ? 60 : 110;
    if (this.tiles.size > MAX) {
      [...this.tiles.values()]
        .filter((t) => t.state === "done" || t.state === "empty" || t.state === "failed")
        .sort((a, b) => b.d - a.d)
        .slice(0, this.tiles.size - MAX)
        .forEach((t) => {
          this.disposeTile(t);
          this.tiles.delete(t.key);
        });
    }
    this.pump();
  }

  private pump() {
    while (this.active < 6) {
      let next: TileEntry | null = null;
      this.tiles.forEach((t) => {
        if (t.state === "queued" && (!next || t.d < next.d)) next = t;
      });
      if (!next) return;
      const entry = next as TileEntry;
      entry.state = "loading";
      this.active++;
      const gen = this.generation;
      this.load(entry)
        .then((res) => {
          if (gen !== this.generation || this.tiles.get(entry.key) !== entry) {
            if (res && res !== "empty" && res !== "failed") res.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
            return;
          }
          this.finished++;
          if (res === "failed") {
            entry.state = "failed";
            entry.attempts = (entry.attempts ?? 0) + 1;
            entry.retryAt = performance.now() + Math.min(60000, 4000 * 2 ** (entry.attempts - 1));
            return;
          }
          if (res === "empty") {
            entry.state = "empty";
            return;
          }
          entry.state = "done";
          entry.group = res;
          this.object.add(res);
        })
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async load(entry: TileEntry): Promise<THREE.Group | "empty" | "failed"> {
    const { tx, ty } = entry;
    if (entry.src === "world") return this.loadWorld(tx, ty);
    if (this.template >= TEMPLATES.length) return "empty";
    const url = TEMPLATES[this.template].replace("{z}", String(Z)).replace("{x}", String(tx)).replace("{y}", String(ty));
    let buf: ArrayBuffer;
    try {
      const res = await fetch(url);
      if (res.status === 404) return "empty"; // no data (sea etc.)
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = await res.arrayBuffer();
    } catch (e) {
      if (++this.failures >= 4 && this.template < TEMPLATES.length - 1) {
        console.warn("[ground] switching GSI tile set", e);
        this.template++;
        this.failures = 0;
      } else if (this.failures === 1) {
        console.warn("[ground] tile failed", url, e);
      }
      return "failed";
    }
    this.failures = 0;
    return this.build(tx, ty, new VectorTile(new PbfReaderCtor(new Uint8Array(buf)) as ConstructorParameters<typeof VectorTile>[0]));
  }

  private async loadWorld(tx: number, ty: number): Promise<THREE.Group | "empty" | "failed"> {
    const tpl = await worldTiles();
    if (!tpl) return "failed";
    const url = tpl.replace("{z}", String(WORLD_Z)).replace("{x}", String(tx)).replace("{y}", String(ty));
    try {
      const res = await fetch(url);
      if (res.status === 404 || res.status === 204) return "empty";
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (!buf.byteLength) return "empty";
      return this.build(tx, ty, new VectorTile(new PbfReaderCtor(new Uint8Array(buf)) as ConstructorParameters<typeof VectorTile>[0]), "world");
    } catch (e) {
      if (++this.failures === 1) console.warn("[ground] world tile failed", url, e);
      return "failed";
    }
  }

  private build(tx: number, ty: number, tile: VectorTile, src: TileEntry["src"] = "gsi"): THREE.Group {
    const z = src === "gsi" ? Z : WORLD_Z;
    const group = new THREE.Group();
    const surf = newBuf();
    const solid: number[] = [];
    const layer = (names: string[]) => names.map((n) => tile.layers[n]).find(Boolean);
    const toPts = (ring: { x: number; y: number }[], extent: number) =>
      ring.map((pt) => {
        const ll = lngLat(tx, ty, pt.x, pt.y, extent, z);
        return toLocal(ll.lat, ll.lng);
      });

    const lines = (names: string[], classify: (p: Record<string, unknown>) => { kind: Kind; elevated: boolean; width?: number } | null) => {
      const l = layer(names);
      if (!l) return;
      for (let i = 0; i < l.length; i++) {
        const f = l.feature(i);
        if (f.type !== 2) continue;
        const c = classify(f.properties);
        if (!c) continue;
        const w = c.width ?? widthFrom(f.properties, c.kind);
        const isRail = c.kind === "rail" || c.kind === "railUnder";
        for (const ring of f.loadGeometry()) {
          const pts = toPts(ring, f.extent);
          if (c.elevated) {
            deck(solid, pts, w + 1.5, ELEVATED_Y);
            ribbon(surf, pts, w, ELEVATED_Y + 0.05, KIND_ID[c.kind]);
          } else {
            ribbon(surf, pts, w, isRail ? 0.22 : 0.15, KIND_ID[c.kind]);
          }
        }
      }
    };
    if (src === "gsi") {
      lines(LAYERS.road, classifyRoad);
      lines(LAYERS.rail, classifyRail);
    } else {
      lines(["transportation"], classifyOmt);
    }

    if (surf.pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(surf.pos, 3));
      g.setAttribute("aUV", new THREE.Float32BufferAttribute(surf.uv, 2));
      g.setAttribute("aKind", new THREE.Float32BufferAttribute(surf.kind, 1));
      g.setAttribute("aWidth", new THREE.Float32BufferAttribute(surf.width, 1));
      g.setIndex(surf.idx);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, this.surfaceMat);
      m.renderOrder = 1; // drawn only when its tile is on screen (frustum culling)
      group.add(m);
    }
    if (solid.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(solid, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, this.solidMaterial);
      group.add(m);
    }

    // water areas (+ rivers drawn as lines in the world tiles)
    const wl = layer(src === "gsi" ? LAYERS.water : ["water"]);
    const pos: number[] = [];
    if (src === "world" && tile.layers.waterway) {
      const ww = tile.layers.waterway;
      for (let i = 0; i < ww.length; i++) {
        const f = ww.feature(i);
        if (f.type !== 2 || str(f.properties.brunnel) === "tunnel") continue;
        const w = WATERWAY_W[str(f.properties.class)] ?? 3;
        for (const ring of f.loadGeometry()) {
          const pts = toPts(ring, f.extent);
          for (let k = 0; k + 1 < pts.length; k++) {
            const a = pts[k], b = pts[k + 1];
            const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
            const nx = (-dz / L) * (w / 2), nz = (dx / L) * (w / 2);
            pos.push(a.x + nx, 0.08, a.z + nz, a.x - nx, 0.08, a.z - nz, b.x + nx, 0.08, b.z + nz);
            pos.push(b.x + nx, 0.08, b.z + nz, a.x - nx, 0.08, a.z - nz, b.x - nx, 0.08, b.z - nz);
          }
        }
      }
    }
    {
      for (let i = 0; wl && i < wl.length; i++) {
        const f = wl.feature(i);
        if (f.type !== 3) continue;
        for (const poly of classifyRings(f.loadGeometry())) {
          // MVT rings are closed (first point == last); drop the duplicate BEFORE triangulating,
          // otherwise the triangle indices no longer match our vertex list
          const toV = (ring: { x: number; y: number }[]) => {
            const v = toPts(ring, f.extent).map((p) => new THREE.Vector2(p.x, p.z));
            if (v.length > 1 && v[0].equals(v[v.length - 1])) v.pop();
            return v;
          };
          const outer = toV(poly[0]);
          if (outer.length < 3) continue;
          const holes = poly.slice(1).map(toV).filter((h) => h.length >= 3);
          const all = outer.concat(...holes);
          for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) {
            if (!all[a] || !all[b] || !all[c]) continue;
            for (const v of [all[a], all[b], all[c]]) pos.push(v.x, 0.08, v.y);
          }
        }
      }
      if (pos.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        g.computeBoundingSphere();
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
