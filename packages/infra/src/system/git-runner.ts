import type { ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { AppError } from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";

/** Settings of the repository must not start programs, and reading must not wait for index locks. */
const safeOptions = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", "--no-optional-locks"];
const env = { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", HOME: homedir(), LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" };

export interface GitResult {
  stdout: string;
  /** The output was longer than `maxBytes`; the rest was dropped and git was stopped. */
  truncated: boolean;
}

/** Runs git through `ChildProcesses`, so a crash of the runtime cannot leave it behind. */
export class GitRunner {
  readonly #children: ChildProcesses;
  constructor(children: ChildProcesses) {
    this.#children = children;
  }

  run(cwd: string, args: readonly string[], options: { maxBytes?: number; timeoutMs?: number; env?: Record<string, string> } = {}): Promise<GitResult> {
    const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    const timeoutMs = options.timeoutMs ?? 30_000;
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const chunks: Buffer[] = [];
        const errors: Buffer[] = [];
        let size = 0;
        let truncated = false;
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdin?.end();
        child.stderr?.on("data", (chunk: Buffer) => errors.length < 20 && errors.push(chunk));
        child.stdout?.on("data", (chunk: Buffer) => {
          if (truncated) return;
          size += chunk.length;
          if (size > maxBytes) {
            truncated = true;
            chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (size - maxBytes))));
            child.kill("SIGKILL");
          } else chunks.push(chunk);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0 || truncated) resolve({ stdout: Buffer.concat(chunks).toString("utf8"), truncated });
          else {
            const detail = Buffer.concat(errors).toString("utf8").trim().slice(0, 300);
            reject(new AppError("VALIDATION", `git ${args[0]} failed: ${detail || (code === null ? "stopped" : `exit code ${code}`)}`, { reason: "git_failed" }));
          }
        });
      };
      this.#children.spawn({ label: "git", command: "/usr/bin/git", args: [...safeOptions, ...args], cwd, env: { ...env, ...options.env }, onStarted }).catch(reject);
    });
  }
}
