import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const pkg = JSON.parse(await readFile("package.json", "utf8"));
const { name, productName, version, description, license } = pkg;
// Playwright needs --inspect to drive a packaged app. CI turns that fuse off and signs again before it ships the build.
const inspectable = process.argv.includes("--inspectable");
const binaries: Record<string, string> = { darwin: "Electron.app", win32: "electron.exe" };
// Stage only compiled assets. Never package a checkout or a user's local configuration.
await writeFile("dist/package.json", JSON.stringify({ name, productName, version, description, license, main: "main.mjs" }));
await copyFile("LICENSE", "dist/LICENSE");
const paths = await packager({
  dir: "dist", name: "Kite", out: "release", overwrite: true,
  appBundleId: "com.builtbyrishabh.kite", appCategoryType: "public.app-category.productivity",
  electronVersion: pkg.devDependencies.electron, asar: true, prune: false,
  // Changing a fuse breaks the signature, so this runs before the packager signs.
  afterExtract: [async ({ buildPath, platform }) => {
    await flipFuses(join(buildPath, binaries[platform] ?? "electron"), {
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: inspectable,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    });
  }],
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
