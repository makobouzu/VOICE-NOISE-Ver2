import {
  collection,
  doc,
  type DocumentData,
  endAt,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  startAt,
  Timestamp,
  writeBatch,
} from "firebase/firestore";
import { getDownloadURL, getMetadata, ref, uploadBytes } from "firebase/storage";
import { geohashForLocation, geohashQueryBounds } from "geofire-common";
import type { Mode } from "./config";
import { ensureUser, fb, firebaseEnabled } from "./firebase";
import type { StoredRecording } from "./localstore";
import { decide, type LimitState } from "./ratelimit";

export interface PathPoint {
  lat: number;
  lng: number;
  /** ms since recording start */
  t: number;
  /** GPS accuracy (m) */
  acc?: number;
}

export interface Recording {
  id: string;
  mode: Mode;
  title: string;
  description: string;
  createdAt: Date;
  /** seconds */
  duration: number;
  path: PathPoint[];
  /** RMS envelope, LEVEL_HZ samples/sec, 0..1 */
  levels: number[];
  audioUrl: string;
  audioPath: string;
  mimeType: string;
  distance: number;
  /** anonymous uid of the uploader */
  uid?: string;
  /** set from /admin: kept in the database but not shown on the public site */
  hidden?: boolean;
}

const COLLECTION = "recordings";
const LIMITS = "limits";

export const extFor = (mime: string) =>
  mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "bin";

/** thrown when the hourly posting limit is reached; `until` = when posting is possible again (ms) */
export class LimitError extends Error {
  constructor(public until: number) {
    super("LIMIT");
  }
}

/** this person's posting window (see ratelimit.ts), or null if they have never posted */
export async function fetchLimit(): Promise<LimitState | null> {
  if (!firebaseEnabled) return null;
  const user = await ensureUser();
  const snap = await getDoc(doc(fb().db, LIMITS, user.uid));
  if (!snap.exists()) return null;
  const v = snap.data();
  const ws = v.windowStart instanceof Timestamp ? v.windowStart.toMillis() : 0;
  return { windowStart: ws, count: Number(v.count ?? 0) };
}

/**
 * Upload one recording. Safe to call again after any failure: the file name and the document id
 * are the recording's own id, so a retry finishes what is missing and never makes a duplicate.
 */
export async function uploadRecording(r: StoredRecording): Promise<string> {
  const user = await ensureUser();
  const { db, storage } = fb();
  const recRef = doc(db, COLLECTION, r.id);
  if ((await getDoc(recRef)).exists()) return r.id; // done on an earlier try

  // the hourly limit: refuse early (the database rules refuse it too)
  const limRef = doc(db, LIMITS, user.uid);
  const limSnap = await getDoc(limRef);
  const lim: LimitState | null = limSnap.exists()
    ? {
        windowStart: limSnap.data().windowStart instanceof Timestamp ? limSnap.data().windowStart.toMillis() : 0,
        count: Number(limSnap.data().count ?? 0),
      }
    : null;
  const d = decide(lim, Date.now());
  if (!d.ok) throw new LimitError(d.until);

  // the audio file (skipped if an earlier try already uploaded it)
  const audioPath = `recordings/${user.uid}/${r.id}.${extFor(r.mimeType)}`;
  const storageRef = ref(storage, audioPath);
  let uploaded = false;
  try {
    await getMetadata(storageRef);
    uploaded = true;
  } catch {
    /* not there yet */
  }
  if (!uploaded) {
    await uploadBytes(storageRef, r.blob, {
      contentType: r.mimeType.split(";")[0],
      cacheControl: "public, max-age=31536000",
    });
  }
  const audioUrl = await getDownloadURL(storageRef);

  const start = r.path[0];
  const data = {
    uid: user.uid,
    mode: r.mode,
    title: (r.title.trim() || "UNTITLED").slice(0, 80),
    description: r.description.slice(0, 500),
    duration: Math.round(r.duration * 10) / 10,
    path: r.path.map((p) => ({
      lat: +p.lat.toFixed(7),
      lng: +p.lng.toFixed(7),
      t: Math.round(p.t),
      ...(p.acc !== undefined ? { acc: Math.round(p.acc) } : {}),
    })),
    levels: r.levels.map((v) => Math.round(v * 1000) / 1000),
    distance: Math.round(pathLen(r.path)),
    audioUrl,
    audioPath,
    mimeType: r.mimeType,
    geohash: geohashForLocation([start.lat, start.lng], 10),
    createdAt: serverTimestamp(),
  };
  // the recording and the count are written together: the rules accept neither alone
  const write = (reset: boolean) => {
    const b = writeBatch(db);
    b.set(recRef, data);
    b.set(limRef, {
      windowStart: reset || !lim ? serverTimestamp() : Timestamp.fromMillis(lim.windowStart),
      count: reset || !lim ? 1 : lim.count + 1,
      last: r.id,
    });
    return b.commit();
  };
  try {
    await write(d.reset);
  } catch (e) {
    // the device clock may disagree with the server about whether the hour is over: try the other way once
    if (lim && /permission/i.test(String((e as Error).message))) await write(!d.reset);
    else throw e;
  }
  return r.id;
}

