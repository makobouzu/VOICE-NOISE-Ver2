import * as THREE from "three";
import { mulberry32 } from "./city";
import { GLSL_FOG, GLSL_HASH, U } from "./theme";

const SPOTS = 20;

/**
 * Pedestrian-flow heatmap rendered as a "data forest": a grid of vertical
 * line columns whose height/opacity follow a field of drifting hotspots.
 * Hotspots are synthetic (wandering crowds) + the archive's recording locations.
 * Swap `setRecordingSpots` / the synthetic spots for real flow data if available.
 */
export class Heatmap {
  object: THREE.LineSegments;
  readonly spots: THREE.Vector4[] = [];
  private walkers: { x: number; z: number; vx: number; vz: number; r: number; w: number }[] = [];
  private recSpots: { x: number; z: number }[] = [];

  constructor(size = 2600, step = 20) {
    const n = Math.floor(size / step);
    const pos: number[] = [];
    const top: number[] = [];
    const rand = mulberry32(7);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = -size / 2 + i * step + (rand() - 0.5) * step * 0.3;
        const z = -size / 2 + j * step + (rand() - 0.5) * step * 0.3;
        pos.push(x, 0, z, x, 0, z);
        top.push(0, 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("aTop", new THREE.Float32BufferAttribute(top, 1));

    for (let i = 0; i < SPOTS; i++) this.spots.push(new THREE.Vector4(0, 0, 1, 0));
    for (let i = 0; i < 12; i++) {
      const a = rand() * Math.PI * 2;
      const d = 80 + rand() * 900;
      this.walkers.push({
        x: Math.cos(a) * d,
        z: Math.sin(a) * d,
        vx: (rand() - 0.5) * 6,
        vz: (rand() - 0.5) * 6,
        r: 60 + rand() * 160,
        w: 0.4 + rand() * 0.8,
      });
    }

    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U, uSpots: { value: this.spots } },
      transparent: true,
      depthWrite: false,
      depthTest: false, // x-ray: crowds show through buildings
      vertexShader: /* glsl */ `
        uniform vec4 uSpots[${SPOTS}];
        uniform float uTime;
        attribute float aTop;
        varying float vV; varying float vTop; varying vec3 vWorld;
        ${GLSL_HASH}
        void main(){
          vec3 p = position;
          float v = 0.0;
          for (int i = 0; i < ${SPOTS}; i++){
            vec2 d = p.xz - uSpots[i].xy;
            v += uSpots[i].w * exp(-dot(d, d) / (uSpots[i].z * uSpots[i].z));
          }
          v += (hash12(floor(p.xz) + floor(uTime * 2.0)) - 0.5) * 0.06;
          v = clamp(v, 0.0, 1.6);
          vV = v; vTop = aTop;
          p.y = aTop * (0.4 + v * v * 42.0);
          vec4 w = modelMatrix * vec4(p, 1.0);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uMode;
        varying float vV; varying float vTop; varying vec3 vWorld;
        ${GLSL_FOG}
        void main(){
          if (vV < 0.06) discard;
          vec3 vLow = vec3(0.35), vHigh = vec3(0.18, 0.36, 1.0);
          vec3 nLow = vec3(0.3, 0.05, 0.2), nHigh = vec3(1.0, 0.95, 0.9);
          float t = clamp(vV, 0.0, 1.0);
          vec3 col = mix(mix(vLow, vHigh, t), mix(nLow, nHigh, t), uMode);
          float a = smoothstep(0.06, 0.5, vV) * mix(0.55, 0.12, vTop) * fogAlpha(vWorld);
          gl_FragColor = vec4(col, a);
        }`,
    });
    this.object = new THREE.LineSegments(geo, mat);
    this.object.frustumCulled = false;
    this.object.renderOrder = 5;
  }

  setRecordingSpots(pts: { x: number; z: number }[]) {
    this.recSpots = pts.slice(0, SPOTS - this.walkers.length);
  }

  update(dt: number) {
    let k = 0;
    for (const w of this.walkers) {
      w.vx += (Math.random() - 0.5) * 2 * dt;
      w.vz += (Math.random() - 0.5) * 2 * dt;
      // gentle pull to center so crowds stay in view
      w.vx -= w.x * 0.0004 * dt;
      w.vz -= w.z * 0.0004 * dt;
      w.vx = THREE.MathUtils.clamp(w.vx, -8, 8);
      w.vz = THREE.MathUtils.clamp(w.vz, -8, 8);
      w.x += w.vx * dt;
      w.z += w.vz * dt;
      const pulse = 0.75 + 0.25 * Math.sin(performance.now() * 0.0004 + k);
      this.spots[k++].set(w.x, w.z, w.r, w.w * pulse);
    }
    for (const r of this.recSpots) this.spots[k++].set(r.x, r.z, 45, 0.7);
    while (k < SPOTS) this.spots[k++].set(0, 0, 1, 0);
  }
}
