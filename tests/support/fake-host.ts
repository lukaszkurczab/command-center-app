// Stands in for the Tauri host in integration tests: starts the runtime and relays stdio, so that it can be killed.
import { spawn } from "node:child_process";

const [command, ...args] = process.argv.slice(2) as [string, ...string[]];
const runtime = spawn(command, args, {
  detached: true, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, COMMAND_CENTER_HOST_PID: String(process.pid) },
});
process.stdin.pipe(runtime.stdin);
runtime.stdout.pipe(process.stdout);
runtime.on("exit", (code) => process.exit(code ?? 1));
