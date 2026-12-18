import * as THREE from "three";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { TilesRenderer } from "3d-tiles-renderer";
import { LRUCache } from "3d-tiles-renderer/core";
import {
  CesiumIonAuthPlugin,
  GLTFExtensionsPlugin,
  ImplicitTilingPlugin,
  ReorientationPlugin,
  UnloadTilesPlugin,
} from "3d-tiles-renderer/plugins";
import {
  CESIUM_ASSET_JAPAN,
  CESIUM_ASSET_WORLD,
  CESIUM_ION_TOKEN,
  CITY_SOURCE,
  GROUND_ELLIPSOID_HEIGHT,
  PLATEAU_TILESET_URL,
  inJapan,
} from "@/lib/config";
import { GLSL_FOG, U } from "./theme";

/**
 * Buildings = solid, softly lit volumes (no wireframe).
 *  VOICE: white plaster volumes with soft shade and a light ground occlusion
 *  NOISE: near-black volumes with a cool height gradient and a faint rim
 * Normals come from screen-space derivatives (3D Tiles often ship without normals).
 * Colours are linear (the output pass converts to sRGB).
 */
/** where the PLATEAU buildings are, seen from above (rendered by CityScene every few frames) */
export const FILL_MASK = {
  uMask: { value: null as THREE.Texture | null },
  uMaskCenter: { value: new THREE.Vector2() },
  uMaskSize: { value: 3000 },
  uMaskOn: { value: 0 },
};

/**
 * fill = true: the variant for Cesium OSM Buildings that fills areas without PLATEAU data.
 * Each OSM building carries its own centre (aCenter, see computeCenters); if a PLATEAU building
 * stands within a few metres of it, the whole OSM building is dropped in the vertex shader.
 */
