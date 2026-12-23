import type { ChildProcess } from "node:child_process";
import type { ChildProcesses } from "../process/child-processes.ts";

export const freeMemory = (output: string): number | null => {
  const found = /free percentage:\s*(\d+)%/.exec(output);
  return found ? Number(found[1]) : null;
};

/** How much memory macOS says is still free; null when it cannot be told. */
export function memoryPressure(children: ChildProcesses): Promise<number | null> {
  return new Promise((resolve) => {
    const onStarted = (child: ChildProcess) => {
      let out = "";
      child.stdin?.end();
      child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.once("close", () => resolve(freeMemory(out)));
    };
    children.spawn({ label: "memory", command: "/usr/bin/memory_pressure", args: ["-Q"], env: {}, onStarted }).catch(() => resolve(null));
  });
}
