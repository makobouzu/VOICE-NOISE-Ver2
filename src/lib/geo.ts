import { CENTER } from "./config";

/**
 * Local scene frame (matches 3d-tiles-renderer ReorientationPlugin):
 *   origin = ORIGIN, +Y = up, +X = WEST, +Z = NORTH  (meters)
 * ORIGIN starts at CENTER and moves to the user's GPS position (or to a far-away
 * recording) via setOrigin(). Equirectangular approximation — < 0.1% error within a few km.
 */
const ORIGIN = { lat: CENTER.lat, lng: CENTER.lng };
export const getOrigin = () => ({ ...ORIGIN });
export function setOrigin(lat: number, lng: number) {
  ORIGIN.lat = lat;
  ORIGIN.lng = lng;
}

const M_PER_DEG_LAT = 110_574;
const mPerDegLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

export function toLocal(lat: number, lng: number): { x: number; z: number } {
  const east = (lng - ORIGIN.lng) * mPerDegLng(ORIGIN.lat);
  const north = (lat - ORIGIN.lat) * M_PER_DEG_LAT;
  return { x: -east, z: north };
}

export function toLatLng(x: number, z: number): { lat: number; lng: number } {
  return {
    lat: ORIGIN.lat + z / M_PER_DEG_LAT,
    lng: ORIGIN.lng + -x / mPerDegLng(ORIGIN.lat),
  };
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function pathLength(pts: { lat: number; lng: number }[]) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += distanceM(pts[i - 1], pts[i]);
  return d;
}

export const fmtCoord = (v: number, pos: string, neg: string) =>
  `${Math.abs(v).toFixed(5)}°${v >= 0 ? pos : neg}`;