export function createBuildingMaterial(opts: { fill?: boolean } = {}) {
  const fill = !!opts.fill;
  return new THREE.ShaderMaterial({
    uniforms: fill ? { ...U, ...FILL_MASK, uMaskPass: { value: 0 } } : { ...U, uMaskPass: { value: 0 } },
    defines: fill ? { FILL: 1 } : {},
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      #ifdef FILL
        attribute vec4 aCenter;
        uniform sampler2D uMask; uniform vec2 uMaskCenter; uniform float uMaskSize; uniform float uMaskOn;
        float plateauAt(vec2 xz){
          vec2 uv = vec2((xz.x - uMaskCenter.x) / uMaskSize + 0.5, 0.5 - (xz.y - uMaskCenter.y) / uMaskSize);
          if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
          return texture2D(uMask, uv).r;
        }
      #endif
      void main(){
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        vec4 w = modelMatrix * p;
        vWorld = w.xyz;
        #ifdef FILL
          // OSM buildings sit on Cesium's world terrain, which differs from Japan's by metres to tens of
          // metres → stand every building on the street level (y = 0), like the PLATEAU buildings
          if (aCenter.w > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // implausible OSM building
          vec3 base = (modelMatrix * vec4(aCenter.xyz, 1.0)).xyz;
          w.y -= base.y;
          vWorld = w.xyz;
          if (uMaskOn > 0.5) {
            vec2 c = base.xz;
            float d = 7.0;
            float hit = max(max(plateauAt(c), plateauAt(c + vec2(d, 0.0))), max(plateauAt(c - vec2(d, 0.0)),
                        max(plateauAt(c + vec2(0.0, d)), plateauAt(c - vec2(0.0, d)))));
            if (hit > 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // PLATEAU has it: drop the whole building
          }
        #endif
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uMode; uniform float uMaskPass;
      varying vec3 vWorld;
      ${GLSL_FOG}
      void main(){
        if (uMaskPass > 0.5) { gl_FragColor = vec4(1.0); return; }
        vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        if (dot(n, cameraPosition - vWorld) < 0.0) n = -n;
        float roof = smoothstep(0.7, 0.9, abs(n.y));
        vec3 L = normalize(vec3(-0.45, 0.8, -0.35));
        float diff = clamp(dot(n, L) * 0.5 + 0.5, 0.0, 1.0);       // wrapped diffuse
        float h = max(vWorld.y, 0.0);
        float ground = 1.0 - exp(-h / 9.0);                          // contact shadow near street
        float rim = pow(1.0 - abs(dot(n, normalize(cameraPosition - vWorld))), 3.0);

        // VOICE — plaster
        vec3 vCol = mix(vec3(0.2), vec3(0.86), diff * diff);
        vCol = mix(vCol, vec3(0.98), roof);
        vCol *= mix(0.55, 1.0, ground);

        // NOISE — obsidian
        vec3 nSide = mix(vec3(0.0025, 0.0026, 0.0034), vec3(0.016, 0.018, 0.026), diff);
        nSide += vec3(0.006, 0.009, 0.016) * smoothstep(0.0, 180.0, h);       // cooler towards the top
        vec3 nCol = mix(nSide, vec3(0.022, 0.024, 0.03), roof);
        nCol += vec3(0.02, 0.03, 0.05) * rim;

        vec3 col = mix(vCol, nCol, uMode);

        // slow rising scan band
        float scanY = mod(uTime * 22.0, 260.0) - 10.0;
        float band = exp(-pow((h - scanY) / 1.8, 2.0)) * (1.0 - roof);
        col = mix(col * (1.0 - band * 0.08), col + band * vec3(0.12, 0.14, 0.18), uMode);

        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

/** OSM buildings larger than this are data errors (wrong levels/height tags, a merged block): never shown */
const FILL_MAX_HEIGHT = 250; // m
const FILL_MAX_SPAN = 350; // m, footprint side

/**
 * Gives every vertex the foot of the building it belongs to (attribute aCenter.xyz: centre of the
 * footprint at its lowest point, in the mesh's own coordinates) and a flag (aCenter.w = 1: drop it).
 * All measuring is done in METRES (lin = the mesh's linear part to the world): tiles often store
 * positions compressed, and grouping in raw units merged whole blocks into one "building".
 * Buildings are connected pieces: vertices at the same spot (within 5 cm), or in one triangle.
 */
function computeCenters(g: THREE.BufferGeometry, lin: THREE.Matrix3) {
  const pos = g.getAttribute("position");
  if (!pos || g.getAttribute("aCenter")) return;
  const n = pos.count;
  const e = lin.elements; // column-major
  const W = new Float32Array(n * 3); // world-oriented metres (no translation)
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    W[i * 3] = e[0] * x + e[3] * y + e[6] * z;
    W[i * 3 + 1] = e[1] * x + e[4] * y + e[7] * z;
    W[i * 3 + 2] = e[2] * x + e[5] * y + e[8] * z;
  }
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const join = (a: number, b: number) => {
    a = find(a);
    b = find(b);
    if (a !== b) parent[a] = b;
  };
  const seen = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const k = Math.round(W[i * 3] * 20) + "," + Math.round(W[i * 3 + 1] * 20) + "," + Math.round(W[i * 3 + 2] * 20);
    const j = seen.get(k);
    if (j === undefined) seen.set(k, i);
    else join(i, j);
  }
  const idx = g.getIndex();
  const tri = idx ? idx.count : n;
  for (let t = 0; t + 2 < tri; t += 3) {
    const a = idx ? idx.getX(t) : t, b = idx ? idx.getX(t + 1) : t + 1, c = idx ? idx.getX(t + 2) : t + 2;
    join(a, b);
    join(b, c);
  }
  const box = new Map<number, number[]>(); // root → [minX, minY, minZ, maxX, maxY, maxZ] in world metres
  for (let i = 0; i < n; i++) {
    const r = find(i), x = W[i * 3], y = W[i * 3 + 1], z = W[i * 3 + 2];
    const bb = box.get(r);
    if (!bb) box.set(r, [x, y, z, x, y, z]);
    else {
      if (x < bb[0]) bb[0] = x;
      if (y < bb[1]) bb[1] = y;
      if (z < bb[2]) bb[2] = z;
      if (x > bb[3]) bb[3] = x;
      if (y > bb[4]) bb[4] = y;
      if (z > bb[5]) bb[5] = z;
    }
  }
  const inv = lin.clone().invert();
  const v = new THREE.Vector3();
  const foot = new Map<number, number[]>();
  for (const [r, bb] of box) {
    const bad = bb[4] - bb[1] > FILL_MAX_HEIGHT || Math.max(bb[3] - bb[0], bb[5] - bb[2]) > FILL_MAX_SPAN;
    v.set((bb[0] + bb[3]) / 2, bb[1], (bb[2] + bb[5]) / 2).applyMatrix3(inv); // back to the mesh's own units
    foot.set(r, [v.x, v.y, v.z, bad ? 1 : 0]);
  }
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const f = foot.get(find(i))!;
    out.set(f, i * 4);
  }
  g.setAttribute("aCenter", new THREE.BufferAttribute(out, 4));
}

/** PLATEAU (Japan 3D Buildings) with Cesium OSM Buildings filling the places PLATEAU doesn't cover */
export function combineWithFill(main: CityHandle, first: CityHandle | null): CityHandle {
  if (!first) return main;
  let fill: CityHandle = first;
  const group = new THREE.Group();
  group.add(main.object, fill.object);
  fill.object.visible = false; // until the first PLATEAU tiles are in, so nothing doubles up
  let fillOk = true;
  let shown = false;
  return {
    object: group,
    maskSource: main.object,
    kind: "tiles",
    label: main.label + " + OSM FILL",
    attribution: main.attribution + " · © OpenStreetMap contributors",
    progress: () => main.progress(),
    idle: () => main.idle(),
    update(cam, focus) {
      main.update(cam, focus);
      if (!fillOk) return;
      if (!shown && main.idle()) fill.object.visible = shown = true;
      fill.update(cam, focus);
    },
    recenter(lat, lng, alt) {
      main.recenter?.(lat, lng, alt);
      fill.recenter?.(lat, lng, alt);
    },
    settle() {
      main.settle?.();
      fill.settle?.();
    },
    visibleCount: () => (main.visibleCount?.() ?? 0) + (fillOk ? fill.visibleCount?.() ?? 0 : 0),
    setDetail(k) {
      main.setDetail?.(k);
      fill.setDetail?.(k);
    },
    freeUnused() {
      main.freeUnused?.();
      fill.freeUnused?.();
    },
    failFill() {
      fillOk = false;
      fill.object.visible = false;
    },
    swapFill(next) {
      group.remove(fill.object);
      fill.dispose();
      fill = next;
      group.add(fill.object);
      fill.object.visible = shown;
      fillOk = true;
    },
    dispose() {
      main.dispose();
      fill.dispose();
    },
  };
}

/* ---------------------------------------------------------------- */

export interface CityHandle {
  /** (PLATEAU + fill) the buildings that hide the OSM fill under them */
  maskSource?: THREE.Object3D;
  /** (PLATEAU + fill) the OSM layer failed: keep PLATEAU alone */
  failFill?(): void;
  /** (PLATEAU + fill) put a freshly loaded OSM layer in place of a failed one */
  swapFill?(next: CityHandle): void;
  /** tiles on screen right now (3D Tiles only) */
  visibleCount?(): number;
  /** 1 = normal; higher = coarser buildings, fewer downloads (moving fast) */
  setDetail?(k: number): void;
  /** free cached tiles that are no longer needed and retry failed ones (after a long move) */
  freeUnused?(): void;
  object: THREE.Object3D;
  kind: "tiles" | "procedural";
  label: string;
  attribution: string;
  /** 0..1 loading progress of what the camera currently needs */
  progress(): number;
  /** true when nothing is queued / downloading / parsing */
  idle(): boolean;
  /** focus = point on the ground the user is looking at (local x/z); the ground is levelled there */
  update(camera: THREE.Camera, focus?: { x: number; z: number }): void;
  /**
   * Move the local origin without reloading (3D Tiles only): the already-loaded buildings are
   * re-anchored, so moving across the city never empties the view.
   */
  recenter?(lat: number, lng: number, alt?: number | null): void;
  /** the view just moved somewhere (fly, GPS, a recording): re-level the ground there now */
  settle?(): void;
  dispose(): void;
}

/**
 * Streams 3D Tiles buildings (Cesium ion or a direct tileset URL) centred on `origin`.
 * The ground height is auto-calibrated: the lowest building bases loaded near the
 * origin are moved to y = 0 so the ground grid / routes sit on the street.
 */
export function createTilesCity(
  origin: { lat: number; lng: number; alt?: number | null },
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  material: THREE.Material,
  onFail: (err: unknown) => void,
  opts: { worldAsset?: boolean; fill?: boolean; url?: string } = {},
): CityHandle | null {
  if (CITY_SOURCE === "procedural") return null;
  const useIon = !opts.url && CITY_SOURCE === "cesium" && !!CESIUM_ION_TOKEN;
  const url = opts.url || PLATEAU_TILESET_URL;
  if (!useIon && !url) return null;

  const japan = inJapan(origin.lat, origin.lng) && !opts.worldAsset;
  const assetId = japan ? CESIUM_ASSET_JAPAN : CESIUM_ASSET_WORLD;
  const tiles = useIon ? new TilesRenderer() : new TilesRenderer(url);
  if (useIon) tiles.registerPlugin(new CesiumIonAuthPlugin({ apiToken: CESIUM_ION_TOKEN, assetId, autoRefreshToken: true }));

  const draco = new DRACOLoader().setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
  const ktx2 = new KTX2Loader()
    .setTranscoderPath(`https://cdn.jsdelivr.net/npm/three@0.${THREE.REVISION}.0/examples/jsm/libs/basis/`)
    .detectSupport(renderer);
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, ktxLoader: ktx2, meshoptDecoder: MeshoptDecoder }));
  // Japan 3D Buildings is a 3D Tiles 1.1 set with implicit tiling (subtrees) — required to load it
  tiles.registerPlugin(new ImplicitTilingPlugin());
  // free GPU memory of tiles that left the view (after 2 s, so quick pans don't thrash)
  tiles.registerPlugin(new UnloadTilesPlugin({ delay: 2000 }));

  let lat = THREE.MathUtils.degToRad(origin.lat);
  let lon = THREE.MathUtils.degToRad(origin.lng);
  let height = origin.alt != null && Number.isFinite(origin.alt) ? origin.alt - 1.5 : GROUND_ELLIPSOID_HEIGHT;
  const reorient = new ReorientationPlugin({ lat, lon, height, recenter: true });
  tiles.registerPlugin(reorient);

  const phone = window.innerWidth < 760 || window.devicePixelRatio > 2;
  const baseError = opts.fill ? (phone ? 28 : 18) : phone ? 20 : 12;
  tiles.errorTarget = baseError;
  // The tile cache stops requesting new tiles when it is full (default 0.4 GB, shared by every
  // renderer). Textured PLATEAU buildings fill that quickly → raise it (lower on phones).
  // Only what is inside the camera's far plane (= fog distance, see CityScene) is requested, so a
  // moderate budget is enough; tiles left behind are evicted oldest-first.
  // the OSM fill is plain geometry and only matters where PLATEAU has nothing → a smaller budget
  const k = opts.fill ? 0.35 : 1;
  // every TilesRenderer shares ONE cache by default: the OSM fill's small budget then shrank PLATEAU's
  // too, and after a long move the cache stayed full of the old place → no new buildings. Own cache each.
  {
    const own = new LRUCache();
    own.unloadPriorityCallback = tiles.lruCache.unloadPriorityCallback; // keep the shared cache's eviction order
    tiles.lruCache = own;
  }
  tiles.lruCache.minBytesSize = (phone ? 0.22 : 0.45) * k * 1024 ** 3;
  tiles.lruCache.maxBytesSize = (phone ? 0.32 : 0.65) * k * 1024 ** 3;
  tiles.lruCache.unloadPercent = 0.25;
  tiles.setCamera(camera);
  // detail is chosen for a FIXED resolution: the scene lowers its pixel ratio when the frame rate drops,
  // and following that made tiles switch between coarse and fine over and over (flicker)
  const setRes = (cam: THREE.Camera) => {
    const pr = Math.min(window.devicePixelRatio || 1, 1.5);
    tiles.setResolution(cam as THREE.PerspectiveCamera, Math.round(window.innerWidth * pr), Math.round(window.innerHeight * pr));
  };
  setRes(camera);

  let models = 0;
  let tileErrors = 0;
  let rootLoaded = false;
  let failed = false;
  tiles.addEventListener("load-root-tileset", () => {
    rootLoaded = true;
    console.info("[city] root tileset loaded");
  });
  const upM = new THREE.Matrix4();
  const upN = new THREE.Matrix3();
  tiles.addEventListener("load-model", ({ scene }) => {
    if (++models === 1) console.info("[city] first building tile loaded");
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (opts.fill && mesh.geometry) {
        // mesh → world, linear part (rotation and any scale of compressed positions; heights don't matter)
        upM.identity();
        let n: THREE.Object3D | null = mesh;
        while (n && n !== scene) {
          if (n.matrixAutoUpdate) n.updateMatrix();
          upM.premultiply(n.matrix);
          n = n.parent;
        }
        if (scene.matrixAutoUpdate) scene.updateMatrix();
        upM.premultiply(scene.matrix);
        tiles.group.updateMatrixWorld();
        upM.premultiply(tiles.group.matrixWorld);
        computeCenters(mesh.geometry, upN.setFromMatrix4(upM));
      }
      const old = mesh.material;
      (Array.isArray(old) ? old : [old]).forEach((m) => {
        if (m !== material) {
          Object.values(m).forEach((v) => (v instanceof THREE.Texture ? v.dispose() : undefined));
          m.dispose();
        }
      });
      mesh.material = material;
    });
  });
  tiles.addEventListener("load-error", ({ tile, error, url }) => {
    if (!tile) {
      failed = true;
      onFail(error); // root tileset failed
    }
    else if (++tileErrors <= 3) console.warn("[city] tile failed", String(url), error);
  });
  window.setTimeout(() => {
    if (models === 0) console.warn("[city] no building tiles after 15s — check the network tab for 401/403 on assets.ion.cesium.com");
  }, 15000);

  // --- ground calibration ---------------------------------------------------------------
  // Puts the street level of the buildings at y = 0. Runs ~1 Hz for up to 40 s after start-up or
  // after the frame moves (a far recording, travel), because terrain height differs per place.
  //
  // Measured in ABSOLUTE terms so it can never run away: every building base is converted to its
  // height in the tileset frame (independent of the current offset), using matrices computed here
  // instead of the renderer's matrixWorld (which can lag a frame or be frozen for tiles that are not
  // drawn). A level far from the last one (>150 m) is applied only when two samples agree.
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const toWorld = new THREE.Matrix4();
  let baseHeight = height; // estimate at this frame origin (GPS altitude or last level) — anchor for sanity limits
  const MAX_DEV = 4000; // m: hard limit (Japan's highest ground is under 3,800 m)
  const SURE_DEV = 150; // m: a level further than this from the last one must be confirmed by a second sample
  let lastCal = 0;
  let calibrated = false; // GPS altitude (≈ sea level, not ellipsoid) is only used before the first fix
  let pending = 0; // a correction is applied only when two consecutive samples agree
  const fx = { x: 0, z: 0 };

  /** world matrix of `o` (a node under tiles.group) computed from local matrices only */
  const worldOf = (o: THREE.Object3D, out: THREE.Matrix4) => {
    out.identity();
    let n: THREE.Object3D | null = o;
    while (n && n !== tiles.group) {
      if (n.matrixAutoUpdate) n.updateMatrix();
      out.premultiply(n.matrix);
      n = n.parent;
    }
    if (n !== tiles.group) return false; // not attached (tile not shown)
    // group transform recomputed from the current reorientation, not from matrixWorld
    tiles.group.updateMatrix();
    out.premultiply(tiles.group.matrix);
    return true;
  };

  const isIdle = () => {
    const t = tiles as unknown as { isLoading: boolean; stats: { queued: number; downloading: number; parsing: number } };
    return rootLoaded && !t.isLoading && t.stats.queued + t.stats.downloading + t.stats.parsing === 0;
  };
  // the level shown (cur) glides to the measured one (height), so a correction never pops
  let cur = height;
  const setLevel = (h: number) => {
    cur = h;
    reorient.transformLatLonHeightToOrigin(lat, lon, cur);
    tiles.group.updateMatrixWorld(true);
  };
  let lastFrame = performance.now();
  let burstUntil = 0; // after a move: sample fast and apply at once
  const lastSettle = { x: 0, z: 0 };
  const settle = () => {
    burstUntil = performance.now() + 8000;
    pending = NaN;
    lastCal = 0;
    lastSettle.x = fx.x;
    lastSettle.z = fx.z;
  };

  const calibrate = () => {
    const samples: { min: number; d: number; size: number }[] = [];
    tiles.forEachLoadedModel((scene) => {
      let has = false;
      box.makeEmpty();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        if (!worldOf(mesh, toWorld)) return;
        const g = mesh.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        m.copy(toWorld);
        const bb = g.boundingBox!.clone().applyMatrix4(m);
        box.union(bb);
        has = true;
      });
      if (!has || box.isEmpty()) return;
      box.getSize(size);
      box.getCenter(center);
      if (Math.max(size.x, size.z) > 1500) return; // coarse overview tile
      const d = Math.hypot(center.x - fx.x, center.z - fx.z);
      if (d > 600) return; // only around what is on screen
      samples.push({ min: box.min.y, d, size: Math.max(size.x, size.z) });
    });
    // the street where the user is looking: the finest tiles nearest the view centre, their median base
    // only detailed tiles: the coarse overview tiles that arrive first after a move can be tens of
    // metres off, and levelling on them threw the city out of view
    let pool = samples.filter((a) => a.size <= 700);
    // where the dataset's finest tiles are larger, use what is there once loading has settled
    if (pool.length < 3 && isIdle()) pool = samples;
    pool = pool.sort((a, b) => a.d - b.d).slice(0, 5);
    if (pool.length < 3) return;
    const mins = pool.map((a) => a.min).sort((a, b) => a - b);
    const ground = mins[Math.floor(mins.length / 2)]; // relative to the CURRENT height
    const target = cur + ground; // absolute street level (ellipsoid height); ground is measured against what is shown
    if (!Number.isFinite(target) || Math.abs(target - baseHeight) > MAX_DEV) return; // implausible sample
    // big error (first fix, after a jump) → apply now; small drift (finer tiles arrived, sloped area)
    // → apply when it is confirmed by the next sample, so the city doesn't twitch while panning
    const far = Math.abs(target - baseHeight) > SURE_DEV; // e.g. city → mountains: plausible, but check twice
    const burst = performance.now() < burstUntil;
    const big = (Math.abs(ground) > 4 || !calibrated || burst) && !far;
    if (Math.abs(target - height) > (burst ? 0.6 : 1.0) && (big || Math.abs(pending - target) < 1.5)) {
      height = target; // update() glides the shown level there
      if (!calibrated) setLevel(height);
      if (!calibrated || Math.abs(ground) > 2) console.info(`[city] ground level ${height.toFixed(1)} m (ellipsoid), corrected ${ground.toFixed(1)} m`);
      calibrated = true;
      pending = NaN;
    } else {
      pending = Math.abs(ground) > 0.8 ? target : NaN;
      if (Math.abs(ground) <= 0.8) calibrated = true;
    }
  };

  return {
    object: tiles.group,
    kind: "tiles",
    label: useIon ? (japan ? "JAPAN 3D BUILDINGS · PLATEAU" : "OSM BUILDINGS") : "PLATEAU 3D TILES",
    attribution: useIon && !japan ? "© OpenStreetMap contributors · Cesium ion" : "3D都市モデル（国土交通省 PLATEAU）を加工して作成",
    progress() {
      if (failed) return 1;
      if (!rootLoaded) return 0.05;
      return Math.max(0.1, tiles.loadProgress);
    },
    idle() {
      // runtime fields of TilesRendererBase that are missing from its .d.ts
      const t = tiles as unknown as { isLoading: boolean; stats: { queued: number; downloading: number; parsing: number } };
      return failed || (rootLoaded && !t.isLoading && t.stats.queued + t.stats.downloading + t.stats.parsing === 0);
    },
    recenter(newLat, newLng, alt) {
      lat = THREE.MathUtils.degToRad(newLat);
      lon = THREE.MathUtils.degToRad(newLng);
      // GPS altitude is above sea level and noisy (Japan: ~30-40 m below the ellipsoid used by the
      // tiles) → once the ground has been measured, keep the measured level as the starting guess
      if (!calibrated && alt != null && Number.isFinite(alt)) height = alt - 1.5;
      baseHeight = height;
      fx.x = 0;
      fx.z = 0;
      settle();
      setLevel(height);
    },
    update(cam, focus) {
      cam.updateMatrixWorld();
      setRes(cam);
      tiles.update();
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastFrame) / 1000);
      lastFrame = now;
      // glide the shown level to the measured one
      if (Math.abs(height - cur) > 0.01) setLevel(Math.abs(height - cur) < 0.05 ? height : cur + (height - cur) * (1 - Math.exp(-dt * 5)));
      // keep levelling the ground where the user looks: fast at first, then every 2 s
      if (focus) {
        fx.x = focus.x;
        fx.z = focus.z;
        // the view travelled (pan, fly, follow-me): treat it as a move
        if (Math.hypot(fx.x - lastSettle.x, fx.z - lastSettle.z) > 600) settle();
      }
      const burst = now < burstUntil;
      if (now - lastCal > (burst ? 500 : calibrated ? 2000 : 700)) {
        lastCal = now;
        calibrate();
      }
    },
    settle,
    visibleCount: () => tiles.visibleTiles.size,
    setDetail(k) {
      tiles.errorTarget = baseError * k;
    },
    freeUnused() {
      // after a long move: drop the old place's tiles now, so the new place has the whole budget
      tiles.lruCache.unloadUnusedContent();
      tiles.resetFailedTiles();
    },
    dispose() {
      tiles.dispose();
      draco.dispose();
      ktx2.dispose();
    },
  };
}

