/**
 * Promo screenshots (PC ×5, smartphone ×5) using the demo archive.
 *
 *   yarn build && yarn start            # or point BASE_URL at your deployed site
 *   node scripts/capture-screens.mjs    # → screenshots/pc-*.jpg, screenshots/sp-*.jpg
 *
 * Env:
 *   BASE_URL     default http://localhost:3000
 *   CHROME_PATH  path to Chrome (default: Playwright's "chrome" channel = your installed Google Chrome)
 *   LAT / LNG    location to shoot (default Shibuya). With a Cesium ion token the real city loads there.
 *   WAIT_CITY    ms to wait for buildings to stream in (default 9000)
 *
 * The microphone is a fake test tone, and recordings are demo data (nothing is saved).
 */
import { chromium, devices } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const URL = `${BASE}/?demo=1&hires`;
const LAT = Number(process.env.LAT || 35.6598);
const LNG = Number(process.env.LNG || 139.7008);
const WAIT_CITY = Number(process.env.WAIT_CITY || 9000);
const OUT = "screenshots";
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--ignore-gpu-blocklist",
    ...(process.env.SWIFTSHADER ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []),
  ],
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => {
  await page.screenshot({ path: `${OUT}/${name}.jpg`, type: "jpeg", quality: 90 });
  console.log("  ✓", name);
};

async function open(contextOpts) {
  const ctx = await browser.newContext({
    ...contextOpts,
    permissions: ["microphone", "geolocation"],
    geolocation: { latitude: LAT, longitude: LNG, accuracy: 6 },
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.warn("pageerror:", e.message));
  await page.goto(URL, { waitUntil: "networkidle" }).catch(() => page.goto(URL));
  await sleep(2500);
  return { ctx, page };
}

const vn = (page, fn, arg) => page.evaluate(fn, arg);
const setView = (page, v) => vn(page, (v) => window.__vn.scene().setView(v.x, v.z, v.d, v.az, v.el), v);
const enter = async (page) => {
  await page.locator(".enter").click();
  await sleep(WAIT_CITY);
};
const mode = async (page, m) => {
  await page.locator(`button.modeBtn:has-text("${m}")`).click();
  await sleep(1500);
};
async function playRoute(page, id, at, view) {
  await vn(page, (id) => window.__vn.select(id), id);
  await sleep(800);
  await page.locator(".sheet .play").click();
  await sleep(600);
  const box = await page.locator(".sheet .waveform").boundingBox();
  await page.mouse.click(box.x + box.width * at, box.y + box.height / 2);
  await sleep(800);
  const b = await vn(page, (id) => window.__vn.scene().routeBounds(id), id);
  await setView(page, { x: b.x, z: b.z, d: Math.max(view.min, b.size * view.k), az: view.az, el: view.el });
  await sleep(2500);
}
async function walkRecording(page, ctx, steps = 8) {
  await page.locator("button.recBtn").click();
  for (let i = 1; i <= steps; i++) {
    await sleep(900);
    await ctx.setGeolocation({ latitude: LAT + i * 0.00012, longitude: LNG + Math.sin(i / 2) * 0.00012 + i * 0.00006, accuracy: 6 });
  }
  await sleep(1200);
}

/* ------------------------------------------------------------------ PC */
console.log("PC");
{
  const { ctx, page } = await open({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await shot(page, "pc-01-intro");
  await enter(page);
  await setView(page, { x: 0, z: 0, d: 1100, az: 205, el: 34 });
  await sleep(2500);
  await shot(page, "pc-02-voice-city");
  await mode(page, "noise");
  await setView(page, { x: 80, z: 60, d: 1500, az: 150, el: 27 });
  await sleep(2500);
  await shot(page, "pc-03-noise-city");
  await playRoute(page, "demo-1", 0.45, { min: 380, k: 1.6, az: 210, el: 38 });
  await shot(page, "pc-04-noise-playback");
  await page.locator(".sheet .close").click();
  await mode(page, "voice");
  await walkRecording(page, ctx);
  await setView(page, await vn(page, () => {
    const t = window.__vn.scene().getTarget();
    return { x: t.x, z: t.z, d: 760, az: 230, el: 58 };
  }));
  await sleep(2000);
  await shot(page, "pc-05-voice-recording");
  await ctx.close();
}

/* ---------------------------------------------------------- smartphone */
console.log("Smartphone");
{
  const { defaultBrowserType, ...iphone } = devices["iPhone 13"];
  void defaultBrowserType;
  // full-screen phone frame (no browser chrome): 390×844 @3x = 1170×2532
  const { ctx, page } = await open({ ...iphone, viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 } });
  await shot(page, "sp-01-intro");
  await enter(page);
  await mode(page, "noise");
  await setView(page, { x: 0, z: 0, d: 1150, az: 160, el: 32 });
  await sleep(2500);
  await shot(page, "sp-02-noise-city");
  await mode(page, "voice");
  await setView(page, { x: 0, z: 0, d: 1300, az: 220, el: 40 });
  await page.locator("button[aria-label='Archive list']").click();
  await sleep(2000);
  await shot(page, "sp-03-voice-archive");
  await page.locator(".sheet .close").click();
  await playRoute(page, "demo-0", 0.55, { min: 520, k: 2.2, az: 200, el: 45 });
  await shot(page, "sp-04-voice-playback");
  await page.locator(".sheet .close").click();
  await mode(page, "noise");
  await walkRecording(page, ctx);
  await setView(page, await vn(page, () => {
    const t = window.__vn.scene().getTarget();
    return { x: t.x, z: t.z, d: 620, az: 190, el: 42 };
  }));
  await sleep(2000);
  await shot(page, "sp-05-noise-recording");
  await ctx.close();
}

await browser.close();
console.log(`done → ${OUT}/`);
