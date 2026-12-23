import { Worker } from "node:worker_threads";

export interface Watchdog {
  add(pgid: number): void;
  remove(pgid: number): void;
}

/**
 * Plain JavaScript in a string, because the runtime ships as one file inside a SEA binary.
 * Runs in its own thread, so it works while the main event loop is blocked. After the host dies it kills
 * the children at once and gives the runtime one more tick to close the database by itself.
 */
const source = `
const { parentPort, workerData } = require("node:worker_threads");
const groups = new Set();
let hostGone = false;
const kill = (target) => { try { process.kill(target, "SIGKILL"); } catch {} };
parentPort.on("message", ([operation, pgid]) => groups[operation](pgid));
setInterval(() => {
  if (process.ppid === workerData.hostPid) return;
  for (const pgid of groups) kill(-pgid);
  if (hostGone) kill(process.pid);
  hostGone = true;
}, workerData.intervalMs);
`;

export function startWatchdog(hostPid: number, intervalMs = 500): Watchdog {
  const worker = new Worker(source, { eval: true, workerData: { hostPid, intervalMs } });
  worker.unref();
  return {
    add: (pgid) => worker.postMessage(["add", pgid]),
    remove: (pgid) => worker.postMessage(["delete", pgid]),
  };
}
