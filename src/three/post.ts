import * as THREE from "three";

/**
 * Single full-screen pass:
 *  VOICE: concentric ripple distortion from screen centre, driven by voice level
 *  NOISE: slice displacement, block tearing, RGB split, scanlines, grain, block inversion
 *         driven by noise level
 */
export const SignalShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uGlitch: { value: 0 },
    uRipple: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uGlitch; uniform float uRipple; uniform vec2 uRes;
    varying vec2 vUv;
    float h(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    void main(){
      vec2 uv = vUv;
      float a = uGlitch;

      if (uRipple > 0.001) {
        vec2 c = uv - 0.5; c.x *= uRes.x / uRes.y;
        float r = length(c);
        float w = sin(r * 70.0 - uTime * 7.0) * uRipple * 0.006 * smoothstep(0.95, 0.05, r);
        uv += normalize(c + 1e-5) * w;
      }

      if (a > 0.001) {
        float t = floor(uTime * 15.0);
        float rows = mix(10.0, 70.0, h(vec2(t, 1.7)));
        float row = floor(uv.y * rows);
        if (h(vec2(row, t)) < a * 0.7) uv.x += (h(vec2(row, t + 3.1)) - 0.5) * a * 0.3;
        vec2 blk = floor(uv * vec2(14.0, 8.0));
        if (h(blk + t) < a * 0.18) uv = fract(uv + vec2(h(blk + 1.3) - 0.5, (h(blk + 2.7) - 0.5) * 0.2) * 0.15);
      }

      float split = a * 0.018 + uRipple * 0.0025;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + vec2(split, 0.0)).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - vec2(split, 0.0)).b;

      if (a > 0.001) {
        col *= 1.0 - a * 0.3 * step(0.5, fract(vUv.y * uRes.y * 0.5));
        col += (h(vUv * uRes + fract(uTime) * 100.0) - 0.5) * a * 0.35;
        vec2 b2 = floor(vUv * vec2(26.0, 15.0));
        if (h(b2 + floor(uTime * 22.0)) < a * 0.05) col = 1.0 - col;
      }
      gl_FragColor = vec4(col, 1.0);
    }`,
};
