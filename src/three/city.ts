import * as THREE from "three";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { TilesRenderer } from "3d-tiles-renderer";
import { CesiumIonAuthPlugin, GLTFExtensionsPlugin, ReorientationPlugin } from "3d-tiles-renderer/plugins";
import {
  CESIUM_ASSET_JAPAN,
  CESIUM_ASSET_WORLD,
  CESIUM_ION_TOKEN,
  CITY_SOURCE,
  GROUND_ELLIPSOID_HEIGHT,
  PLATEAU_TILESET_URL,
  inJapan,
} from "@/lib/config";
import { GLSL_FOG, GLSL_HASH, U } from "./theme";

/**
 * Buildings = solid fill + edge lines ("wireframe with fill").
 *  VOICE: white paper volumes, ink-black edges
 *  NOISE: black volumes, white edges with scattered orange accents, audio-reactive flicker
 * The fill is pushed back with polygonOffset so edges draw cleanly on top.
 */
export function createBuildingMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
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
        float roof = step(0.75, abs(n.y));
        float side = 0.5 + 0.5 * dot(normalize(n.xz + 1e-4), normalize(vec2(0.6, 0.8)));
        vec3 vCol = mix(mix(vec3(0.9), vec3(0.97), side), vec3(1.0), roof);
        // values are linear (output pass converts to sRGB), so keep them very low for near-black
        vec3 nCol = mix(mix(vec3(0.002, 0.002, 0.003), vec3(0.006, 0.006, 0.008), side), vec3(0.01, 0.01, 0.013), roof);
        vec3 col = mix(vCol, nCol, uMode);
        // faint warm ground glow on lower floors (NOISE)
        col += uMode * vec3(0.035, 0.01, 0.0) * exp(-max(vWorld.y, 0.0) / 14.0);
        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
    side: THREE.DoubleSide,
  });
}

export function createEdgeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uMode; uniform float uLevel;
      varying vec3 vWorld;
      ${GLSL_HASH}
      ${GLSL_FOG}
      void main(){
        float id = hash12(floor(vWorld.xz / 45.0));
        vec3 orange = vec3(1.0, 0.45, 0.16);
        vec3 nCol = mix(vec3(0.78, 0.8, 0.86), orange, step(0.8, id));
        nCol *= 0.55 + 0.45 * smoothstep(0.0, 60.0, vWorld.y); // dimmer at street level
        vec3 vCol = vec3(0.06);
        vec3 col = mix(vCol, nCol, uMode);

        // rising scan band
        float scanY = mod(uTime * 22.0, 260.0) - 10.0;
        float band = exp(-pow((vWorld.y - scanY) / 2.2, 2.0));
        col = mix(col, mix(vec3(0.25, 0.35, 1.0), vec3(1.0, 0.75, 0.45), uMode), band * 0.9);

        // audio flicker: chunks of edges flash with the live level (NOISE)
        float r = hash12(floor(vWorld.xz / 10.0) + floor(uTime * 12.0));
        col = mix(col, orange * 1.4, uMode * step(1.0 - uLevel * 0.5, r));

        gl_FragColor = vec4(applyFog(col, vWorld), 1.0);
      }`,
  });
}

/* ---------------------------------------------------------------- */

export interface CityHandle {
  object: THREE.Object3D;
  kind: "tiles" | "procedural";
  label: string;
  attribution: string;
  update(camera: THREE.Camera): void;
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
  edgeMaterial: THREE.Material,
  onFail: (err: unknown) => void,
): CityHandle | null {
  if (CITY_SOURCE === "procedural") return null;
  const useIon = CITY_SOURCE === "cesium" && !!CESIUM_ION_TOKEN;
  if (!useIon && !PLATEAU_TILESET_URL) return null;

  const japan = inJapan(origin.lat, origin.lng);
  const assetId = japan ? CESIUM_ASSET_JAPAN : CESIUM_ASSET_WORLD;
  const tiles = useIon ? new TilesRenderer() : new TilesRenderer(PLATEAU_TILESET_URL);
  if (useIon) tiles.registerPlugin(new CesiumIonAuthPlugin({ apiToken: CESIUM_ION_TOKEN, assetId, autoRefreshToken: true }));

  const draco = new DRACOLoader().setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
  const ktx2 = new KTX2Loader()
    .setTranscoderPath(`https://cdn.jsdelivr.net/npm/three@0.${THREE.REVISION}.0/examples/jsm/libs/basis/`)
    .detectSupport(renderer);
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco, ktxLoader: ktx2, meshoptDecoder: MeshoptDecoder }));

  const lat = THREE.MathUtils.degToRad(origin.lat);
  const lon = THREE.MathUtils.degToRad(origin.lng);
  let height = origin.alt != null && Number.isFinite(origin.alt) ? origin.alt - 1.5 : GROUND_ELLIPSOID_HEIGHT;
  const reorient = new ReorientationPlugin({ lat, lon, height, recenter: true });
  tiles.registerPlugin(reorient);

  tiles.errorTarget = window.devicePixelRatio > 1.5 ? 16 : 10;
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);

  tiles.addEventListener("load-model", ({ scene }) => {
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
      // outline edges (feature edges only: ≥ 30° between faces)
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), edgeMaterial);
      edges.userData.isEdge = true;
      edges.raycast = () => {};
      mesh.add(edges);
    });
  });
  tiles.addEventListener("dispose-model", ({ scene }) => {
    scene.traverse((o) => {
      if (o.userData.isEdge) (o as THREE.LineSegments).geometry.dispose();
    });
  });
  tiles.addEventListener("load-error", ({ tile, error }) => {
    if (!tile) onFail(error); // root tileset failed
  });

  // --- ground calibration (runs ~1Hz for the first 40s) ---
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  let lastCal = 0;
  let stable = 0;
  const t0 = performance.now();
  const calibrate = () => {
    const mins: number[] = [];
    tiles.forEachLoadedModel((scene) => {
      box.setFromObject(scene);
      if (box.isEmpty()) return;
      box.getSize(size);
      box.getCenter(center);
      if (Math.max(size.x, size.z) > 1500) return;
      if (Math.hypot(center.x, center.z) > 700) return;
      mins.push(box.min.y);
    });
    if (mins.length < 3) return;
    mins.sort((a, b) => a - b);
    const ground = mins[Math.floor(mins.length * 0.15)];
    if (Math.abs(ground) > 1.0) {
      height += ground;
      reorient.transformLatLonHeightToOrigin(lat, lon, height);
      stable = 0;
    } else {
      stable++;
    }
  };

  return {
    object: tiles.group,
    kind: "tiles",
    label: useIon ? (japan ? "JAPAN 3D BUILDINGS · PLATEAU" : "OSM BUILDINGS") : "PLATEAU 3D TILES",
    attribution: useIon && !japan ? "© OpenStreetMap contributors · Cesium ion" : "3D都市モデル（国土交通省 PLATEAU）を加工して作成",
    update(cam) {
      cam.updateMatrixWorld();
      tiles.setResolutionFromRenderer(cam as THREE.PerspectiveCamera, renderer);
      tiles.update();
      const now = performance.now();
      if (stable < 3 && now - t0 < 40000 && now - lastCal > 1000) {
        lastCal = now;
        calibrate();
      }
    },
    dispose() {
      tiles.dispose();
      draco.dispose();
      ktx2.dispose();
    },
  };
}

