import * as THREE from "three";

/**
 * Single full-screen pass.
 *  VOICE: concentric ripple distortion from the screen centre, driven by voice level
 *  NOISE: signal-breakup glitch driven by noise level — horizontal only, like a
 *         corrupted video line signal (no square blocks):
 *    - line tearing: thin horizontal bands slide sideways
 *    - smear: inside some torn bands pixels are stretched horizontally (pixel-sort look)
 *    - chromatic split that grows with the level, stronger inside torn bands
 *    - sync slip: rare whole-frame vertical jump
 *    - dropout lines: 1–2px bright scan lines, plus fine grain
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
      float a = clamp(uGlitch, 0.0, 1.0);
      float torn = 0.0;

      if (uRipple > 0.001) {
        vec2 c = uv - 0.5; c.x *= uRes.x / uRes.y;
        float r = length(c);
        float w = sin(r * 70.0 - uTime * 7.0) * uRipple * 0.006 * smoothstep(0.95, 0.05, r);
        uv += normalize(c + 1e-5) * w;
      }

      if (a > 0.001) {
        float t = floor(uTime * 20.0);
        // sync slip (rare)
        if (h(vec2(t, 3.7)) < a * 0.12) uv.y = fract(uv.y + (h(vec2(t, 4.1)) - 0.5) * 0.05 * a);

        // line tearing: two band scales layered
        for (int k = 0; k < 2; k++) {
          float fk = float(k);
          float bandH = mix(0.003, 0.045, h(vec2(t, 9.0 + fk)));
          float band = floor(uv.y / bandH);
          float r = h(vec2(band, t + fk * 17.0));
          if (r < a * (0.35 - fk * 0.12)) {
            torn = 1.0;
            uv.x += (h(vec2(band, t + 1.0 + fk)) - 0.5) * a * (0.22 - fk * 0.1);
            // smear: stretch pixels horizontally, only inside thin bands (keeps it line-like, never blocky)
            if (r < a * 0.12 && bandH < 0.012) {
              float q = mix(70.0, 280.0, h(vec2(band, t + 2.0)));
              uv.x = (floor(uv.x * q) + 0.5) / q;
            }
          }
        }
      }

      float split = (a * 0.006 + uRipple * 0.0025) + torn * a * 0.02;
      vec3 col;
      col.r = texture2D(tDiffuse, vec2(uv.x + split, uv.y)).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, vec2(uv.x - split, uv.y)).b;

      if (a > 0.001) {
        float t = floor(uTime * 30.0);
        float line = floor(vUv.y * uRes.y / 2.0);
        // dropout scan lines
        if (h(vec2(line, t)) < a * 0.012) col = mix(col, vec3(1.0), 0.55);
        // faint interlace + grain
        col *= 1.0 - a * 0.12 * step(0.5, fract(vUv.y * uRes.y * 0.5));
        col += (h(vUv * uRes + fract(uTime) * 91.0) - 0.5) * a * 0.12;
      }
      gl_FragColor = vec4(col, 1.0);
    }`,
};
