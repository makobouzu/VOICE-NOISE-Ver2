import { describe, expect, it } from "vitest";
import { decide, LIMIT, remaining, WINDOW_MS } from "@/lib/ratelimit";

const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);

describe("posting limit (5 within an hour of the first post)", () => {
  it("first ever post opens a window", () => {
    expect(decide(null, T0)).toEqual({ ok: true, reset: true, count: 1, left: LIMIT - 1 });
  });
  it("counts up inside the window", () => {
    expect(decide({ windowStart: T0, count: 3 }, T0 + 10 * 60_000)).toEqual({ ok: true, reset: false, count: 4, left: 1 });
  });
  it("the 6th post inside the hour is refused until the window ends", () => {
    expect(decide({ windowStart: T0, count: 5 }, T0 + 59 * 60_000)).toEqual({ ok: false, until: T0 + WINDOW_MS });
  });
  it("after an hour a new window starts, whatever the count", () => {
    expect(decide({ windowStart: T0, count: 5 }, T0 + WINDOW_MS)).toEqual({ ok: true, reset: true, count: 1, left: LIMIT - 1 });
  });
  it("remaining() for the UI", () => {
    expect(remaining(null, T0)).toBe(5);
    expect(remaining({ windowStart: T0, count: 2 }, T0 + 1)).toBe(3);
    expect(remaining({ windowStart: T0, count: 5 }, T0 + 1)).toBe(0);
    expect(remaining({ windowStart: T0, count: 5 }, T0 + WINDOW_MS + 1)).toBe(5);
  });
});
