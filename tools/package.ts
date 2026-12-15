import { packager } from "@electron/packager";
import { copyFile, readFile, writeFile } from "node:fs/promises";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const { name, productName, version, description, license } = pkg;
// Stage only compiled assets. Never package a checkout or a user's local configuration.
await writeFile("dist/package.json", JSON.stringify({ name, productName, version, description, license, main: "main.mjs" }));
await copyFile("LICENSE", "dist/LICENSE");
const paths = await packager({
  dir: "dist", name: "Kite", out: "release", overwrite: true,
  appBundleId: "com.builtbyrishabh.kite", appCategoryType: "public.app-category.productivity",
  electronVersion: pkg.devDependencies.electron, asar: true, prune: false,
  // A local identity needs no Apple account. Distribution builds need a Developer ID.
  osxSign: process.platform === "darwin" ? {
    identity: "-", identityValidation: false, preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    // Ad-hoc signatures have no shared team ID. Keep the runtime on and allow
    // Electron's bundled framework without requesting device permissions.
    optionsForFile: () => ({
      timestamp: "none", hardenedRuntime: true,
      entitlements: ["com.apple.security.cs.allow-jit", "com.apple.security.cs.disable-library-validation"],
    }),
  } : undefined,
  icon: process.platform === "darwin" ? "assets/kite.icns" : undefined,
});
console.log(paths.join("\n"));
