import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { killQuietly, waitFor, waitForExit } from "../support/processes.ts";
import { dataDir, repo, start } from "../support/runtime.ts";

test("speaks JSON-RPC and reports errors with stable codes", async (t) => {
  const r = await start(t, dataDir(t));
  assert.equal(r.status.state, "ready");
  assert.equal(r.status.previousShutdown, "first_start");
  assert.ok((await r.call("runtime.ping")).now > 0);
  assert.equal((await r.request("nope")).error.code, -32601);
  assert.equal((await r.request("repositories.connect", { path: 1 })).error.code, -32602);
  const refused = await r.request("repositories.connect", { path: "/" });
  assert.deepEqual([refused.error.code, refused.error.data.code, refused.error.data.details.reason], [-32000, "VALIDATION", "too_broad"]);
  r.raw("{broken");
  assert.equal((await waitFor("parse error", () => r.messages.find((m) => m.id === null))).error.code, -32700);
  for (const line of r.log().trim().split("\n")) JSON.parse(line); // stderr is structured
});

test("persists state across a clean restart", async (t) => {
  const directory = dataDir(t);
  const first = await start(t, directory);
  const connected = await first.call("repositories.connect", { path: repo(directory, "zażółć repo") });
  const kids = await first.child();
  await first.call("runtime.shutdown");
  assert.deepEqual(await waitForExit([first.pid, first.hostPid, ...kids], 6_000), []);
  const second = await start(t, directory);
  assert.equal(second.status.previousShutdown, "clean");
  assert.equal(second.status.reapedProcesses, 0);
  assert.deepEqual(await second.call("repositories.list"), [connected]);
});

test("kill -9 of the host leaves no processes", async (t) => {
  const r = await start(t, dataDir(t));
  const kids = await r.child();
  killQuietly(r.hostPid);
  assert.deepEqual(await waitForExit([r.pid, ...kids], 2_000), []);
});

test("kill -9 of the host leaves no processes while the runtime is blocked", async (t) => {
  const directory = dataDir(t);
  const r = await start(t, directory);
  const kids = await r.child();
  r.send("test.block", { ms: 20_000 });
  await sleep(300);
  killQuietly(r.hostPid);
  assert.deepEqual(await waitForExit([r.pid, ...kids], 3_000), []);
  assert.equal((await start(t, directory)).status.previousShutdown, "unclean");
});

test("survivors of a simultaneous host and runtime kill are reaped on the next start", async (t) => {
  const directory = dataDir(t);
  const r = await start(t, directory);
  const kids = [...(await r.child()), ...(await r.child())];
  const orphanedGrandchild = await r.child();
  killQuietly(r.hostPid);
  killQuietly(r.pid);
  killQuietly(orphanedGrandchild[0]!); // its leader is gone too, only the group remains
  await waitForExit([r.hostPid, r.pid]);
  await sleep(700);
  assert.deepEqual(await waitForExit(kids, 0), kids, "precondition: the children survive");
  const next = await start(t, directory);
  assert.deepEqual(await waitForExit([...kids, ...orphanedGrandchild], 1_000), []);
  assert.equal(next.status.reapedProcesses, 5);
  assert.equal(next.status.previousShutdown, "unclean");
});

test("backs up, restores and refuses to restore while children run", async (t) => {
  const directory = dataDir(t);
  const r = await start(t, directory);
  await r.call("repositories.connect", { path: repo(directory, "a") });
  const { fileName } = await r.call("backups.create");
  await r.call("repositories.connect", { path: repo(directory, "b") });
  const [child] = await r.child();
  await assert.rejects(r.call("backups.restore", { fileName }), (e: any) => e.rpc.data.code === "CHILDREN_RUNNING");
  killQuietly(child!);
  await waitFor("child end", () => r.messages.find((m) => m.method === "runtime.childGroupEnded"));
  await r.call("backups.restore", { fileName });
  assert.deepEqual((await r.call("repositories.list")).map((x: any) => x.name), ["a"]);
  assert.deepEqual((await r.call("backups.list")).map((b: any) => b.kind).sort(), ["daily", "manual"]);
});

test("a damaged database starts in recovery mode and is restored over RPC", async (t) => {
  const directory = dataDir(t);
  const first = await start(t, directory);
  await first.call("repositories.connect", { path: repo(directory) });
  const { fileName } = await first.call("backups.create");
  await first.call("runtime.shutdown");
  await waitForExit([first.pid]);
  writeFileSync(join(directory, "data", "command-center.db"), "this is not a database, but it is long enough to have a header".repeat(20));
  const r = await start(t, directory);
  assert.deepEqual([r.status.state, r.status.recovery.reason], ["recovery_required", "database_corrupt"]);
  await assert.rejects(r.call("repositories.list"), (e: any) => e.rpc.data.code === "RECOVERY_REQUIRED");
  assert.equal((await r.call("backups.restore", { fileName })).state, "ready");
  assert.equal((await r.call("repositories.list")).length, 1);
});

test("a second runtime on the same data refuses to start", async (t) => {
  const directory = dataDir(t);
  await start(t, directory);
  const second = await start(t, directory, "runtime.fatal");
  assert.equal(second.status.code, "ALREADY_RUNNING");
});
