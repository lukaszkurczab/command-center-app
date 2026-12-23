import { appendFileSync, readFileSync } from "node:fs";
import { errorMessage } from "@command-center/core";
import type { ChildProcesses, Logger } from "@command-center/infra";
import type { RpcServer } from "./rpc-server.ts";

/**
 * Test-only methods, installed when COMMAND_CENTER_TEST_HOOKS=1. The packaged app has no port and no
 * stdin to talk to, so e2e tests also pass a script of calls in COMMAND_CENTER_TEST_SCRIPT;
 * results are appended to `<script>.out`.
 */
export async function installTestHooks(server: RpcServer, children: () => ChildProcesses, logger: Logger): Promise<void> {
  logger.warn("test hooks enabled");
  server.extraHandlers.set("test.spawnChild", async () => {
    // The shell leads the group and `sleep` is its child: both must disappear.
    const child = await children().spawn({
      label: "test", command: "/bin/sh", args: ["-c", "trap '' TERM; /bin/sleep 600 & echo $!; wait"], env: {},
    });
    const grandchild = await new Promise<number>((resolve) => child.stdout?.once("data", (d) => resolve(Number(String(d)))));
    return { pid: child.pid, grandchild };
  });
  server.extraHandlers.set("test.block", (params) => {
    const { ms } = params as { ms: number };
    const end = Date.now() + ms;
    while (Date.now() < end);
    return {};
  });

  const script = process.env["COMMAND_CENTER_TEST_SCRIPT"];
  if (!script) return;
  const calls = JSON.parse(readFileSync(script, "utf8")) as { method: string; params?: unknown }[];
  const run = async () => {
    for (const { method, params } of calls) {
      const record = (outcome: object) =>
        appendFileSync(`${script}.out`, JSON.stringify({ method, runtimePid: process.pid, hostPid: process.ppid, ...outcome }) + "\n");
      if (method === "test.block") record({ result: "blocking" }); // nothing can be reported afterwards
      await server.call(method, params ?? {}).then((result) => record({ result }), (error) => record({ error: errorMessage(error) }));
    }
  };
  setImmediate(() => void run());
}
