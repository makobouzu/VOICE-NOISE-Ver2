// Bundles the RNNoise AudioWorklet into /public/worklets and copies rnnoise.wasm.
// Runs automatically on `yarn dev` / `yarn build` (see package.json).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(resolve(root, "public/worklets"), { recursive: true });

await build({
  entryPoints: [resolve(root, "worklets/rnnoise-processor.ts")],
  outfile: resolve(root, "public/worklets/rnnoise-processor.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2020"],
  minify: true,
  legalComments: "eof",
  logLevel: "info",
});

// RNNoise WASM binary (≈112KB), fetched by the app and passed into the worklet
copyFileSync(
  resolve(root, "node_modules/@jitsi/rnnoise-wasm/dist/rnnoise.wasm"),
  resolve(root, "public/worklets/rnnoise.wasm"),
);
