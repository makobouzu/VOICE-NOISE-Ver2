import { describe, expect, it } from "vitest";
import { AREA_RADIUS_M, needsRecenter } from "@/hooks/useRecordingsFeed";

describe("area feed follows the view", () => {
  const c = { lat: 35.6595, lng: 139.7005 };
  it("starts somewhere", () => expect(needsRecenter(null, c)).toBe(true));
  it("small pans keep the same query", () => expect(needsRecenter(c, { lat: c.lat + 0.005, lng: c.lng })).toBe(false));
  it("moving 40 % of the radius re-centres", () => {
    const far = { lat: c.lat + (AREA_RADIUS_M * 0.45) / 111_000, lng: c.lng };
    expect(needsRecenter(c, far)).toBe(true);
  });
});
