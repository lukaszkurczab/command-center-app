// Bundles the runtime into one file and injects it into a copy of the current Node binary (SEA).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: "inherit" });

if (process.platform !== "darwin") throw new Error("Command Center is built on macOS only");
const wanted = readFileSync(join(root, ".nvmrc"), "utf8").trim();
if (process.versions.node !== wanted) throw new Error(`Build with Node ${wanted} (current: ${process.versions.node}); run "nvm use"`);
// Homebrew's Node links libraries from /opt/homebrew, which other Macs do not have.
if (execFileSync("otool", ["-L", process.execPath], { encoding: "utf8" }).split("\n").slice(1).some((l) => /\/(opt\/homebrew|usr\/local)\//.test(l))) {
  throw new Error(`${process.execPath} is not a self-contained Node build; use the one from nodejs.org or nvm`);
}

const dist = join(root, "apps/runtime/dist");
mkdirSync(dist, { recursive: true });
const bundle = join(dist, "runtime.cjs");
const blob = join(dist, "sea.blob");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
await build({
  entryPoints: [join(root, "apps/runtime/src/main.ts")],
  outfile: bundle,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  // The Agent SDK is an ES module that calls createRequire(import.meta.url) while loading; in a CJS bundle that is undefined.
  define: { __APP_VERSION__: JSON.stringify(version), "import.meta.url": "__importMetaUrl" },
  banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(process.execPath).href;' },
  logLevel: "warning",
});

const config = join(dist, "sea-config.json");
writeFileSync(
  config,
  JSON.stringify({
    main: bundle,
    output: blob,
    disableExperimentalSEAWarning: true,
    execArgv: ["--disable-warning=ExperimentalWarning"], // node:sqlite would print plain text to stderr
    execArgvExtension: "none", // ignore NODE_OPTIONS
  }),
);
run(process.execPath, ["--experimental-sea-config", config]);

const triple = process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
const binary = join(root, "apps/desktop/src-tauri/binaries", `cc-runtime-${triple}`);
mkdirSync(dirname(binary), { recursive: true });
rmSync(binary, { force: true });
copyFileSync(process.execPath, binary);
chmodSync(binary, 0o755);
run("codesign", ["--remove-signature", binary]);
run(join(root, "node_modules/.bin/postject"), [
  binary, "NODE_SEA_BLOB", blob,
  "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  "--macho-segment-name", "NODE_SEA",
]);
// Ad-hoc signature for tests; the Tauri bundler signs the copy inside the app again.
run("codesign", ["--sign", "-", "--options", "runtime", "--entitlements", join(root, "apps/desktop/src-tauri/entitlements.plist"), binary]);
console.log(`Built ${binary}`);

// The calendar helper (ADR-044): EventKit has no Node interface.
const calendar = join(root, "apps/desktop/src-tauri/binaries", `cc-calendar-${triple}`);
run("swiftc", ["-O", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.5`, join(root, "apps/desktop/calendar-helper/main.swift"), "-o", calendar]);
run("codesign", ["--sign", "-", "--options", "runtime", "--entitlements", join(root, "apps/desktop/src-tauri/entitlements.plist"), calendar]);
console.log(`Built ${calendar}`);