/** Fallback / offline city: instanced blocks on a jittered street grid. */
export function createProceduralCity(material: THREE.Material, reason = ""): CityHandle {
  const rand = mulberry32(20261216);
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const R = 1600;
  const BLOCK = 72;
  const STREET = 18;
  const matrices: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.18);

  for (let bx = -R; bx < R; bx += BLOCK + STREET) {
    for (let bz = -R; bz < R; bz += BLOCK + STREET) {
      const cx = bx + BLOCK / 2;
      const cz = bz + BLOCK / 2;
      const dist = Math.hypot(cx, cz);
      if (dist > R || dist < 60) continue;
      const centrality = Math.exp(-dist / 650);
      const n = 2 + Math.floor(rand() * 4);
      const cells = n <= 2 ? 1 : 2;
      for (let i = 0; i < n; i++) {
        const sx = BLOCK / cells - 4 - rand() * 10;
        const sz = BLOCK / cells - 4 - rand() * 10;
        const ox = ((i % cells) + 0.5) * (BLOCK / cells) - BLOCK / 2;
        const oz = (Math.floor(i / cells) % cells + 0.5) * (BLOCK / cells) - BLOCK / 2;
        let h = 6 + rand() * 24 + centrality * rand() * 140;
        if (rand() < 0.03 + centrality * 0.08) h += 80 + rand() * 120;
        const p = new THREE.Vector3(cx + ox, 0, cz + oz).applyQuaternion(q);
        m.compose(p, q, new THREE.Vector3(Math.max(6, sx), h, Math.max(6, sz)));
        matrices.push(m.clone());
      }
    }
  }
  const mesh = new THREE.InstancedMesh(box, material, matrices.length);
  matrices.forEach((mm, i) => mesh.setMatrixAt(i, mm));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;

  return {
    object: mesh,
    kind: "procedural",
    label: reason ? `SYNTH GRID · ${reason}` : "SYNTH GRID",
    attribution: "",
    progress: () => 1,
    idle: () => true,
    update() {},
    dispose() {
      box.dispose();
      mesh.dispose();
    },
  };
}

export function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------- */

/** Ground plane: a faint survey grid (real roads / rails / water come from GroundMap). */
export function createGround() {
  const geo = new THREE.PlaneGeometry(14000, 14000).rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: U,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uMode;
      varying vec3 vWorld;
      ${GLSL_FOG}
      float grid(vec2 p, float s, float w){ vec2 g = abs(fract(p / s - 0.5) - 0.5) * s; vec2 f = fwidth(p) * w; vec2 l = 1.0 - smoothstep(vec2(0.0), f, g); return max(l.x, l.y); }
      void main(){
        vec2 p = vWorld.xz;
        vec3 ink = mix(vec3(0.0), vec3(0.55, 0.62, 0.75), uMode);
        float a = (grid(p, 50.0, 1.0) * 0.05 + grid(p, 500.0, 1.4) * 0.12) * fogAlpha(vWorld);
        gl_FragColor = vec4(ink, a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.05;
  mesh.renderOrder = -1;
  return mesh;
}
