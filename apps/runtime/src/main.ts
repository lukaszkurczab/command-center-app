import { parseArgs } from "node:util";
import { errorMessage } from "@command-center/core";
import { createLogger, type LogLevel, runnerMain } from "@command-center/infra";
import { Runtime } from "./runtime.ts";

// The same binary runs a solution of Learn in a process of its own (ADR-068).
if (process.argv.includes("--learning-runner")) void runnerMain().then(() => process.exit(0), () => process.exit(1));
else start();

function start(): void {
  const { values } = parseArgs({ options: { "data-dir": { type: "string" } } });
  const dataDir = values["data-dir"];
  if (!dataDir) {
    process.stderr.write("Usage: cc-runtime --data-dir <directory>\n");
    process.exit(64);
  }

  const levels: readonly string[] = ["debug", "info", "warn", "error"];
  const level = process.env["COMMAND_CENTER_LOG_LEVEL"] ?? "info";
  const logger = createLogger((line) => process.stderr.write(line), levels.includes(level) ? (level as LogLevel) : "info", {
    component: "runtime",
    pid: process.pid,
  });

  // The host passes its PID, because it may already be dead when this line runs.
  const hostPid = Number(process.env["COMMAND_CENTER_HOST_PID"] ?? process.ppid);
  const runtime = new Runtime({ dataDir, hostPid, logger });

  // The host reads stderr. Once it is gone, a log line fails with EPIPE; unhandled, that would end the
  // runtime in the middle of its cleanup. There is nobody left to read the line, so it is dropped.
  process.stderr.on("error", () => {});

  process.on("uncaughtException", (error) => {
    logger.error("uncaught exception", { error });
    runtime.crash();
  });
  process.on("SIGTERM", () => void runtime.shutdown("SIGTERM"));
  process.on("SIGINT", () => void runtime.shutdown("SIGINT"));

  runtime.start().catch((error: unknown) => {
    logger.error("runtime failed to start", { error });
    runtime.fatal(error, errorMessage(error));
  });
}
