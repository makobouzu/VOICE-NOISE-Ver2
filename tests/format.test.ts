import { describe, expect, it } from "vitest";
import { fmtTime, hhmm, stamp } from "@/lib/format";

describe("format", () => {
  it("fmtTime", () => {
    expect(fmtTime(0)).toBe("00:00");
    expect(fmtTime(187.9)).toBe("03:07");
  });
  it("stamp and hhmm use local time", () => {
    const d = new Date(2026, 11, 18, 9, 5);
    expect(stamp(d)).toBe("20261218_0905");
    expect(hhmm(d.getTime())).toBe("09:05");
  });
});
