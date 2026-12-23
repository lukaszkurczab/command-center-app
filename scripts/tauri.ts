import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { toolchainEnv } from "./toolchain.ts";

const desktop = resolve(import.meta.dirname, "../apps/desktop");
const cli = join(desktop, "node_modules/.bin/tauri");
// An ad-hoc signature changes with every build, so macOS forgets the granted folder access and asks again.
// A development certificate, when this Mac has one, keeps the app's identity across builds.
const identities = spawnSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" }).stdout ?? "";
const identity = process.env.APPLE_SIGNING_IDENTITY ?? /"(Apple Development: [^"]+)"/.exec(identities)?.[1];
const env = identity ? { ...toolchainEnv, APPLE_SIGNING_IDENTITY: identity } : toolchainEnv;
process.exit(spawnSync(cli, process.argv.slice(2), { cwd: desktop, stdio: "inherit", env }).status ?? 1);