function pathLen(path: PathPoint[]) {
  let m = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    m += 2 * 6371000 * Math.asin(Math.sqrt(h));
  }
  return m;
}

export function docToRecording(id: string, v: DocumentData): Recording | null {
  if (!Array.isArray(v.path) || v.path.length === 0) return null;
  return {
    id,
    mode: v.mode === "noise" ? "noise" : "voice",
    title: String(v.title ?? "UNTITLED"),
    description: String(v.description ?? ""),
    createdAt: v.createdAt instanceof Timestamp ? v.createdAt.toDate() : new Date(),
    duration: Number(v.duration ?? 0),
    path: v.path,
    levels: Array.isArray(v.levels) ? v.levels : [],
    audioUrl: String(v.audioUrl ?? ""),
    audioPath: String(v.audioPath ?? ""),
    mimeType: String(v.mimeType ?? ""),
    distance: Number(v.distance ?? 0),
    uid: v.uid ? String(v.uid) : undefined,
    hidden: v.hidden === true,
  };
}

/**
 * Live list, newest first. The public site passes includeHidden=false (default) so recordings
 * hidden from /admin never appear; /admin passes true to manage them.
 */
export function subscribeRecordings(
  cb: (list: Recording[]) => void,
  onError?: (e: Error) => void,
  max = 300,
  includeHidden = false,
) {
  if (!firebaseEnabled) {
    cb([]);
    return () => {};
  }
  const { db } = fb();
  const q = query(collection(db, COLLECTION), orderBy("createdAt", "desc"), limit(max));
  return onSnapshot(
    q,
    (snap) => {
      const list: Recording[] = [];
      snap.forEach((d) => {
        const r = docToRecording(d.id, d.data());
        if (r && (includeHidden || !r.hidden)) list.push(r);
      });
      cb(list);
    },
    (e) => onError?.(e),
  );
}

/**
 * Live recordings whose start lies within `radiusM` of `center` (geohash ranges), for the map.
 * Older recordings without a geohash are not found here: /admin can add it (BACKFILL), and the
 * newest ones always come through subscribeRecordings as well.
 */
export function subscribeArea(
  center: { lat: number; lng: number },
  radiusM: number,
  cb: (list: Recording[]) => void,
  onError?: (e: Error) => void,
  perRange = 150,
) {
  if (!firebaseEnabled) {
    cb([]);
    return () => {};
  }
  const { db } = fb();
  const bounds = geohashQueryBounds([center.lat, center.lng], radiusM);
  const parts = new Map<number, Recording[]>();
  const emit = () => {
    const seen = new Map<string, Recording>();
    for (const list of parts.values()) for (const r of list) seen.set(r.id, r);
    cb([...seen.values()]);
  };
  const unsubs = bounds.map(([a, b], i) =>
    onSnapshot(
      query(collection(db, COLLECTION), orderBy("geohash"), startAt(a), endAt(b), limit(perRange)),
      (snap) => {
        const list: Recording[] = [];
        snap.forEach((d) => {
          const r = docToRecording(d.id, d.data());
          if (r && !r.hidden) list.push(r);
        });
        parts.set(i, list);
        emit();
      },
      (e) => onError?.(e),
    ),
  );
  return () => unsubs.forEach((u) => u());
}
