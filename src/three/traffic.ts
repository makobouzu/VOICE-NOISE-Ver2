import * as THREE from "three";
import { mulberry32 } from "./city";
import { GLSL_FOG, U } from "./theme";

/**
 * Abstract mobility layer:
 *  - RAIL: elevated double tracks with travelling train pulses
 *  - STREAMS: high-altitude traffic streams with moving vehicle points
 * Synthetic paths (don't need street data). For real data, replace the curves
 * with railway geometry (e.g. PLATEAU tran / national railway data) and
 * train positions from a transit API.
 */
export class Traffic {
  object = new THREE.Group();
  private vehicles: { lut: THREE.Vector3[]; t: number; speed: number }[] = [];
  private points: THREE.Points;

  constructor() {
    const rand = mulberry32(42);

    // --- rails ---------------------------------------------------------
    const railMat = flowMaterial({ pulses: 2, len: 0.07, base: 0.3, kind: 0 });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI + rand() * 0.5;
      const pts: THREE.Vector3[] = [];
      const y = 14 + rand() * 12;
      for (let s = -1; s <= 1.0001; s += 0.25) {
        const bend = Math.sin(s * 2 + i) * 160;
        pts.push(new THREE.Vector3(Math.cos(a) * s * 2200 - Math.sin(a) * bend, y, Math.sin(a) * s * 2200 + Math.cos(a) * bend));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      for (const off of [-2.2, 2.2]) this.object.add(flowLine(curve, railMat, 400, off, rand()));
    }

    // --- air streams + vehicles ---------------------------------------
    const streamMat = flowMaterial({ pulses: 9, len: 0.014, base: 0.12, kind: 1 });
    const vPos: number[] = [];
    for (let i = 0; i < 16; i++) {
      const pts: THREE.Vector3[] = [];
      const y = 60 + rand() * 140;
      const a0 = rand() * Math.PI * 2;
      const r0 = 300 + rand() * 1200;
      for (let s = 0; s < 6; s++) {
        const a = a0 + s * (0.5 + rand() * 0.4);
        const r = r0 * (0.7 + rand() * 0.6);
        pts.push(new THREE.Vector3(Math.cos(a) * r, y + (rand() - 0.5) * 30, Math.sin(a) * r));
      }
      const curve = new THREE.CatmullRomCurve3(pts, true, "centripetal");
      this.object.add(flowLine(curve, streamMat, 300, 0, rand()));
      const lut = curve.getSpacedPoints(400);
      const length = curve.getLength();
      for (let v = 0; v < 26; v++) {
        this.vehicles.push({ lut, t: rand(), speed: (14 + rand() * 18) / length });
        vPos.push(0, 0, 0);
      }
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.Float32BufferAttribute(vPos, 3));
    this.points = new THREE.Points(
      pg,
      new THREE.ShaderMaterial({
        uniforms: U,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; vec4 mv = viewMatrix * w; gl_PointSize = clamp(4000.0 / -mv.z, 2.0, 7.0); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: /* glsl */ `
          uniform float uMode; varying vec3 vWorld;
          ${GLSL_FOG}
          void main(){ vec2 c = gl_PointCoord - 0.5; if (dot(c,c) > 0.25) discard; vec3 col = mix(vec3(0.05), vec3(1.0, 0.92, 0.8), uMode); gl_FragColor = vec4(col, 0.9 * fogAlpha(vWorld)); }`,
      }),
    );
    this.points.frustumCulled = false;
    this.object.add(this.points);
  }

  update(dt: number) {
    const arr = this.points.geometry.attributes.position.array as Float32Array;
    this.vehicles.forEach((v, i) => {
      v.t = (v.t + v.speed * dt) % 1;
      const f = v.t * (v.lut.length - 1);
      const i0 = Math.floor(f);
      const a = v.lut[i0];
      const b = v.lut[Math.min(i0 + 1, v.lut.length - 1)];
      const k = f - i0;
      arr[i * 3] = a.x + (b.x - a.x) * k;
      arr[i * 3 + 1] = a.y + (b.y - a.y) * k;
      arr[i * 3 + 2] = a.z + (b.z - a.z) * k;
    });
    this.points.geometry.attributes.position.needsUpdate = true;
  }
}

function flowLine(curve: THREE.Curve<THREE.Vector3>, mat: THREE.Material, segs: number, offset: number, seed: number) {
  const pts = curve.getSpacedPoints(segs);
  const pos: number[] = [];
  const u: number[] = [];
  const sd: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (offset) {
      const t = curve.getTangentAt(Math.min(i / segs, 1));
      p.add(new THREE.Vector3(-t.z, 0, t.x).normalize().multiplyScalar(offset));
    }
    pos.push(p.x, p.y, p.z);
    u.push(i / segs);
    sd.push(seed);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aU", new THREE.Float32BufferAttribute(u, 1));
  g.setAttribute("aSeed", new THREE.Float32BufferAttribute(sd, 1));
  const line = new THREE.Line(g, mat);
  line.frustumCulled = false;
  return line;
}

function flowMaterial(o: { pulses: number; len: number; base: number; kind: number }) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uPulses: { value: o.pulses }, uLen: { value: o.len }, uBase: { value: o.base }, uKind: { value: o.kind } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute float aU; attribute float aSeed;
      varying float vU; varying float vSeed; varying vec3 vWorld;
      void main(){ vU = aU; vSeed = aSeed; vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uMode; uniform float uPulses; uniform float uLen; uniform float uBase; uniform float uKind;
      varying float vU; varying float vSeed; varying vec3 vWorld;
      ${GLSL_FOG}
      void main(){
        float speed = mix(0.018, 0.035, vSeed);
        float x = fract(vU * uPulses - uTime * speed * uPulses + vSeed * 7.0);
        float pulse = smoothstep(1.0 - uLen * uPulses, 1.0, x);
        vec3 vCol = mix(vec3(0.15), vec3(0.0), pulse);
        vec3 nCol = mix(vec3(0.45, 0.47, 0.52), uKind < 0.5 ? vec3(1.0, 0.97, 0.92) : vec3(1.0, 0.55, 0.2), pulse);
        vec3 col = mix(vCol, nCol, uMode);
        float a = (uBase + pulse * 0.9) * fogAlpha(vWorld);
        gl_FragColor = vec4(col, a);
      }`,
  });
}
