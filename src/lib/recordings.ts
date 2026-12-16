import {
  addDoc,
  collection,
  type DocumentData,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import type { Mode } from "./config";
import { ensureUser, fb, firebaseEnabled } from "./firebase";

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

export interface NewRecording {
  mode: Mode;
  title: string;
  description: string;
  duration: number;
  path: PathPoint[];
  levels: number[];
  distance: number;
  blob: Blob;
  mimeType: string;
}

const COLLECTION = "recordings";

const extFor = (mime: string) =>
  mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "bin";

export async function saveRecording(r: NewRecording): Promise<string> {
  const user = await ensureUser();
  const { db, storage } = fb();
  const fileId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const audioPath = `recordings/${user.uid}/${fileId}.${extFor(r.mimeType)}`;
  const storageRef = ref(storage, audioPath);
  await uploadBytes(storageRef, r.blob, {
    contentType: r.mimeType.split(";")[0],
    cacheControl: "public, max-age=31536000",
  });
  const audioUrl = await getDownloadURL(storageRef);

  const docRef = await addDoc(collection(db, COLLECTION), {
    uid: user.uid,
    mode: r.mode,
    title: r.title.slice(0, 80),
    description: r.description.slice(0, 500),
    duration: Math.round(r.duration * 10) / 10,
    path: r.path.map((p) => ({
      lat: +p.lat.toFixed(7),
      lng: +p.lng.toFixed(7),
      t: Math.round(p.t),
      ...(p.acc !== undefined ? { acc: Math.round(p.acc) } : {}),
    })),
    levels: r.levels.map((v) => Math.round(v * 1000) / 1000),
    distance: Math.round(r.distance),
    audioUrl,
    audioPath,
    mimeType: r.mimeType,
    createdAt: serverTimestamp(),
  });
  return docRef.id;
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
