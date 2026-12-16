import { NextResponse, type NextRequest } from "next/server";
import { adminConfigured, setRecordingHidden } from "@/lib/serverFirebase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /admin/api/visibility   { ids: string[], hidden: boolean }
 * Hides / shows recordings on the public site. Nothing is deleted.
 * Protected by Basic auth (src/proxy.ts matches /admin/:path*) + same-origin custom header (CSRF guard).
 */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (req.headers.get("x-vn-admin") !== "1" || (origin && new URL(origin).host !== req.headers.get("host"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (!adminConfigured()) {
    return NextResponse.json(
      { error: "Server credentials missing: set FIREBASE_ADMIN_CLIENT_EMAIL and FIREBASE_ADMIN_PRIVATE_KEY" },
      { status: 500 },
    );
  }
  let body: { ids?: unknown; hidden?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    /* handled below */
  }
  const { ids, hidden } = body;
  if (
    typeof hidden !== "boolean" ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 200 ||
    !ids.every((x) => typeof x === "string")
  ) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const updated: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of ids as string[]) {
    try {
      await setRecordingHidden(id, hidden);
      updated.push(id);
    } catch (e) {
      failed.push({ id, error: (e as Error).message });
    }
  }
  return NextResponse.json({ updated, failed }, { headers: { "Cache-Control": "no-store" } });
}
