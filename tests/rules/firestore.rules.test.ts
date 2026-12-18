/**
 * Firestore security rules: the hourly posting limit and the shape of a recording.
 * Runs against the emulator: `yarn test:rules` (firebase emulators:exec …).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, serverTimestamp, setDoc, Timestamp, writeBatch, type Firestore } from "firebase/firestore";

let env: RulesTestEnvironment;
const UID = "alice";

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-voice-noise",
    firestore: { rules: readFileSync(path.resolve(__dirname, "../../firebase/firestore.rules"), "utf8") },
  });
});
afterAll(() => env.cleanup());
beforeEach(() => env.clearFirestore());

const rec = (id: string, uid = UID) => ({
  uid, mode: "noise", title: "t", description: "", duration: 3, path: [{ lat: 35, lng: 139, t: 0 }], levels: [0.1],
  distance: 0, audioUrl: "https://x", audioPath: `recordings/${uid}/${id}.m4a`, mimeType: "audio/mp4", geohash: "xn76",
  createdAt: serverTimestamp(),
});

/** what the site does: the recording and the count in one batch */
async function post(db: Firestore, id: string, limit: { windowStart: unknown; count: number }) {
  const b = writeBatch(db);
  b.set(doc(db, "recordings", id), rec(id));
  b.set(doc(db, "limits", UID), { ...limit, last: id });
  return b.commit();
}
// the test library hands out the compat Firestore type; the modular API accepts it at runtime
const as = (uid: string) => env.authenticatedContext(uid).firestore() as unknown as Firestore;
const asAlice = () => as(UID);

describe("posting limit: 5 within an hour of the first post", () => {
  it("first post creates the window", async () => {
    await assertSucceeds(post(asAlice(), "r1", { windowStart: serverTimestamp(), count: 1 }));
  });

  it("five posts in the hour pass, the sixth is refused", async () => {
    const db = asAlice();
    await assertSucceeds(post(db, "r1", { windowStart: serverTimestamp(), count: 1 }));
    const ws = (await getDoc(doc(db, "limits", UID))).data()!.windowStart as Timestamp;
    for (let n = 2; n <= 5; n++) await assertSucceeds(post(db, `r${n}`, { windowStart: ws, count: n }));
    await assertFails(post(db, "r6", { windowStart: ws, count: 6 }));
    // and resetting the window early is refused too
    await assertFails(post(db, "r6", { windowStart: serverTimestamp(), count: 1 }));
  });

  it("after an hour a new window may start", async () => {
    // seed an old, full window (bypassing the rules)
    await env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore() as unknown as Firestore, "limits", UID), { windowStart: Timestamp.fromMillis(Date.now() - 61 * 60_000), count: 5, last: "old" });
    });
    await assertSucceeds(post(asAlice(), "r7", { windowStart: serverTimestamp(), count: 1 }));
  });

  it("a recording without updating the count is refused", async () => {
    const db = asAlice();
    await assertFails(setDoc(doc(db, "recordings", "solo"), rec("solo")));
  });

  it("the count can't be bumped without a new recording, or skipped", async () => {
    const db = asAlice();
    await assertSucceeds(post(db, "r1", { windowStart: serverTimestamp(), count: 1 }));
    const ws = (await getDoc(doc(db, "limits", UID))).data()!.windowStart as Timestamp;
    await assertFails(setDoc(doc(db, "limits", UID), { windowStart: ws, count: 2, last: "r1" }));
    await assertFails(post(db, "r2", { windowStart: ws, count: 3 }));
  });

  it("someone else's count can't be read or written", async () => {
    const bob = as("bob");
    await assertFails(getDoc(doc(bob, "limits", UID)));
    await assertFails(setDoc(doc(bob, "limits", UID), { windowStart: serverTimestamp(), count: 1, last: "x" }));
  });
});

describe("recording shape", () => {
  it("can't post as someone else or with a hidden flag", async () => {
    const db = asAlice();
    const b = writeBatch(db);
    b.set(doc(db, "recordings", "h1"), { ...rec("h1"), hidden: true });
    b.set(doc(db, "limits", UID), { windowStart: serverTimestamp(), count: 1, last: "h1" });
    await assertFails(b.commit());
    const b2 = writeBatch(db);
    b2.set(doc(db, "recordings", "h2"), rec("h2", "bob"));
    b2.set(doc(db, "limits", UID), { windowStart: serverTimestamp(), count: 1, last: "h2" });
    await assertFails(b2.commit());
  });
});
