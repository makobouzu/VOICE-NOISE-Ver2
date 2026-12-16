import type { NextConfig } from "next";

/**
 * iframe embedding
 * EMBED_ALLOWED_ORIGINS: space-separated origins allowed to embed this site,
 *   e.g. "https://your-portfolio.com https://www.your-portfolio.com"
 *   Unset = any site may embed it.
 * The parent page must also grant the features on the <iframe> tag:
 *   allow="microphone; geolocation; autoplay; fullscreen"
 */
const origins = (process.env.EMBED_ALLOWED_ORIGINS ?? "").split(/[\s,]+/).filter(Boolean);
const frameAncestors = origins.length ? `'self' ${origins.join(" ")}` : "*";
const allowList = origins.length ? `(self ${origins.map((o) => `"${o}"`).join(" ")})` : "*";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false, // hide the Next.js badge (bottom-left) during `yarn dev`
  transpilePackages: ["3d-tiles-renderer"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${frameAncestors}` },
          {
            key: "Permissions-Policy",
            value: `microphone=${allowList}, geolocation=${allowList}, autoplay=${allowList}, screen-wake-lock=${allowList}, fullscreen=${allowList}`,
          },
        ],
      },
      {
        source: "/worklets/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
