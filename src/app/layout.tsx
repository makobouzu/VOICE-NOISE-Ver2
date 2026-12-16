import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { SITE_DESCRIPTION, SITE_TITLE } from "@/lib/copy";
import "./globals.css";

// Self-hosted (SIL Open Font License 1.1) so builds don't depend on fonts.googleapis.com.
// Display: Major Mono Display — monospaced geometric glyphs mixing upper/lower forms, reads like a signal readout.
const display = localFont({
  src: "./fonts/major-mono-display-latin-400-normal.woff2",
  weight: "400",
  variable: "--font-display",
  display: "swap",
});
// UI / data: JetBrains Mono — tight, legible numerals for coordinates and meters.
const mono = localFont({
  src: [
    { path: "./fonts/jetbrains-mono-latin-300-normal.woff2", weight: "300" },
    { path: "./fonts/jetbrains-mono-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/jetbrains-mono-latin-600-normal.woff2", weight: "600" },
  ],
  variable: "--font-mono",
  display: "swap",
});

const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");

// OGP / X card image: src/app/opengraph-image.jpg & twitter-image.jpg (Next.js file convention).
// metadataBase makes their URLs absolute, which X requires.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
    type: "website",
    siteName: SITE_TITLE,
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    ...(process.env.NEXT_PUBLIC_X_HANDLE ? { creator: process.env.NEXT_PUBLIC_X_HANDLE, site: process.env.NEXT_PUBLIC_X_HANDLE } : {}),
  },
  appleWebApp: { capable: true, title: SITE_TITLE, statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#000000",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${mono.variable}`}>
      <body suppressHydrationWarning>
        {/* pick VOICE or NOISE at random before first paint (no fixed default, no colour flash) */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){var m=Math.random()<0.5?'voice':'noise';document.body.dataset.mode=m;window.__vnMode=m;})();",
          }}
        />
        {children}
      </body>
    </html>
  );
}
