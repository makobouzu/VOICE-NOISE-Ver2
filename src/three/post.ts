import * as THREE from "three";

/**
 * Single full-screen pass.
 *
 *  VOICE  — concentric ripple distortion from the screen centre, driven by voice level.
 *
 *  NOISE  — digital glitch: the picture breaks into thin horizontal strips
 *    uStatic (0..1)  always on in NOISE mode (a few strips when quiet), growing with the noise level
 *      · strips jump sideways, re-cut ~10 times a second
 *      · colour fringes on every edge: cyan to one side, red and yellow to the other
 *      · some strips smear into horizontal streaks of coloured light
 *    uTear  (0..1)   loud moments: more and wider strips, longer streaks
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

      vec3 col;
      if (s < 0.001) {
        float split = uRipple * 0.0025;
        col.r = texture2D(tDiffuse, vec2(uv.x + split, uv.y)).r;
        col.g = texture2D(tDiffuse, uv).g;
        col.b = texture2D(tDiffuse, vec2(uv.x - split, uv.y)).b;
      } else {
        float t = floor(uTime * 10.0);
        // strips of varying height: the screen is cut into a few zones, each with its own strip size
        float zone = floor(vUv.y * 7.0 + h(vec2(t, 2.0)) * 3.0);
        float dens = mix(40.0, 220.0, h(vec2(zone, t)));
        float row = floor(vUv.y * dens);
        float rid = row + zone * 1000.0;
        float hit = step(h(vec2(rid, t)), 0.08 + 0.32 * s + 0.3 * tear);
        float dx = hit * (h(vec2(rid, t + 1.0)) - 0.5) * (0.03 + 0.1 * s + 0.12 * tear);
        // the whole frame sways a little, like a signal losing sync
        float sway = (h(vec2(t, 5.0)) - 0.5) * 0.004 * s;
        vec2 p = vec2(uv.x + dx + sway, uv.y);

        // colour fringes: cyan one way, red/yellow the other; wider in the strips that jumped
        float d = 0.002 + 0.004 * s + hit * (0.004 + abs(dx) * 0.25);
        col.r = texture2D(tDiffuse, vec2(p.x + d, p.y)).r;
        col.g = texture2D(tDiffuse, vec2(p.x + d * 0.45, p.y)).g;
        col.b = texture2D(tDiffuse, vec2(p.x - d, p.y)).b;

        // some jumped strips smear into a horizontal streak of light
        if (hit > 0.5 && h(vec2(rid, t + 2.0)) < 0.45 + 0.3 * tear) {
          float len = (0.04 + 0.2 * h(vec2(rid, t + 3.0))) * (0.6 + s + tear);
          vec3 acc = vec3(0.0);
          float jit = h(gl_FragCoord.xy + t);   // dithered taps: a smooth streak, not stamped copies
          for (int i = 0; i < 8; i++) {
            float k = (float(i) + jit) / 8.0;
            acc += texture2D(tDiffuse, vec2(p.x - len * k, p.y)).rgb;
          }
          acc /= 8.0;
          float hue = h(vec2(rid, 7.0)) * 6.2832;
          vec3 tint = 0.6 + 0.4 * cos(hue + vec3(0.0, 2.1, 4.2));   // a colour of its own per streak
          col = max(col, acc * tint * 1.6);
        }
        // now and then a hairline of coloured light runs across
        float lr = floor(vUv.y * uRes.y / 2.0);
        float line = step(0.997 - 0.004 * tear, h(vec2(lr, t)));
        float pick = h(vec2(lr, t + 4.0));   // cyan, red or yellow, like the fringes
        vec3 lc = pick < 0.33 ? vec3(0.1, 0.9, 1.0) : pick < 0.66 ? vec3(1.0, 0.15, 0.3) : vec3(1.0, 0.85, 0.1);
        float fade = smoothstep(0.0, 0.5, fract(vUv.x + h(vec2(lr, t + 5.0))));   // runs out partway, not edge to edge
        col += line * lc * fade * 0.28 * s;

        // faint scan lines and a soft vignette — the city must stay readable
        col *= 1.0 - s * 0.06 * step(0.5, fract(vUv.y * uRes.y * 0.5));
        vec2 vc = vUv - 0.5;
        col *= 1.0 - s * 0.25 * dot(vc, vc) * 2.0;
      }
      gl_FragColor = vec4(col, 1.0);
    }`,
};
