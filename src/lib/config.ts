const num = (v: string | undefined, fallback: number) => {
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const CENTER = {
  lat: num(process.env.NEXT_PUBLIC_CENTER_LAT, 35.6595),
  lng: num(process.env.NEXT_PUBLIC_CENTER_LNG, 139.7005),
};

/* ---- 3D city source ----------------------------------------------------
 * "cesium"     : Cesium ion. Default asset 2602291 = Japan 3D Buildings (PLATEAU-derived, all Japan).
 *                Outside Japan it switches to 96188 = Cesium OSM Buildings (worldwide).
 * "plateau"    : a tileset.json URL you host / PLATEAU streaming service
 * "procedural" : offline synthetic city
 * If unset: cesium when a token exists, else plateau when a URL exists, else procedural.
 */
export const CESIUM_ION_TOKEN = process.env.NEXT_PUBLIC_CESIUM_ION_TOKEN ?? "";
export const CESIUM_ASSET_JAPAN = process.env.NEXT_PUBLIC_CESIUM_ASSET_ID || "2602291";
export const CESIUM_ASSET_WORLD = process.env.NEXT_PUBLIC_CESIUM_WORLD_ASSET_ID || "96188";
export const PLATEAU_TILESET_URL = process.env.NEXT_PUBLIC_PLATEAU_TILESET_URL ?? "";
export type CitySource = "cesium" | "plateau" | "procedural";
export const CITY_SOURCE: CitySource =
  (process.env.NEXT_PUBLIC_CITY_SOURCE as CitySource) ||
  (CESIUM_ION_TOKEN ? "cesium" : PLATEAU_TILESET_URL ? "plateau" : "procedural");

/** rough Japan bounding box, used to pick the Japan vs. world building tileset */
/** fill places without PLATEAU data with Cesium OSM Buildings (set NEXT_PUBLIC_OSM_FILL=false to turn off) */
export const OSM_FILL = process.env.NEXT_PUBLIC_OSM_FILL !== "false";
/** optional: a tileset.json to use as the fill instead of Cesium OSM Buildings (self-hosted / testing) */
export const OSM_FILL_URL = process.env.NEXT_PUBLIC_OSM_FILL_URL ?? "";
/**
 * Rough "is this Japan?" for choosing data sources (PLATEAU / GSI vs worldwide OSM).
 * A box around Japan, minus the neighbours that fall inside it: the Korean peninsula and its islands,
 * the Chinese coast and the Russian Far East (the boxes below hold no Japanese land).
 */
const NOT_JAPAN: [number, number, number, number][] = [
  // [latMin, latMax, lngMin, lngMax]
  [27.2, 38.8, 122, 128], // Chinese coast, Yellow Sea, Jeju, Korea's west
  [34.0, 34.9, 126, 128.9], // Korea's southern islands (Geoje …) — Tsushima lies east of 129.1
  [34.9, 38.8, 128, 131], // Korea's south-east and east coast, Ulleungdo
  [38.8, 43.0, 122, 131], // North Korea, north-east China
  [42.5, 46.5, 122, 139], // Russian Far East (Hokkaido starts east of 139.3)
  [45.6, 46.5, 141.5, 144.5], // southern Sakhalin
];
export const inJapan = (lat: number, lng: number) =>
  lat > 20 && lat < 46.5 && lng > 122 && lng < 154 && !NOT_JAPAN.some(([a, b, c, d]) => lat >= a && lat <= b && lng >= c && lng <= d);
/** initial guess of ground ellipsoid height (m); auto-calibrated from loaded buildings */
export const GROUND_ELLIPSOID_HEIGHT = num(process.env.NEXT_PUBLIC_GROUND_HEIGHT, 45);
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "";
export const SIMULATE_GPS = process.env.NEXT_PUBLIC_SIMULATE_GPS === "true";

export const MAX_RECORD_SEC = 600; // 10 min
export const LEVEL_HZ = 10; // level envelope sample rate stored with each recording
export const MAX_PATH_POINTS = 1500;

export type Mode = "voice" | "noise";
