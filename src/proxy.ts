import { NextResponse, type NextRequest } from "next/server";

/**
 * Basic authentication for /admin.
 *
 * Credentials come from server-only env vars (never sent to the browser):
 *   ADMIN_BASIC_USER, ADMIN_BASIC_PASSWORD
 * If either is missing, /admin is closed entirely (fail safe).
 *
 * Covers the page and its API (/admin/api/*). The API hides/shows recordings with a
 * server-side service account; browsers themselves cannot (security rules deny it).
 */
export function proxy(request: NextRequest) {
  const user = process.env.ADMIN_BASIC_USER ?? "";
  const pass = process.env.ADMIN_BASIC_PASSWORD ?? "";
  if (!user || !pass) {
    return new NextResponse("Admin is disabled: set ADMIN_BASIC_USER and ADMIN_BASIC_PASSWORD.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const header = request.headers.get("authorization") ?? "";
  if (header.startsWith("Basic ")) {
    let decoded = "";
    try {
      decoded = atob(header.slice(6).trim());
    } catch {
      decoded = "";
    }
    const i = decoded.indexOf(":");
    if (i >= 0 && safeEqual(decoded.slice(0, i), user) && safeEqual(decoded.slice(i + 1), pass)) {
      const res = NextResponse.next();
      res.headers.set("Cache-Control", "no-store");
      res.headers.set("X-Robots-Tag", "noindex, nofollow");
      return res;
    }
  }

  return new NextResponse("Authentication required.", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="VOICE | NOISE admin", charset="UTF-8"',
      "Cache-Control": "no-store",
    },
  });
}

/** constant-time string comparison (avoids leaking length/prefix via timing) */
function safeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let k = 0; k < n; k++) diff |= (x[k] ?? 0) ^ (y[k] ?? 0);
  return diff === 0;
}

export const config = {
  matcher: ["/admin", "/admin/:path*"],
};
