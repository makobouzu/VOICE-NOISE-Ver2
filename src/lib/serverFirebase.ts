import "server-only";
import { createSign } from "node:crypto";

/**
 * Minimal server-side Firestore access with a service account, via Google REST APIs
 * (no firebase-admin dependency). Used only by /admin/api/* route handlers.
 *
 * Env (server only — never prefix with NEXT_PUBLIC_):
 *   FIREBASE_ADMIN_CLIENT_EMAIL   client_email from the service account JSON
 *   FIREBASE_ADMIN_PRIVATE_KEY    private_key from the JSON (keep the \n escapes as-is)
 * Project comes from NEXT_PUBLIC_FIREBASE_PROJECT_ID.
 */
const SCOPES = ["https://www.googleapis.com/auth/datastore"];

let cached: { token: string; exp: number } | null = null;

const b64url = (buf: Buffer | string) =>
  Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

export function adminConfigured() {
  return Boolean(
    process.env.FIREBASE_ADMIN_CLIENT_EMAIL &&
      process.env.FIREBASE_ADMIN_PRIVATE_KEY &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  );
}

async function accessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const email = process.env.FIREBASE_ADMIN_CLIENT_EMAIL!;
  const key = process.env.FIREBASE_ADMIN_PRIVATE_KEY!.replace(/\\n/g, "\n");
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: email, scope: SCOPES.join(" "), aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const assertion = `${header}.${claims}.${b64url(signer.sign(key))}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new Error(`token error ${res.status}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: json.access_token, exp: now + json.expires_in };
  return json.access_token;
}

const docUrl = (id: string) =>
  `https://firestore.googleapis.com/v1/projects/${process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID}/databases/(default)/documents/recordings/${encodeURIComponent(id)}`;

/**
 * Show / hide one recording on the public site (soft hide).
 * Only the `hidden` / `hiddenAt` fields change — the document and audio file are kept.
 */
export async function setRecordingHidden(id: string, hidden: boolean): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error("invalid id");
  const token = await accessToken();
  const url =
    `${docUrl(id)}?updateMask.fieldPaths=hidden&updateMask.fieldPaths=hiddenAt&currentDocument.exists=true`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        hidden: { booleanValue: hidden },
        hiddenAt: hidden ? { timestampValue: new Date().toISOString() } : { nullValue: null },
      },
    }),
  });
  if (!res.ok) throw new Error(`update failed ${res.status}`);
}
