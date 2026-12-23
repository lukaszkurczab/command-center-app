import type { ChildProcess } from "node:child_process";
import type { TestReport } from "@command-center/contracts";
import type { ChildProcesses } from "../process/child-processes.ts";
import type { Suite } from "./sandbox.ts";

const suiteMs = 5_000;
const maxBytes = 1024 * 1024;

/** Runs the tests in a short process of its own, so a solution that hangs or grows takes nothing else with it. */
export class SolutionRunner {
  readonly #children: ChildProcesses;
  readonly #command: readonly string[];
  readonly #limitMs: number;

  /** `command` starts a process that ends in `runnerMain`. */
  constructor(children: ChildProcesses, command: readonly string[], limitMs = suiteMs) {
    this.#children = children;
    this.#command = command;
    this.#limitMs = limitMs;
  }

  run(code: string, suite: Suite): Promise<TestReport> {
    const [command, ...args] = this.#command;
    const stopped = (outcome: TestReport["outcome"]): TestReport => ({ outcome, cases: [], output: "" });
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const out: Buffer[] = [];
        let size = 0;
        let killed: TestReport["outcome"] | null = null;
        const kill = (why: TestReport["outcome"]) => {
          killed = why;
          try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ }
        };
        // Starting the process and the interpreter is not the solution's time.
        const timer = setTimeout(() => kill("timeout"), this.#limitMs + 1_500);
        child.stdout?.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) kill("error");
          else out.push(chunk);
        });
        child.stderr?.resume();
        child.stdin?.on("error", () => {});
        child.stdin?.end(JSON.stringify({ code, suite }));
        child.once("close", () => {
          clearTimeout(timer);
          try {
            resolve(killed ? stopped(killed) : (JSON.parse(Buffer.concat(out).toString("utf8")) as TestReport));
          } catch {
            resolve(stopped("error"));
          }
        });
      };
      this.#children.spawn({ label: "runner", command: command!, args, env: {}, onStarted }).catch(reject);
    });
  }
}
