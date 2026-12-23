// Runs cargo even when ~/.cargo/bin is not on PATH, as in shells without rustup's profile.
import { spawnSync } from "node:child_process";
import { toolchainEnv } from "./toolchain.ts";

process.exit(spawnSync("cargo", process.argv.slice(2), { stdio: "inherit", env: toolchainEnv }).status ?? 1);
