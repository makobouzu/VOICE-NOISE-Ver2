import * as THREE from "three";

/**
 * Single full-screen pass.
 *
 *  VOICE  — concentric ripple distortion from the screen centre, driven by voice level.
 *
 *  NOISE  — the whole picture becomes a noisy signal, like analogue TV static:
 *    uStatic (0..1)  always on in NOISE mode (faint when quiet) and thickening with the noise level
 *      · animated film-grain / snow over the entire frame (screen-blended, so black stays black)
 *      · fine interlaced scan lines
 *      · a VHS "tracking" band that rolls down the screen, full of brighter static and a slight sideways slip
 *    uTear  (0..1)   only for loud moments
 *      · thin horizontal line tearing + small chromatic split
 */
export const SignalShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uStatic: { value: 0 },
    uTear: { value: 0 },
    uRipple: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime; uniform float uStatic; uniform float uTear; uniform float uRipple; uniform vec2 uRes;
    varying vec2 vUv;
    float h(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

    void main(){
      vec2 uv = vUv;
      float s = clamp(uStatic, 0.0, 1.0);
      float tear = clamp(uTear, 0.0, 1.0);

      // VOICE ripple
      if (uRipple > 0.001) {
        vec2 c = uv - 0.5; c.x *= uRes.x / uRes.y;
        float r = length(c);
        uv += normalize(c + 1e-5) * sin(r * 70.0 - uTime * 7.0) * uRipple * 0.006 * smoothstep(0.95, 0.05, r);
      }

      // VHS tracking band rolling down the screen
      float bandY = 1.0 - fract(uTime * 0.07);
      float band = smoothstep(0.07, 0.0, abs(vUv.y - bandY)) * s;
      uv.x += band * (h(vec2(floor(vUv.y * uRes.y / 3.0), floor(uTime * 24.0))) - 0.5) * 0.012;

      // loud moments: thin line tearing
      float torn = 0.0;
      if (tear > 0.001) {
        float t = floor(uTime * 20.0);
        float bandH = mix(0.002, 0.02, h(vec2(t, 9.0)));
        float row = floor(uv.y / bandH);
        float r = h(vec2(row, t));
        if (r < tear * 0.3) {
          torn = 1.0;
          uv.x += (h(vec2(row, t + 1.0)) - 0.5) * tear * 0.12;
        }
      }

      float split = uRipple * 0.0025 + (tear * 0.006 + torn * tear * 0.012) + band * 0.004;
      vec3 col;
      col.r = texture2D(tDiffuse, vec2(uv.x + split, uv.y)).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, vec2(uv.x - split, uv.y)).b;

      if (s > 0.001) {
        // static snow: ~1.5px grains, re-rolled 30 times a second
        vec2 px = floor(vUv * uRes / 1.5);
        float frame = floor(uTime * 30.0);
        float snow = h(px + frame * 17.0);
        snow = pow(snow, mix(7.0, 2.4, s));                 // sparse when quiet, dense when loud
        float amount = s * 0.42 + band * 0.5;               // the city must stay readable even when loud
        vec3 grain = vec3(snow) * vec3(0.92, 0.96, 1.0);
        col = 1.0 - (1.0 - col) * (1.0 - grain * amount);   // screen blend: specks of light
        col *= 1.0 - s * 0.35 * (h(px.yy + frame) - 0.5);   // luminance flicker per line
        // interlace
        col *= 1.0 - s * 0.18 * step(0.5, fract(vUv.y * uRes.y * 0.5));
        // slow-rolling dark bars (sync hum)
        col *= 1.0 - s * 0.12 * smoothstep(0.3, 1.0, sin(vUv.y * 9.0 + uTime * 1.3) * 0.5 + 0.5);
        // vignette
        vec2 vc = vUv - 0.5;
        col *= 1.0 - s * 0.35 * dot(vc, vc) * 2.0;
      }
      gl_FragColor = vec4(col, 1.0);
    }`,
};
