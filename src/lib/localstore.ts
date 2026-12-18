/**
 * On-device storage for recordings (IndexedDB), so nothing recorded is lost:
 *  - "drafts": the recording being reviewed (also written every few seconds while recording),
 *    restored on the next visit if the page was closed, locked or crashed before saving
 *  - "outbox": recordings the user chose to save, kept until the upload has gone through
 *
 * Blobs are stored as they are (IndexedDB keeps Blob values natively on every current browser).
 */
import type { Mode } from "./config";
import type { PathPoint } from "./recordings";

export interface StoredRecording {
  /** stable id: also the Storage file name and the Firestore document id, so a retry never duplicates */
  id: string;
  mode: Mode;
  title: string;
  description: string;
  duration: number;
  path: PathPoint[];
  levels: number[];
  blob: Blob;
  mimeType: string;
  /** ms since epoch */
  createdAt: number;
}

export interface OutboxItem extends StoredRecording {
  attempts: number;
  lastError?: string;
  /** don't retry before this time (ms since epoch), e.g. until the hourly limit resets */
  notBefore?: number;
}

const DB_NAME = "voice-noise";
const DB_VERSION = 1;
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("drafts")) d.createObjectStore("drafts");
      if (!d.objectStoreNames.contains("outbox")) d.createObjectStore("outbox", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbp = null;
      reject(req.error);
    };
  });
  return dbp;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/* ---------------------------------------------------------------- drafts */
const DRAFT_KEY = "current";

export const saveDraft = (r: StoredRecording) => run("drafts", "readwrite", (s) => s.put(r, DRAFT_KEY)).then(() => undefined);
export const loadDraft = () => run<StoredRecording | undefined>("drafts", "readonly", (s) => s.get(DRAFT_KEY));
export const clearDraft = () => run("drafts", "readwrite", (s) => s.delete(DRAFT_KEY)).then(() => undefined);

/* ---------------------------------------------------------------- outbox */
export const putOutbox = (item: OutboxItem) => run("outbox", "readwrite", (s) => s.put(item)).then(() => undefined);
export const listOutbox = () => run<OutboxItem[]>("outbox", "readonly", (s) => s.getAll());
export const removeOutbox = (id: string) => run("outbox", "readwrite", (s) => s.delete(id)).then(() => undefined);

/** a new stable id for a recording */
export const newRecordingId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** test hook: close and forget the cached connection, so the database can be deleted between tests */
export async function _resetForTests() {
  const p = dbp;
  dbp = null;
  if (p) (await p.catch(() => null))?.close();
}
