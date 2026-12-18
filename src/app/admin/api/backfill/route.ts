import { NextResponse, type NextRequest } from "next/server";
import { adminConfigured, backfillGeohash } from "@/lib/serverFirebase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /admin/api/backfill — adds `geohash` to older recordings so the map's area query finds them.
 * Protected like the other admin routes (Basic auth in src/proxy.ts + same-origin custom header).
 */
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (req.headers.get("x-vn-admin") !== "1" || (origin && new URL(origin).host !== req.headers.get("host"))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (!adminConfigured()) {
    return NextResponse.json({ error: "Server credentials missing: set FIREBASE_ADMIN_CLIENT_EMAIL and FIREBASE_ADMIN_PRIVATE_KEY" }, { status: 500 });
  }
  try {
    const r = await backfillGeohash();
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
