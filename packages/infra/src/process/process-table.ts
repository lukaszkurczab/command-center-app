import { execFile, execFileSync } from "node:child_process";

export interface ProcessInfo {
  pid: number;
  pgid: number;
  /** Unix ms, but `ps` reports whole seconds. */
  startedAt: number;
}

const args = ["-A", "-o", "pid=,pgid=,lstart="];
// Fixed locale and time zone: `lstart` is otherwise printed in the user's language and local time.
const env = { LC_ALL: "C", TZ: "UTC" };

function parse(output: string): ProcessInfo[] {
  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S.*\S)\s*$/.exec(line);
    if (!match) return [];
    const startedAt = Date.parse(`${match[3]} UTC`);
    return Number.isNaN(startedAt) ? [] : [{ pid: Number(match[1]), pgid: Number(match[2]), startedAt }];
  });
}

export function listProcesses(): ProcessInfo[] {
  return parse(execFileSync("/bin/ps", args, { env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
}

export function findProcess(pid: number): Promise<ProcessInfo | null> {
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-p", String(pid), "-o", "pid=,pgid=,lstart="], { env }, (error, stdout) => {
      resolve(error ? null : (parse(stdout)[0] ?? null)); // ps exits with 1 when the process is gone
    });
  });
}

/** Signals a whole process group. A group that no longer exists is not an error. */
export function signalGroup(pgid: number, signal: NodeJS.Signals): boolean {
  if (pgid <= 1) throw new Error(`Refusing to signal process group ${pgid}`); // -1 would mean "every process"
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ESRCH" || error.code === "EPERM")) return false;
    throw error;
  }
}
