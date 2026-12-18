#!/usr/bin/env node
/**
 * Browser smoke test of the real UI, on a phone-sized screen, with a fake mic and fake GPS.
 *
 *   yarn build && yarn start            # in one terminal (demo data via ?demo=1)
 *   yarn e2e                            # in another
 *
 * BASE_URL (default http://localhost:3000) and CHROME_PATH (path to Chrome / Chromium) can be set.
 * Checks: loading gate → ENTER, mode switch, recording, stop-on-screen-lock with an on-device copy,
 * restore after reload, discard, menu (battery saver, sensitivity), opening and playing a recording,
 * and that no page error happened along the way.
 */
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

const BASE = process.env.BASE_URL || "http://localhost:3000";
const CHROME =
  process.env.CHROME_PATH ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ].find((p) => existsSync(p));
if (!CHROME) {
  console.error("Chrome not found: set CHROME_PATH");
  process.exit(2);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  permissions: ["microphone", "geolocation"],
  geolocation: { latitude: 35.6595, longitude: 139.7005 },
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

const setVisibility = (v) =>
  page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", { get: () => v, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, v);
const draft = () =>
  page.evaluate(
    () =>
      new Promise((r) => {
        const q = indexedDB.open("voice-noise");
        q.onsuccess = () => {
          const t = q.result.transaction("drafts").objectStore("drafts").get("current");
          t.onsuccess = () => r(t.result ? { seconds: t.result.duration, bytes: t.result.blob.size } : null);
        };
        q.onerror = () => r(null);
      }),
  );
const toast = async () => ((await page.locator(".toast").count()) ? page.locator(".toast").innerText() : "");

try {
  await page.goto(`${BASE}/?demo=1`);
  await page.waitForSelector(".enter.ready", { timeout: 90_000 });
  check("loading gate opens", true);
  await page.tap(".enter");
  await page.waitForTimeout(2000);

  await page.tap(".modeSwitch .noise");
  await page.waitForTimeout(800);
  check("mode switch", (await page.locator(".modeSwitch .noise.on").count()) === 1);

  await page.tap(".recBtn");
  await page.waitForTimeout(5000);
  check("recording runs", (await page.locator(".dock.recording").count()) === 1);
  await setVisibility("hidden");
  await page.waitForTimeout(1500);
  await setVisibility("visible");
  await page.waitForTimeout(800);
  check("screen lock stops the recording cleanly", (await page.locator(".modal .dialog").count()) === 1, await toast());
  const d = await draft();
  check("an on-device copy exists", !!d && d.bytes > 1000, JSON.stringify(d));

  await page.reload();
  await page.waitForSelector(".enter.ready", { timeout: 90_000 });
  await page.tap(".enter");
  await page.waitForTimeout(2500);
  check("unsaved recording restored after reload", (await page.locator(".modal .dialog").count()) === 1, await toast());
  await page.locator(".dialog button", { hasText: "DISCARD" }).tap();
  await page.waitForTimeout(500);
  check("discard removes the on-device copy", (await draft()) === null);

  await page.tap("button[aria-label='Menu']");
  await page.waitForTimeout(600);
  await page.locator(".menuSaver button").tap();
  check("battery saver toggles", (await page.locator(".menuSaver button.on").count()) === 1);
  await page.locator(".menuSaver button").tap();
  await page.locator(".menuSens input").fill("3");
  check("sensitivity is remembered", (await page.evaluate(() => localStorage.getItem("vn-mic-trim"))) === "3");
  await page.locator(".menuSens input").fill("0");

  await page.locator(".sheet.list li button").first().tap();
  await page.waitForTimeout(1500);
  const player = (await page.locator(".dockPlayer").count()) === 1;
  check("a recording opens in the dock player", player);
  if (player) {
    await page.tap(".dpPlay");
    await page.waitForTimeout(2500);
    check("it plays", (await page.locator(".dpPlay[aria-label='Pause']").count()) === 1);
    await page.tap(".dpClose");
  }

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (e) {
  check("run completed", false, String(e));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
