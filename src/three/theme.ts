import * as THREE from "three";

/** Shared uniforms: every custom material reads these, so the whole city cross-fades between modes. */
export const U = {
  uTime: { value: 0 },
  /** 0 = VOICE (white world) … 1 = NOISE (black world) */
  uMode: { value: 0 },
  /** live audio level 0..1 (recording or playback) */
  uLevel: { value: 0 },
  uFogNear: { value: 600 },
  uFogFar: { value: 3200 },
  uFogColor: { value: new THREE.Color() },
};

export const COLORS = {
  voiceBg: new THREE.Color("#ecebe6"),
  noiseBg: new THREE.Color("#040405"),
  /** pin / path accents — chosen to read on both white and black */
  voiceAccent: new THREE.Color("#2f5bff"),
  noiseAccent: new THREE.Color("#ff2a4d"),
};

export const ACCENT_HEX = { voice: "#2f5bff", noise: "#ff2a4d" } as const;

export const GLSL_HASH = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
`;

export const GLSL_FOG = /* glsl */ `
uniform float uFogNear; uniform float uFogFar; uniform vec3 uFogColor;
vec3 applyFog(vec3 col, vec3 world){
  float d = length(world - cameraPosition);
  return mix(col, uFogColor, smoothstep(uFogNear, uFogFar, d));
}
float fogAlpha(vec3 world){ return 1.0 - smoothstep(uFogNear, uFogFar, length(world - cameraPosition)); }
`;
