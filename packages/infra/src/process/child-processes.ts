import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { AppError, type Clock, errorMessage, type IdGenerator } from "@command-center/core";
import type { Logger } from "../logger.ts";
import type { Database } from "../sqlite/database.ts";
import { findProcess, signalGroup } from "./process-table.ts";
import type { Watchdog } from "./watchdog.ts";

export interface SpawnOptions {
  /** Shown in logs. Arguments are never logged or stored, they may contain private text. */
  label: string;
  command: string;
  args: readonly string[];
  cwd?: string;
  /** Complete environment of the child: nothing is inherited (blueprint 9.5). */
  env: Record<string, string>;
  /** Called before the first await. Output of a short-lived child is lost when nobody listens by then. */
  onStarted?: (child: ChildProcess) => void;
}

/**
 * The only way to start a process. Every child leads its own process group, and that group is known to
 * three independent cleaners: the watchdog (host died), the host (runtime died or hangs) and the
 * registry in SQLite (both died; the next start reaps).
 */
export class ChildProcesses {
  readonly #db: Database;
  readonly #instanceId: string;
  readonly #watchdog: Watchdog;
  readonly #notifyHost: (event: "started" | "ended", pgid: number) => void;
  readonly #clock: Clock;
  readonly #ids: IdGenerator;
  readonly #logger: Logger;
  readonly #running = new Map<number, ChildProcess>();
  #closed = false;

  constructor(options: {
    db: Database;
    instanceId: string;
    watchdog: Watchdog;
    notifyHost: (event: "started" | "ended", pgid: number) => void;
    clock: Clock;
    ids: IdGenerator;
    logger: Logger;
  }) {
    this.#db = options.db;
    this.#instanceId = options.instanceId;
    this.#watchdog = options.watchdog;
    this.#notifyHost = options.notifyHost;
    this.#clock = options.clock;
    this.#ids = options.ids;
    this.#logger = options.logger;
  }

  get count(): number {
    return this.#running.size;
  }

  async spawn(options: SpawnOptions): Promise<ChildProcess> {
    const launched = this.#launch(options);
    if (launched.pid === undefined) {
      const error = await new Promise((resolve) => launched.child.once("error", resolve));
      throw new AppError("INTERNAL", `Cannot start ${options.label}: ${errorMessage(error)}`, {}, { cause: error });
    }
    await launched.timed;
    return launched.child;
  }

  /** For callers that need the process at once, such as the Claude SDK: it spawns through this. Registration is the same. */
  start(options: SpawnOptions): ChildProcess {
    const launched = this.#launch(options);
    if (launched.pid === undefined) throw new AppError("INTERNAL", `Cannot start ${options.label}`);
    launched.timed.catch(() => {}); // the start time only improves the next start's cleanup
    return launched.child;
  }

  #launch(options: SpawnOptions): { child: ChildProcess; pid: number | undefined; timed: Promise<void> } {
    if (this.#closed) throw new AppError("SHUTTING_DOWN", "Runtime is shutting down");
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true, // setsid: pgid === pid
      stdio: ["pipe", "pipe", "pipe"],
    });
    const { pid } = child;
    if (pid === undefined) return { child, pid, timed: Promise.resolve() };
    child.on("error", (error) => this.#logger.warn("child process error", { label: options.label, pid, error }));

    options.onStarted?.(child);

    // Register before the first await: from here on a crash of the runtime must not lose the child.
    const id = this.#ids.next();
    this.#running.set(pid, child);
    this.#watchdog.add(pid);
    this.#notifyHost("started", pid);
    child.once("exit", (code, signal) => this.#ended(id, pid, options.label, code, signal));
    try {
      this.#db.run(
        "INSERT INTO child_processes (id, instance_id, label, pid, spawned_at) VALUES (?, ?, ?, ?, ?)",
        id, this.#instanceId, options.label, pid, this.#clock.now(),
      );
    } catch (error) {
      signalGroup(pid, "SIGKILL"); // an unregistered child could outlive us unnoticed
      throw error;
    }
    this.#logger.info("child process started", { label: options.label, pid });

    const timed = findProcess(pid).then((info) => {
      if (info && this.#running.has(pid)) {
        this.#db.run("UPDATE child_processes SET process_started_at = ? WHERE id = ?", info.startedAt, id);
      }
    });
    return { child, pid, timed };
  }

  /** For a process that is about to die: synchronous, and nothing is recorded. */
  killAll(): void {
    this.#closed = true;
    for (const pid of this.#running.keys()) signalGroup(pid, "SIGKILL");
  }

  /** Ends every group. SIGKILL follows after `graceMs`, so children cannot hold up the shutdown. */
  async stopAll(graceMs: number): Promise<void> {
    this.#closed = true;
    const pids = [...this.#running.keys()];
    if (pids.length === 0) return;
    if (graceMs > 0) {
      for (const pid of pids) signalGroup(pid, "SIGTERM");
      const deadline = Date.now() + graceMs;
      while (this.#running.size > 0 && Date.now() < deadline) await sleep(20);
    }
    for (const pid of pids) signalGroup(pid, "SIGKILL");
    const deadline = Date.now() + 1_000;
    while (this.#running.size > 0 && Date.now() < deadline) await sleep(10);
  }

  #ended(id: string, pid: number, label: string, code: number | null, signal: NodeJS.Signals | null): void {
    signalGroup(pid, "SIGKILL"); // descendants that outlived the leader
    this.#running.delete(pid);
    this.#watchdog.remove(pid);
    this.#notifyHost("ended", pid);
    this.#db.run("UPDATE child_processes SET ended_at = ?, outcome = 'exited' WHERE id = ?", this.#clock.now(), id);
    this.#logger.info("child process ended", { label, pid, code, signal });
  }
}