/** Fallback / offline city: instanced blocks on a jittered street grid. */
export function createProceduralCity(material: THREE.Material, edgeMaterial: THREE.Material): CityHandle {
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

  // merged outline of every block
  const boxEdges = new THREE.EdgesGeometry(box).attributes.position.array as Float32Array;
  const ep = new Float32Array(boxEdges.length * matrices.length);
  const v = new THREE.Vector3();
  matrices.forEach((mm, i) => {
    for (let k = 0; k < boxEdges.length; k += 3) {
      v.set(boxEdges[k], boxEdges[k + 1], boxEdges[k + 2]).applyMatrix4(mm);
      ep.set([v.x, v.y, v.z], i * boxEdges.length + k);
    }
  });
  const eg = new THREE.BufferGeometry();
  eg.setAttribute("position", new THREE.BufferAttribute(ep, 3));
  const edges = new THREE.LineSegments(eg, edgeMaterial);
  edges.frustumCulled = false;
  const group = new THREE.Group();
  group.add(mesh, edges);
  return {
    object: group,
    kind: "procedural",
    label: "SYNTH GRID (NO CITY DATA)",
    attribution: "",
    update() {},
    dispose() {
      box.dispose();
      mesh.dispose();
      eg.dispose();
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
      uniform float uMode; uniform float uTime;
      varying vec3 vWorld;
      ${GLSL_FOG}
      float grid(vec2 p, float s, float w){ vec2 g = abs(fract(p / s - 0.5) - 0.5) * s; vec2 f = fwidth(p) * w; vec2 l = 1.0 - smoothstep(vec2(0.0), f, g); return max(l.x, l.y); }
      void main(){
        vec2 p = vWorld.xz;
        float minor = grid(p, 20.0, 1.0);
        float major = grid(p, 200.0, 1.6);
        float r = length(p);
        float ring = 1.0 - smoothstep(0.0, fwidth(r) * 1.5, abs(mod(r - uTime * 30.0, 400.0) - 200.0) - 199.0);
        vec3 ink = mix(vec3(0.0), vec3(0.55, 0.7, 1.0), uMode);
        float a = minor * 0.07 + major * 0.22 + ring * 0.08;
        a *= fogAlpha(vWorld);
        gl_FragColor = vec4(ink, a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.05;
  mesh.renderOrder = -1;
  return mesh;
}
