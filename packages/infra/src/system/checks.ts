import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChildProcesses } from "../process/child-processes.ts";

export interface CheckResult { command: string; ok: boolean; tail: string }

/** The repository's own `check` script, or else `test`. Only these two names reach the shell. Null when it has neither. */
export function checkCommand(folder: string): string | null {
  let scripts: Record<string, unknown>;
  try {
    scripts = (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return null;
  }
  const script = ["check", "test"].find((name) => typeof scripts[name] === "string");
  if (!script) return null;
  const manager = existsSync(join(folder, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(folder, "yarn.lock")) ? "yarn" : "npm";
  return `${manager} run ${script}`;
}

export async function runCheck(children: ChildProcesses, folder: string, command = checkCommand(folder), timeoutMs = 10 * 60_000): Promise<CheckResult | null> {
  if (!command) return null;
  return new Promise((resolve, reject) => {
    const onStarted = (child: ChildProcess) => {
      let tail = "";
      const keep = (chunk: Buffer) => (tail = (tail + chunk.toString("utf8")).slice(-1_500));
      child.stdin?.end();
      child.stdout?.on("data", keep);
      child.stderr?.on("data", keep);
      // The whole group: a package manager starts its own children.
      const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } }, timeoutMs);
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ command, ok: code === 0, tail: tail.trim() });
      });
    };
    const script = `[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null; ${command}`;
    const env = { HOME: homedir(), PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", CI: "1", LANG: "en_US.UTF-8" };
    children.spawn({ label: "check", command: "/bin/zsh", args: ["-lc", script], cwd: folder, env, onStarted }).catch(reject);
  });
}
