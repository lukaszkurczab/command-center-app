// Drives the packaged .app, started through launchd like from Finder. Build it first: pnpm build:app
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { before, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeOllama } from "../support/fake-ollama.ts";
import { isAlive, killQuietly, waitFor, waitForExit } from "../support/processes.ts";

const app = resolve("apps/desktop/src-tauri/target/release/bundle/macos/Command Center.app");

const lines = (path: string): any[] =>
  existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

type Call = { method: string; params?: unknown };

function environment(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cc-e2e-"));
  const pids = new Set<number>();
  const script = join(root, "script.json");
  const hostLog = () => lines(join(root, "logs/host.log"));
  const runtimeLog = () => lines(join(root, "logs/runtime.log"));
  const results = () => lines(`${script}.out`);

  t.after(async () => {
    pids.forEach(killQuietly);
    // Killing host and runtime together orphans the children of a restarted runtime, which no test tracked.
    // Their groups are in the log. Nothing may remain, or the next run starts with a dirty machine.
    await sleep(100);
    for (const { pid } of runtimeLog().filter((l) => l.msg === "child process started")) killQuietly(-pid);
    if (process.env["COMMAND_CENTER_E2E_KEEP"] === "1") console.log(`kept ${root}`);
    else rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Starts the app; the runtime executes `calls` every time it becomes ready. */
  async function launch(calls: Call[] = [], ollamaPort = 1) {
    writeFileSync(script, JSON.stringify(calls));
    const seen = hostLog().length;
    const env = {
      COMMAND_CENTER_DATA_DIR: root, COMMAND_CENTER_TEST_HOOKS: "1", COMMAND_CENTER_TEST_SCRIPT: script, COMMAND_CENTER_LOG_LEVEL: "debug",
      COMMAND_CENTER_TEST_OLLAMA_PORT: String(ollamaPort), // never the owner's Ollama; nothing listens on port 1
    };
    // -g keeps the window in the background; `open` forwards the caller's environment, Finder would not.
    execFileSync("/usr/bin/open", ["-n", "-g", app, ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`])], {
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    });
    const host: number = (await waitFor("host start", () => hostLog().slice(seen).find((l) => l.msg === "host started"))).pid;
    pids.add(host);
    return host;
  }
  /** The runtime currently reported as running by this host. */
  async function runtimeOf(host: number, except: number[] = []): Promise<number> {
    const pid = await waitFor("running runtime", () => {
      const state = hostLog().filter((l) => l.pid === host && l.msg === "host state").at(-1)?.state;
      return state?.state === "running" && !except.includes(state.pid) && state.pid;
    }, 30_000);
    pids.add(pid);
    return pid;
  }
  const result = (method: string, runtime: number) =>
    waitFor(`${method} in ${runtime}`, () => results().find((r) => r.method === method && r.runtimePid === runtime)).then((r) => r.result);
  async function childrenOf(runtime: number): Promise<number[]> {
    const { pid, grandchild } = await result("test.spawnChild", runtime);
    [pid, grandchild].forEach((p) => pids.add(p));
    assert.ok(isAlive(pid) && isAlive(grandchild), "precondition: children run");
    return [pid, grandchild];
  }
  const status = async (runtime: number) => {
    const ready = await waitFor("ready", () => runtimeLog().find((l) => l.msg === "runtime ready" && l.pid === runtime));
    return ready as { reaped: number };
  };
  return { root, hostLog, runtimeLog, launch, runtimeOf, result, childrenOf, status };
}

before(() => assert.ok(existsSync(app), "run `pnpm build:app` first"));

test("the signature is valid and hardened", () => {
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
});

test("starts, connects the UI, persists state and quits cleanly", async (t) => {
  const e = environment(t);
  const repo = join(e.root, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const host = await e.launch([{ method: "repositories.connect", params: { path: repo } }, { method: "test.spawnChild" }]);
  const runtime = await e.runtimeOf(host);
  const connected = await e.result("repositories.connect", runtime);
  const children = await e.childrenOf(runtime);
  // Nothing in the script asks for the model statistics, so this call came from the window.
  await waitFor("call from the UI", () => e.runtimeLog().find((l) => l.msg === "rpc" && l.method === "ollama.stats"));
  process.kill(host, "SIGTERM");
  assert.deepEqual(await waitForExit([host, runtime, ...children], 8_000), []);

  const secondHost = await e.launch([{ method: "runtime.status" }, { method: "repositories.list" }]);
  const second = await e.runtimeOf(secondHost);
  assert.equal((await e.result("runtime.status", second)).previousShutdown, "clean");
  assert.deepEqual(await e.result("repositories.list", second), [connected]);
});

test("a helper job survives a runtime crash and completes with the packaged binary", async (t) => {
  const e = environment(t);
  const ollama = await fakeOllama(t);
  ollama.chat = ["hang"];
  const params = { task: "summarize_context", source: { kind: "text", text: "ERROR broken\n".repeat(50) } };
  const host = await e.launch([{ method: "jobs.submit", params }], ollama.port);
  const runtime = await e.runtimeOf(host);
  const { id } = await e.result("jobs.submit", runtime);
  await waitFor("generation", () => ollama.requests.length === 1);
  writeFileSync(join(e.root, "script.json"), JSON.stringify([{ method: "ollama.check" }])); // the restarted runtime must not submit again
  killQuietly(runtime);
  await e.runtimeOf(host, [runtime]);
  await waitFor("second generation", () => ollama.requests.length === 2);
  const db = new DatabaseSync(join(e.root, "data/command-center.db"), { readOnly: true });
  t.after(() => db.close());
  const row = await waitFor("completed job", () => {
    const job = db.prepare("SELECT status, interruptions, result_json FROM ollama_jobs WHERE id = ?").get(id);
    return job?.["status"] === "completed" && job;
  });
  assert.deepEqual([row["interruptions"], JSON.parse(String(row["result_json"])).task], [1, "summarize_context"]);
});

test("restarts a killed runtime and kills its children", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }]);
  const runtime = await e.runtimeOf(host);
  const children = await e.childrenOf(runtime);
  killQuietly(runtime);
  assert.deepEqual(await waitForExit([runtime, ...children], 2_000), []);
  const next = await e.runtimeOf(host, [runtime]);
  assert.ok(isAlive(next) && isAlive(host));
});

test("gives up after three restarts and leaves no children behind", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }]);
  const runtimes: number[] = [];
  const children: number[] = [];
  for (let i = 0; i < 4; i++) {
    const runtime = await e.runtimeOf(host, runtimes);
    runtimes.push(runtime);
    children.push(...(await e.childrenOf(runtime)));
    killQuietly(runtime);
  }
  await waitFor("failure state", () => e.hostLog().find((l) => l.state?.state === "failed" && l.state.code === "RESTART_LIMIT"));
  assert.deepEqual(await waitForExit([...runtimes, ...children], 2_000), []);
  assert.ok(isAlive(host), "the app stays open and shows the failure");
});

test("replaces a runtime that hangs", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }, { method: "test.block", params: { ms: 120_000 } }]);
  const runtime = await e.runtimeOf(host);
  const children = await e.childrenOf(runtime);
  const next = await e.runtimeOf(host, [runtime]);
  assert.notEqual(next, runtime);
  assert.deepEqual(await waitForExit([runtime, ...children], 1_000), []);
});

test("kill -9 of the host leaves nothing", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }]);
  const runtime = await e.runtimeOf(host);
  const children = await e.childrenOf(runtime);
  killQuietly(host);
  assert.deepEqual(await waitForExit([host, runtime, ...children], 3_000), []);
  // A runtime that died on a broken log pipe leaves the database open; a clean one records its stop.
  const db = new DatabaseSync(join(e.root, "data/command-center.db"), { readOnly: true });
  t.after(() => db.close());
  assert.notEqual(db.prepare("SELECT stopped_at FROM runtime_instances WHERE pid = ?").get(runtime)?.["stopped_at"] ?? null, null);
});

test("kill -9 of the host leaves nothing while the runtime is blocked", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }, { method: "test.block", params: { ms: 60_000 } }]);
  const runtime = await e.runtimeOf(host);
  const children = await e.childrenOf(runtime);
  await e.result("test.block", runtime);
  await sleep(200);
  killQuietly(host);
  assert.deepEqual(await waitForExit([host, runtime, ...children], 3_000), []);
});

test("the next start reaps survivors of a simultaneous host and runtime kill", async (t) => {
  const e = environment(t);
  const host = await e.launch([{ method: "test.spawnChild" }]);
  const runtime = await e.runtimeOf(host);
  const children = await e.childrenOf(runtime);
  await sleep(200); // lets the exact start time reach the registry
  execFileSync("/bin/kill", ["-9", String(host), String(runtime)]);
  await waitForExit([host, runtime]);
  await sleep(1_000);
  assert.ok(children.every(isAlive), "precondition: the children survive");

  const next = await e.runtimeOf(await e.launch());
  assert.deepEqual(await waitForExit(children, 1_000), []);
  // The dashboard asks Claude Code for the limit as soon as it opens, so a probe of its own may have been alive too.
  assert.ok((await e.status(next)).reaped >= 2, "both test children were reaped");
});
