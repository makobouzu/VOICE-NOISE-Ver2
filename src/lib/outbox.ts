/**
 * Saving that survives bad connections: every recording the user saves goes into the on-device
 * outbox first, then uploads. Anything that fails stays there and is retried — when the browser
 * comes back online, when the page becomes visible again, every 30 s, and on the next visit.
 * A recording held back by the hourly limit waits until the window ends.
 */
import { listOutbox, putOutbox, removeOutbox, type OutboxItem, type StoredRecording } from "./localstore";
import { LimitError } from "./recordings";

export type Uploader = (r: StoredRecording) => Promise<string>;

export interface OutboxStatus {
  pending: number;
  /** earliest time (ms) a limit-blocked item may go, if any */
  limitedUntil: number | null;
  lastError: string | null;
}

/** wait before retry n (1, 2, …): 15 s, 30 s, 60 s … capped at 10 min */
export const backoff = (attempts: number) => Math.min(10 * 60_000, 15_000 * 2 ** Math.max(0, attempts - 1));

export class Outbox {
  onChange?: (s: OutboxStatus) => void;
  onUploaded?: (id: string) => void;
  private busy = false;
  private timer = 0;
  private cleanup: (() => void) | null = null;

  constructor(
    private upload: Uploader,
    private now: () => number = () => Date.now(),
  ) {}

  /** keep a recording safe on the device, then try to send it right away */
  async add(r: StoredRecording): Promise<"uploaded" | "queued" | "limited"> {
    await putOutbox({ ...r, attempts: 0 });
    await this.flush();
    const left = await listOutbox();
    const mine = left.find((i) => i.id === r.id);
    if (!mine) return "uploaded";
    return mine.lastError === "LIMIT" ? "limited" : "queued";
  }

  /** try every item whose wait is over; returns how many went up */
  async flush(force = false): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    try {
      const items = await listOutbox();
      for (const item of items.sort((a, b) => a.createdAt - b.createdAt)) {
        if (!force && item.notBefore && item.notBefore > this.now()) continue;
        try {
          const id = await this.upload(item);
          await removeOutbox(item.id);
          sent++;
          this.onUploaded?.(id);
        } catch (e) {
          const next: OutboxItem = { ...item, attempts: item.attempts + 1 };
          if (e instanceof LimitError) {
            next.lastError = "LIMIT";
            next.notBefore = e.until + 2000;
          } else {
            next.lastError = (e as Error)?.message || String(e);
            next.notBefore = this.now() + backoff(next.attempts);
          }
          await putOutbox(next);
          // the hourly limit applies to everything after it too
          if (e instanceof LimitError) break;
        }
      }
    } finally {
      this.busy = false;
      await this.report();
    }
    return sent;
  }

  async status(): Promise<OutboxStatus> {
    const items = await listOutbox().catch(() => [] as OutboxItem[]);
    const lim = items.filter((i) => i.lastError === "LIMIT" && i.notBefore).map((i) => i.notBefore!);
    const err = items.find((i) => i.lastError && i.lastError !== "LIMIT")?.lastError ?? null;
    return { pending: items.length, limitedUntil: lim.length ? Math.min(...lim) : null, lastError: err };
  }

  private async report() {
    this.onChange?.(await this.status());
  }

  /** retry when it is likely to work: back online, page visible again, and every 30 s */
  start() {
    if (this.cleanup || typeof window === "undefined") return;
    const kick = () => void this.flush();
    const vis = () => document.visibilityState === "visible" && kick();
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", vis);
    this.timer = window.setInterval(kick, 30_000);
    this.cleanup = () => {
      window.removeEventListener("online", kick);
      document.removeEventListener("visibilitychange", vis);
      window.clearInterval(this.timer);
    };
    kick();
  }

  stop() {
    this.cleanup?.();
    this.cleanup = null;
  }
}
