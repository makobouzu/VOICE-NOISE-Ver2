import * as THREE from "three";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { TilesRenderer } from "3d-tiles-renderer";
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
export function createBuildingMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        vec4 w = modelMatrix * p;
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uMode;
      varying vec3 vWorld;
      ${GLSL_FOG}
      void main(){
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

/* ---------------------------------------------------------------- */

export interface CityHandle {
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
  opts: { worldAsset?: boolean } = {},
): CityHandle | null {
  if (CITY_SOURCE === "procedural") return null;
  const useIon = CITY_SOURCE === "cesium" && !!CESIUM_ION_TOKEN;
  if (!useIon && !PLATEAU_TILESET_URL) return null;

  const japan = inJapan(origin.lat, origin.lng) && !opts.worldAsset;
  const assetId = japan ? CESIUM_ASSET_JAPAN : CESIUM_ASSET_WORLD;
  const tiles = useIon ? new TilesRenderer() : new TilesRenderer(PLATEAU_TILESET_URL);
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
  tiles.errorTarget = phone ? 20 : 12;
  // The tile cache stops requesting new tiles when it is full (default 0.4 GB, shared by every
  // renderer). Textured PLATEAU buildings fill that quickly → raise it (lower on phones).
  // Only what is inside the camera's far plane (= fog distance, see CityScene) is requested, so a
  // moderate budget is enough; tiles left behind are evicted oldest-first.
  tiles.lruCache.minBytesSize = (phone ? 0.22 : 0.45) * 1024 ** 3;
  tiles.lruCache.maxBytesSize = (phone ? 0.32 : 0.65) * 1024 ** 3;
  tiles.lruCache.unloadPercent = 0.25;
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);

  let models = 0;
  let tileErrors = 0;
  let rootLoaded = false;
  let failed = false;
  tiles.addEventListener("load-root-tileset", () => {
    rootLoaded = true;
    console.info("[city] root tileset loaded");
  });
  tiles.addEventListener("load-model", ({ scene }) => {
    if (++models === 1) console.info("[city] first building tile loaded");
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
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
    const fine = samples.filter((a) => a.size <= 700);
    const pool = (fine.length >= 3 ? fine : samples).sort((a, b) => a.d - b.d).slice(0, 5);
    if (pool.length < 3) return;
    const mins = pool.map((a) => a.min).sort((a, b) => a - b);
    const ground = mins[Math.floor(mins.length / 2)]; // relative to the CURRENT height
    const target = height + ground; // absolute street level (ellipsoid height)
    if (!Number.isFinite(target) || Math.abs(target - baseHeight) > MAX_DEV) return; // implausible sample
    // big error (first fix, after a jump) → apply now; small drift (finer tiles arrived, sloped area)
    // → apply when it is confirmed by the next sample, so the city doesn't twitch while panning
    const far = Math.abs(target - baseHeight) > SURE_DEV; // e.g. city → mountains: plausible, but check twice
    const burst = performance.now() < burstUntil;
    const big = (Math.abs(ground) > 4 || !calibrated || burst) && !far;
    if (Math.abs(ground) > (burst ? 0.4 : 0.8) && (big || Math.abs(pending - target) < 1.5)) {
      height = target;
      reorient.transformLatLonHeightToOrigin(lat, lon, height);
      tiles.group.updateMatrixWorld(true);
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
      reorient.transformLatLonHeightToOrigin(lat, lon, height);
      tiles.group.updateMatrixWorld(true);
    },
    update(cam, focus) {
      cam.updateMatrixWorld();
      tiles.setResolutionFromRenderer(cam as THREE.PerspectiveCamera, renderer);
      tiles.update();
      const now = performance.now();
      // keep levelling the ground where the user looks: fast at first, then every 2 s
      if (focus) {
        fx.x = focus.x;
        fx.z = focus.z;
        // the view travelled (pan, fly, follow-me): treat it as a move
        if (Math.hypot(fx.x - lastSettle.x, fx.z - lastSettle.z) > 250) settle();
      }
      const burst = now < burstUntil;
      if (now - lastCal > (burst ? 500 : calibrated ? 2000 : 700)) {
        lastCal = now;
        calibrate();
      }
    },
    settle,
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
