/**
 * Posting limit: at most LIMIT recordings per person within WINDOW_MS of their first one.
 * Once WINDOW_MS has passed since that first post, a new window starts.
 *
 * The same rule is enforced by firebase/firestore.rules (document limits/{uid}) and
 * firebase/storage.rules; this file is the client's copy, used to tell people in advance.
 */
export const LIMIT = 5;
export const WINDOW_MS = 60 * 60 * 1000;

export interface LimitState {
  /** ms since epoch, when the current window started */
  windowStart: number;
  /** posts in the current window */
  count: number;
}

export type LimitDecision =
  | { ok: true; reset: boolean; count: number; left: number }
  | { ok: false; until: number };

/** what posting one more recording at `now` would do */
export function decide(cur: LimitState | null, now: number): LimitDecision {
  if (!cur || now >= cur.windowStart + WINDOW_MS) return { ok: true, reset: true, count: 1, left: LIMIT - 1 };
  if (cur.count >= LIMIT) return { ok: false, until: cur.windowStart + WINDOW_MS };
  return { ok: true, reset: false, count: cur.count + 1, left: LIMIT - cur.count - 1 };
}

/** posts still possible right now */
export function remaining(cur: LimitState | null, now: number): number {
  if (!cur || now >= cur.windowStart + WINDOW_MS) return LIMIT;
  return Math.max(0, LIMIT - cur.count);
}
