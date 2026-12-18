import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { _resetForTests, listOutbox, type StoredRecording } from "@/lib/localstore";
import { backoff, Outbox } from "@/lib/outbox";
import { LimitError } from "@/lib/recordings";

const rec = (id: string, createdAt = 1): StoredRecording => ({
  id, mode: "noise", title: id, description: "", duration: 3, path: [{ lat: 35, lng: 139, t: 0 }], levels: [0.1],
  blob: new Blob(["x"], { type: "audio/mp4" }), mimeType: "audio/mp4", createdAt,
});

beforeEach(async () => {
  // a fresh database for every test
  await _resetForTests();
  await new Promise<void>((r) => {
    const q = indexedDB.deleteDatabase("voice-noise");
    q.onsuccess = q.onerror = q.onblocked = () => r();
  });
});

describe("outbox: nothing saved is lost", () => {
  it("uploads straight away and leaves nothing behind", async () => {
    const up = vi.fn(async (r: StoredRecording) => r.id);
    const ob = new Outbox(up);
    expect(await ob.add(rec("a"))).toBe("uploaded");
    expect(up).toHaveBeenCalledOnce();
    expect(await listOutbox()).toHaveLength(0);
  });

  it("keeps a failed upload on the device and retries it later", async () => {
    let now = 1_000_000;
    let online = false;
    const up = vi.fn(async (r: StoredRecording) => {
      if (!online) throw new Error("network");
      return r.id;
    });
    const ob = new Outbox(up, () => now);
    expect(await ob.add(rec("b"))).toBe("queued");
    const [item] = await listOutbox();
    expect(item.attempts).toBe(1);
    expect(item.notBefore).toBe(now + backoff(1));
    // too early: not retried
    expect(await ob.flush()).toBe(0);
    // back online and the wait is over
    online = true;
    now += backoff(1) + 1;
    expect(await ob.flush()).toBe(1);
    expect(await listOutbox()).toHaveLength(0);
  });

  it("waits for the hourly limit to end, then sends", async () => {
    let now = 5_000_000;
    let until = now + 30 * 60_000;
    const up = vi.fn(async (r: StoredRecording) => {
      if (now < until) throw new LimitError(until);
      return r.id;
    });
    const ob = new Outbox(up, () => now);
    expect(await ob.add(rec("c"))).toBe("limited");
    expect((await ob.status()).limitedUntil).toBe(until + 2000);
    now = until + 2001;
    expect(await ob.flush()).toBe(1);
  });

  it("sends older recordings first and stops at the limit", async () => {
    const order: string[] = [];
    let n = 0;
    const up = vi.fn(async (r: StoredRecording) => {
      if (++n > 2) throw new LimitError(Date.now() + 60_000);
      order.push(r.id);
      return r.id;
    });
    const ob = new Outbox(up);
    // put three without sending, then flush once
    const { putOutbox } = await import("@/lib/localstore");
    await putOutbox({ ...rec("late", 3), attempts: 0 });
    await putOutbox({ ...rec("early", 1), attempts: 0 });
    await putOutbox({ ...rec("mid", 2), attempts: 0 });
    await ob.flush();
    expect(order).toEqual(["early", "mid"]);
    expect((await listOutbox()).map((i) => i.id)).toEqual(["late"]);
    expect(up).toHaveBeenCalledTimes(3);
  });

  it("backoff grows and is capped at 10 minutes", () => {
    expect(backoff(1)).toBe(15_000);
    expect(backoff(2)).toBe(30_000);
    expect(backoff(20)).toBe(600_000);
  });
});
