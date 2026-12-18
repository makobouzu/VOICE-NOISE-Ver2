import { describe, expect, it } from "vitest";
import { distanceM, pathLength, setOrigin, toLatLng, toLocal } from "@/lib/geo";
import { inJapan } from "@/lib/config";

describe("geo", () => {
  it("distance: 1° of latitude ≈ 111 km", () => {
    expect(distanceM({ lat: 35, lng: 139 }, { lat: 36, lng: 139 })).toBeGreaterThan(110_500);
    expect(distanceM({ lat: 35, lng: 139 }, { lat: 36, lng: 139 })).toBeLessThan(111_500);
  });
  it("path length adds the legs", () => {
    const p = [{ lat: 35, lng: 139, t: 0 }, { lat: 35.001, lng: 139, t: 1 }, { lat: 35.002, lng: 139, t: 2 }];
    expect(pathLength(p)).toBeCloseTo(distanceM(p[0], p[2]), 0);
  });
  it("local frame round-trips within a centimetre", () => {
    setOrigin(35.6595, 139.7005);
    const { x, z } = toLocal(35.67, 139.71);
    const back = toLatLng(x, z);
    expect(distanceM(back, { lat: 35.67, lng: 139.71 })).toBeLessThan(0.01);
  });
});

describe("inJapan (data source switch)", () => {
  const japan = { Tokyo: [35.68, 139.76], Wakkanai: [45.41, 141.67], Tsushima: [34.4, 129.3], Naha: [26.21, 127.68], Yonaguni: [24.47, 123.0], Oki: [36.2, 133.3] };
  const world = { Seoul: [37.57, 126.98], Busan: [35.18, 129.08], Jeju: [33.5, 126.53], Vladivostok: [43.12, 131.89], Sakhalin: [46.64, 142.78], Paris: [48.86, 2.35] };
  for (const [k, [a, b]] of Object.entries(japan)) it(`${k} is Japan`, () => expect(inJapan(a, b)).toBe(true));
  for (const [k, [a, b]] of Object.entries(world)) it(`${k} is not Japan`, () => expect(inJapan(a, b)).toBe(false));
});
