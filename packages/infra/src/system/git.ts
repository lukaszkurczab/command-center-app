import type { ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import type { ChangedFile } from "@command-center/contracts";
import { AppError, type GitInspector } from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";

const maxFiles = 200;
const maxOutputBytes = 8 * 1024 * 1024;
const timeoutMs = 15_000;

/** Settings of the inspected repository must not start programs, and reading must not touch its index. */
const safeOptions = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--no-optional-locks"];
/** HOME gives git the owner's own settings, above all the global ignore file. PATH lets it find git-lfs. */
const env = { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", HOME: homedir(), LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" };

export class GitStatusInspector implements GitInspector {
  readonly #children: ChildProcesses;
  constructor(children: ChildProcesses) {
    this.#children = children;
  }

  /** `git status` instead of `git diff`, because a diff does not list new files that are not tracked yet. */
  async changedFiles(repositoryPath: string): Promise<{ files: ChangedFile[]; omitted: number }> {
    const output = await this.#run(repositoryPath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const files = parseStatus(output);
    return { files: files.slice(0, maxFiles), omitted: Math.max(0, files.length - maxFiles) };
  }

  #run(cwd: string, args: string[]): Promise<string> {
    const failed = (message: string) => new AppError("VALIDATION", `git status failed: ${message}`, { reason: "git_failed" });
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdin?.end();
        child.stderr?.resume();
        child.stdout?.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxOutputBytes) child.kill("SIGKILL");
          else chunks.push(chunk);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
          else reject(failed(code === null ? "stopped" : `exit code ${code}`));
        });
      };
      this.#children.spawn({ label: "git", command: "/usr/bin/git", args: [...safeOptions, ...args], cwd, env, onStarted }).catch(reject);
    });
  }
}

/** Format: `XY path`, entries end with NUL; a rename is followed by an extra entry with the old path. */
export function parseStatus(output: string): ChangedFile[] {
  const entries = output.split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (/[RC]/.test(code)) i++;
    const status = code.includes("R") ? "renamed" : code === "??" || /[AC]/.test(code) ? "added" : code.includes("D") ? "deleted" : "modified";
    files.push({ path, status });
  }
  return files;
}
