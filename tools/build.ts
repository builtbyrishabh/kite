import { copyFile, mkdir, rm } from "node:fs/promises";
import { build } from "esbuild";
import { build as vite } from "vite";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await Promise.all([
  build({
    entryPoints: ["src/desktop/main.ts"], outfile: "dist/main.mjs",
    minify: true, keepNames: true,
    platform: "node", format: "esm", target: "node24", external: ["electron"], bundle: true,
  }),
  build({
    entryPoints: ["src/desktop/preload.ts"], outfile: "dist/preload.cjs",
    platform: "node", format: "cjs", target: "node24", external: ["electron"], bundle: true,
  }),
  copyFile("assets/kite.png", "dist/kite.png"),
  vite({
    configFile: false,
    root: "src/renderer", base: "./", publicDir: false,
    build: { outDir: "../../dist/renderer", emptyOutDir: true, target: "chrome140" },
  }),
]);
