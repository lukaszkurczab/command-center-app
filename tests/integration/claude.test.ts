// Claude runs over RPC: real runtime process, scripted Claude (tests/support/fake-claude.ts), real git.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { killQuietly, waitFor } from "../support/processes.ts";
import { dataDir, start } from "../support/runtime.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function makeRepository(directory: string, name = "repo"): string {
  const path = join(directory, name);
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), "# original\n");
  git(path, "add", "."); git(path, "commit", "-q", "-m", "first");
  return path;
}

async function until<T>(what: string, probe: () => Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  for (const deadline = Date.now() + timeoutMs; ; ) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function setup(t: TestContext, env: Record<string, string> = {}, directory = dataDir(t)) {
  const log = join(directory, "fake-claude.log");
  const r = await start(t, directory, "runtime.ready", {
    COMMAND_CENTER_TEST_CLAUDE: resolve("tests/support/fake-claude.ts"), COMMAND_CENTER_FAKE_LOG: log, ...env,
  });
  await r.call("settings.update", { claudePath: process.execPath });
  const repositoryPath = existsSync(join(directory, "repo")) ? join(directory, "repo") : makeRepository(directory);
  const repository = (await r.call("repositories.list")).find((x: any) => x.localPath.endsWith("repo")) ?? (await r.call("repositories.connect", { path: repositoryPath }));
  const status = async (id: string, expected: string) => {
    for (const deadline = Date.now() + 10_000; ; ) {
      const run = await r.call("runs.get", { id });
      if (run.status === expected) return run;
      if (Date.now() > deadline) throw new Error(`Run is ${run.status}, not ${expected}\n${r.log()}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const submit = (prompt: string, model = "haiku") => r.call("runs.submit", { repositoryId: repository.id, prompt, model });
  const opens = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.open) : []);
  return { ...r, directory, repositoryPath, repository, status, submit, opens };
}

test("a run works in its own worktree, is audited and counted, and leaves the checkout alone", async (t) => {
  const r = await setup(t);
  const queued = await r.submit("edit the readme");
  assert.equal(queued.model, "haiku");
  const done = await r.status(queued.id, "completed");
  assert.match(done.worktreePath, /worktrees\/repo-/);
  assert.match(done.branch, /^command-center\//);
  assert.ok(done.messages.some((m: any) => m.kind === "assistant" && m.text === "Done: edit"));
  assert.deepEqual(done.tokens, { input: 1200, output: 80, source: "provider_reported" });
  
  const diff = await r.call("runs.diff", { id: done.id });
  assert.deepEqual(diff.files.map((f: any) => [f.path, f.status]).sort(), [["README.md", "modified"], ["created.txt", "added"]]);
  assert.match(diff.patch, /\+made by claude/);
  assert.equal(git(r.repositoryPath, "status", "--porcelain"), "", "the owner's checkout is untouched");
  assert.equal(readFileSync(join(r.repositoryPath, "README.md"), "utf8"), "# original\n");

  // The check of the result (ADR-084) is a turn of its own, counted under the model of the work: wait for it, or the count is a race.
  await until("the check of the result", async () => (await r.call("runs.get", { id: done.id })).plan?.review?.state === "passed");
  const status = await r.call("claude.status");
  assert.equal(status.provider.status, "connected");
  assert.equal(status.own.fiveHour.turns, 2);
  assert.equal(status.own.source, "provider_reported");
  assert.deepEqual(await r.call("usage.summary"), [{ project: "repo", model: "haiku", turns: 2, inputTokens: 2400, outputTokens: 160, workMs: 5 }]);
  // After each turn the percent of the limit is read in the background (it sends no prompt).
  const refreshed = await until("the limit percent", async () => (await r.call("claude.status")).official);
  assert.equal(refreshed.fiveHour.percent, 42);
  assert.equal(refreshed.source, "provider_reported_experimental");
  assert.equal((await r.call("claude.refresh")).official.sevenDay.percent, 7);

  const db = new DatabaseSync(join(r.directory, "data", "command-center.db"), { readOnly: true });
  const events = db.prepare("SELECT event_type, payload_json FROM events WHERE event_type LIKE 'claude.%'").all() as any[];
  assert.deepEqual(events.map((e) => e.event_type), ["claude.run_queued", "claude.run_started", "claude.run_completed"]);
  assert.equal(events.some((e) => /readme/.test(e.payload_json)), false, "events never carry the prompt");
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_records WHERE action = 'claude.run_completed'").get()!["n"], 1);
  db.close();
});

test("an approval runs the action only after the owner says yes, and a no is passed on", async (t) => {
  const r = await setup(t);
  const first = await r.submit("bash push");
  const waiting = await r.status(first.id, "awaiting_approval");
  assert.equal(waiting.pendingApprovals, 1);
  const [approval] = await r.call("approvals.list");
  assert.equal(approval.toolName, "Bash");
  assert.equal(approval.risk, "high");
  assert.match(approval.description, /git push/);
  assert.ok(approval.expiresAt > Date.now());
  await r.call("approvals.decide", { id: approval.id, decision: "approve" });
  const done = await r.status(first.id, "completed");
  assert.equal(done.messages.find((m: any) => m.toolUseId === "t2" && m.kind === "tool_result").status, "ok");
  assert.equal((await r.call("approvals.list")).length, 0);
  await assert.rejects(r.call("approvals.decide", { id: approval.id, decision: "approve" }), /no longer waiting/);

  const second = await r.submit("bash again");
  const next = await until("a second approval", async () => (await r.call("approvals.list"))[0]);
  await r.call("approvals.decide", { id: next.id, decision: "reject" });
  const rejected = await r.status(second.id, "completed");
  assert.equal(rejected.messages.find((m: any) => m.toolUseId === "t2" && m.kind === "tool_result").status, "error");
  assert.deepEqual(rejected.approvals.map((a: any) => a.status), ["rejected"]);
});

test("a run with two open questions keeps waiting until both are answered", async (t) => {
  const r = await setup(t);
  const run = await r.submit("twice");
  const [first, second] = await until("both approvals", async () => { const list = await r.call("approvals.list"); return list.length === 2 && list; });
  await r.call("approvals.decide", { id: first.id, decision: "approve" });
  assert.equal((await r.call("runs.get", { id: run.id })).status, "awaiting_approval");
  await r.call("approvals.decide", { id: second.id, decision: "approve" });
  await r.status(run.id, "completed");
});

test("an empty limit answer keeps the last real reading and marks it stale", async (t) => {
  const r = await setup(t, { COMMAND_CENTER_FAKE_QUOTA_LOST: "1" });
  const first = (await r.call("claude.refresh")).official;
  assert.equal(first.freshness.state, "fresh");
  const second = (await r.call("claude.refresh")).official;
  assert.deepEqual([second.fiveHour.percent, second.freshness.state, second.freshness.fetchedAt], [42, "stale", first.freshness.fetchedAt]);
  assert.match(second.freshness.error, /nie podał limitu/);
});

test("a task with text from outside asks even in trusted mode, and a turn says whether it left changes", async (t) => {
  const r = await setup(t);
  await r.call("settings.update", { approvalMode: "trusted" });
  const plain = await r.status((await r.submit("search")).id, "completed");
  assert.deepEqual([plain.approvals.length, await until("the changes flag", async () => (await r.call("runs.get", { id: plain.id })).plan?.changed === false)], [0, true]);
  const careful = await r.call("runs.submit", { repositoryId: r.repository.id, prompt: "search", careful: true });
  const [approval] = await until("the question", async () => { const list = await r.call("approvals.list"); return list.length > 0 && list; });
  await r.call("approvals.decide", { id: approval.id, decision: "reject" });
  await r.status(careful.id, "completed");
  const edited = await r.status((await r.submit("edit")).id, "completed");
  await until("the changes flag", async () => (await r.call("runs.get", { id: edited.id })).plan?.changed === true);
});

test("an approval nobody answers expires and the action is refused", async (t) => {
  const r = await setup(t, { COMMAND_CENTER_TEST_APPROVAL_MS: "300" });
  const run = await r.submit("bash slow");
  const done = await r.status(run.id, "completed");
  assert.deepEqual(done.approvals.map((a: any) => a.status), ["expired"]);
  assert.match(done.messages.find((m: any) => m.toolUseId === "t2" && m.kind === "tool_result").text, /did not answer in time/);
});

test("a path outside the worktree is refused without asking", async (t) => {
  const r = await setup(t);
  const done = await r.status((await r.submit("outside please")).id, "completed");
  const refusal = done.messages.find((m: any) => m.status === "denied");
  assert.match(refusal.text, /outside the run's worktree/);
  assert.equal(done.approvals.length, 0);
});

test("interrupt stops the turn and resume continues the same session in the same worktree", async (t) => {
  const r = await setup(t);
  const run = await r.submit("hang around");
  await r.status(run.id, "running");
  await r.call("runs.interrupt", { id: run.id });
  const stopped = await r.status(run.id, "interrupted");
  assert.equal(stopped.failureCode, null);
  assert.deepEqual(stopped.tokens, { input: 500, output: 40, source: "provider_reported" }, "an interrupted turn still counts what its answers cost (ADR-032)");
  assert.equal((await r.call("claude.status")).own.fiveHour.inputTokens, 500, "and so does the limit counter");
  const resumed = await r.call("runs.resume", { id: run.id, prompt: "carry on" });
  assert.equal(resumed.turns, 2);
  const done = await r.status(run.id, "completed");
  assert.deepEqual(done.tokens, { input: 1_700, output: 120, source: "provider_reported" }, "the first turn's partial usage and the second turn's result add up");
  const [first, second] = r.opens();
  assert.equal(first.resume, null);
  assert.ok(second.resume, "the second turn resumes the first session");
  assert.equal(second.cwd, first.cwd);
  assert.deepEqual(done.messages.filter((m: any) => m.kind === "user").map((m: any) => m.turn), [1, 2]);
  // Work time is the sum of the turns (1 ms and 5 ms in the fake), not the time from the first start to the last end.
  assert.equal(done.workMs, 6);
  assert.equal(done.turnStartedAt, null);
});

test("a message sent while Claude works is read in the same turn, and one it never read is not lost", async (t) => {
  const r = await setup(t);
  const texts = (run: any, kind: string) => run.messages.filter((m: any) => m.kind === kind).map((m: any) => m.text);

  const heard = await r.submit("listen to me");
  await r.status(heard.id, "running");
  assert.equal((await r.call("runs.send", { id: heard.id, prompt: "use blue" })).run.turns, 1);
  const done = await r.status(heard.id, "completed");
  assert.deepEqual(texts(done, "user"), ["listen to me", "use blue"]);
  assert.ok(texts(done, "assistant").includes("Heard: use blue"));
  assert.equal(r.opens().length, 1, "no second session");

  const cut = await r.submit("cut short");
  await r.status(cut.id, "running");
  await r.call("runs.send", { id: cut.id, prompt: "use green" });
  await r.status(cut.id, "completed");
  assert.match(r.opens().at(-1).prompt, /^The previous turn was interrupted[\s\S]*use green$/, "the run that goes on by itself takes the message along");

  const stopped = await r.submit("hang around");
  await r.status(stopped.id, "running");
  await r.call("runs.send", { id: stopped.id, prompt: "use red" });
  await r.call("runs.interrupt", { id: stopped.id });
  await r.status(stopped.id, "interrupted");
  await until("the note", async () => texts(await r.call("runs.get", { id: stopped.id }), "system").some((text: string) => text.includes("nie zdążył przeczytać")));
});

test("four tasks work at once, each in its own copy, and the fifth waits for a free place (ADR-109)", async (t) => {
  const r = await setup(t);
  const four = [];
  for (const name of ["one", "two", "three", "four"]) four.push(await r.submit(`hang ${name}`));
  const fifth = await r.submit("hello five");
  const running = await Promise.all(four.map((run) => r.status(run.id, "running")));
  assert.equal(new Set(running.map((run) => run.worktreePath)).size, 4);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await r.call("runs.get", { id: fifth.id })).status, "queued");
  assert.equal(r.opens().length, 4);
  await r.call("runs.interrupt", { id: four[2]!.id });
  await r.status(fifth.id, "completed");
  assert.equal(r.opens().length, 5);
  for (const at of [0, 1, 3]) assert.equal((await r.call("runs.get", { id: four[at]!.id })).status, "running", "the others go on");
});

test("tasks at work on one project know of each other, and hear of it when they change the same file (ADR-109)", async (t) => {
  const r = await setup(t);
  const heard = (run: any) => run.messages.filter((m: any) => m.kind === "assistant").map((m: any) => m.text).join("\n");
  const first = await r.submit("touch shared.txt first");
  await until("the first edit", async () => (await r.call("runs.get", { id: first.id })).messages.some((m: any) => m.kind === "tool_result"));

  const asking = await r.status((await r.submit("others")).id, "completed");
  assert.match(heard(asking), /- "touch shared\.txt first": working; branch command-center\/\S+; changed files: shared\.txt/);
  assert.match(r.opens()[1].prompt, /^others\n\n\[Kontrola wyniku\] Inne zadania:[^]*not the owner[^]*touch shared\.txt first/, "it is told at the start too");
  assert.deepEqual(asking.messages.filter((m: any) => m.kind === "user").map((m: any) => m.text), ["others"], "not kept as the owner's words");

  const second = await r.submit("touch shared.txt second");
  for (const [run, other] of [[first, "second"], [second, "first"]] as const) {
    const done = await r.status(run.id, "completed");
    assert.match(heard(done), new RegExp(`Heard: \\[Kontrola wyniku\\] Inne zadania: "touch shared\\.txt ${other}" is changing shared\\.txt too`));
    assert.equal(done.messages.filter((m: any) => m.kind === "system" && m.text.includes("Ten sam plik zmienia teraz")).length, 1);
  }
});

test("tasks at work side by side take different tasks of the plan, and each one owns the notes it wrote (ADR-109)", async (t) => {
  const directory = dataDir(t);
  const code = join(directory, "code");
  const vaults = join(directory, "vaults");
  const cards = join(vaults, "Demo", "docs", "task-details");
  mkdirSync(join(code, "demo"), { recursive: true });
  mkdirSync(cards, { recursive: true });
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo\n");
  for (const n of [0, 1]) writeFileSync(join(cards, `UI-${n}.md`), `---\nstatus: gotowe do startu\n---\n\n# UI-${n} — Card ${n}\n`);
  git(vaults, "init", "-q"); git(vaults, "config", "user.name", "t"); git(vaults, "config", "user.email", "t@t");
  git(vaults, "add", "."); git(vaults, "commit", "-q", "-m", "vault");
  const app = makeRepository(join(code, "demo"), "app");
  const r = await setup(t, { COMMAND_CENTER_PROJECTS: code, COMMAND_CENTER_VAULTS: vaults }, directory);
  const connected = await r.call("repositories.connect", { path: app });
  const order = (prompt: string) => r.call("runs.submit", { repositoryId: connected.id, project: "Demo", prompt });

  const [one, two] = [await order("note one.md"), await order("note two.md")];
  for (const run of [one, two]) await until("its note", async () => (await r.call("runs.get", { id: run.id })).messages.some((m: any) => m.kind === "tool_result"));
  for (const run of [one, two]) await r.call("runs.send", { id: run.id, prompt: "go on" });
  for (const [run, file] of [[one, "one.md"], [two, "two.md"]] as const) {
    await r.status(run.id, "completed");
    assert.deepEqual((await r.call("runs.diff", { id: run.id })).vault.files.map((f: any) => f.path), [file]);
  }
  await r.call("runs.commitVault", { id: one.id });
  assert.equal(git(vaults, "status", "--porcelain"), "?? Demo/two.md\n");

  // Both may read the list before either has picked; whoever is second is told and does not get the task.
  const picks = await Promise.all([order("Wykonaj następne zadanie"), order("Wykonaj następne zadanie")]);
  const taken = [];
  for (const run of picks) taken.push((await r.status(run.id, "completed")).plan.task);
  assert.equal(taken.filter((id) => id === "UI-0").length, 1);
});

test("the usage limit pauses the whole queue until the reset, then the run continues by itself", async (t) => {
  const r = await setup(t);
  const limited = await r.submit("limit 2500");
  const waiting = await r.status(limited.id, "queued");
  assert.equal(waiting.waitingFor, "usage_limit");
  const paused = await r.call("claude.status");
  assert.ok(paused.queue.pausedUntil > Date.now());
  assert.equal(paused.queue.limitType, "five_hour");
  const other = await r.submit("hello other");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal((await r.call("runs.get", { id: other.id })).status, "queued", "nothing starts while the queue is paused");
  assert.equal(r.opens().length, 1);

  await r.status(limited.id, "completed"); // after the reset it continues without being asked
  await r.status(other.id, "completed");
  assert.equal((await r.call("claude.status")).queue.pausedUntil, null);
  assert.match(r.opens()[1].prompt, /Continue where you stopped/);
});

test("the owner can end a limit pause early", async (t) => {
  const r = await setup(t);
  const run = await r.submit("limit 3600000");
  await r.status(run.id, "queued");
  assert.ok((await r.call("claude.status")).queue.pausedUntil);
  await r.call("claude.resumeQueue");
  await r.status(run.id, "completed");
});

test("without a subscription login nothing is sent", async (t) => {
  const r = await setup(t, { COMMAND_CENTER_FAKE_NO_SUBSCRIPTION: "1" });
  const run = await r.submit("hello");
  const failed = await r.status(run.id, "failed");
  assert.equal(failed.failureCode, "SUBSCRIPTION_REQUIRED");
  assert.equal(r.opens().length, 0, "no session was opened");
  assert.equal((await r.call("claude.status")).provider.status, "disconnected");
  assert.equal((await r.call("claude.status")).provider.reason, "no_subscription");
});

test("a cancelled run stops, and the owner can continue it", async (t) => {
  const r = await setup(t);
  const run = await r.submit("hang forever");
  await r.status(run.id, "running");
  await r.call("runs.cancel", { id: run.id });
  assert.equal((await r.call("runs.get", { id: run.id })).status, "cancelled");
  await r.call("runs.resume", { id: run.id, prompt: "again" });
  await r.status(run.id, "completed");
});

test("a crash during a run leaves it interrupted, not lost, and its approvals cancelled", async (t) => {
  const directory = dataDir(t);
  const first = await setup(t, {}, directory);
  const run = await first.submit("bash crash");
  await first.status(run.id, "awaiting_approval");
  killQuietly(first.pid);
  killQuietly(first.hostPid);
  await waitFor("exit", () => { try { process.kill(first.pid, 0); } catch { return true; } return false; });

  const second = await setup(t, {}, directory);
  const after = await second.call("runs.get", { id: run.id });
  assert.equal(after.status, "interrupted");
  assert.deepEqual(after.approvals.map((a: any) => a.status), ["cancelled"]);
  assert.equal((await second.call("approvals.list")).length, 0);
  await second.call("runs.resume", { id: run.id, prompt: "hello again" });
  await second.status(run.id, "completed");
});

test("a run needs a connected repository and a prompt", async (t) => {
  const r = await setup(t);
  await assert.rejects(r.call("runs.submit", { repositoryId: "nope", prompt: "x" }), /not connected/);
  await assert.rejects(r.call("runs.submit", { repositoryId: r.repository.id, prompt: "   " }));
  for (const at of [1, 2, 3]) await r.submit(`hang ${at}`);
  const busy = await r.submit("hang x");
  const waiting = await r.submit("hello y");
  await r.status(busy.id, "running");
  await assert.rejects(r.call("runs.diff", { id: waiting.id }), /no worktree/);
  await r.call("runs.interrupt", { id: busy.id });
  await r.status(waiting.id, "completed");
});

// Git refuses a pathspec that names an ignored path, even to exclude it.
for (const ignore of ["node_modules/\n", "node_modules\n"]) test(`a worktree gets the owner's dependencies as a clone that never shows up in the diff (${ignore.trim()})`, async (t) => {
  const directory = dataDir(t);
  const repository = makeRepository(directory);
  mkdirSync(join(repository, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(repository, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(repository, ".gitignore"), ignore);
  git(repository, "add", ".gitignore"); git(repository, "commit", "-q", "-m", "ignore");
  const r = await setup(t, {}, directory);
  const done = await r.status((await r.submit("edit the readme")).id, "completed");

  const clone = join(done.worktreePath, "node_modules");
  assert.ok(lstatSync(clone).isDirectory(), "a real folder inside the worktree: Turbopack refuses a link that leads out of it");
  assert.ok(existsSync(join(clone, "pkg", "index.js")), "so a test or type check in the worktree finds its packages");
  const diff = await r.call("runs.diff", { id: done.id });
  assert.ok(!diff.files.some((f: any) => f.path.startsWith("node_modules")), "and the clone is not part of the changes");
  assert.equal(git(repository, "status", "--porcelain"), "", "the owner's checkout is untouched");
  assert.equal((await r.call("runs.integrate", { id: done.id })).merged, true, "and the changes can still be taken");
});

test("the owner can take a run's changes into the checkout as a fast-forward, and push them (ADR-031)", async (t) => {
  const directory = dataDir(t);
  const repository = makeRepository(directory);
  const remote = join(directory, "remote.git");
  execFileSync("/usr/bin/git", ["init", "-q", "--bare", "-b", "main", remote]);
  git(repository, "remote", "add", "origin", remote);
  git(repository, "push", "-q", "origin", "main");
  const r = await setup(t, {}, directory);
  const done = await r.status((await r.submit("edit the readme")).id, "completed");

  await assert.rejects(r.call("runs.push", { id: done.id }), /Merge the changes first/, "nothing is pushed before the changes are in the checkout");
  const before = git(repository, "rev-parse", "HEAD").trim();
  const result = await r.call("runs.integrate", { id: done.id, message: "Edit the readme" });
  assert.equal(result.merged, true);
  assert.equal(result.target, "main");
  assert.match(result.commit, /^[0-9a-f]{40}$/);
  assert.equal(git(repository, "rev-parse", "HEAD").trim(), result.commit, "the checkout moved to the run's commit");
  assert.equal(git(repository, "rev-list", "--count", `${before}..HEAD`).trim(), "1", "one commit, no merge commit");
  assert.match(git(repository, "log", "-1", "--format=%B"), /^Edit the readme\n\nCommand Center run /);
  assert.match(readFileSync(join(repository, "README.md"), "utf8"), /# changed/);
  assert.match(readFileSync(join(repository, "created.txt"), "utf8"), /made by claude/, "also the file the agent added");
  assert.equal(git(repository, "status", "--porcelain"), "");
  const note = (await r.call("runs.get", { id: done.id })).messages.at(-1);
  assert.equal(note.kind, "system");
  assert.match(note.text, /scalone do gałęzi main/);

  const merged = await r.call("runs.diff", { id: done.id });
  assert.deepEqual([merged.delivered, merged.files], ["merged", []], "what was taken is no longer shown as a change");

  const again = await r.call("runs.integrate", { id: done.id });
  assert.deepEqual([again.merged, again.commit], [true, result.commit], "asking twice changes nothing");

  // A commit of the owner's own on top must not leave the Mac unasked.
  git(repository, "-c", "user.name=o", "-c", "user.email=o@localhost", "commit", "-q", "--allow-empty", "-m", "private work");
  const refused = await r.call("runs.push", { id: done.id });
  assert.equal(refused.pushed, false);
  assert.equal(refused.others.length, 1);
  assert.match(refused.others[0], /private work$/);
  assert.equal(git(remote, "rev-parse", "main").trim(), before, "nothing was sent");

  const pushed = await r.call("runs.push", { id: done.id, includeOthers: true });
  assert.deepEqual([pushed.pushed, pushed.branch, pushed.remote], [true, "main", "origin"]);
  assert.equal(git(remote, "rev-parse", "main").trim(), git(repository, "rev-parse", "HEAD").trim(), "the remote has the whole branch");
  assert.equal((await r.call("runs.diff", { id: done.id })).delivered, "pushed");
});

test("changes are not merged when that could lose anything", async (t) => {
  const directory = dataDir(t);
  const repository = makeRepository(directory);
  const r = await setup(t, {}, directory);
  const done = await r.status((await r.submit("edit the readme")).id, "completed");

  writeFileSync(join(repository, "README.md"), "# my own edit, not committed\n");
  const dirty = await r.call("runs.integrate", { id: done.id });
  assert.equal(dirty.merged, false);
  assert.match(dirty.reason, /niezatwierdzone zmiany/);
  assert.equal(readFileSync(join(repository, "README.md"), "utf8"), "# my own edit, not committed\n", "the owner's edit is untouched");
  git(repository, "checkout", "--", "README.md");

  writeFileSync(join(repository, "other.txt"), "x\n");
  git(repository, "add", "."); git(repository, "commit", "-q", "-m", "main moved on");
  const own = git(repository, "rev-parse", "HEAD").trim();
  const moved = await r.call("runs.integrate", { id: done.id });
  assert.equal(moved.merged, true, moved.reason);
  assert.equal(git(repository, "rev-parse", "HEAD~1").trim(), own, "the owner's commit stays, the run's goes on top of it");
  assert.equal(readFileSync(join(repository, "other.txt"), "utf8"), "x\n");
});

test("two runs that change the same file: the owner is warned, the second one settles the conflict and is merged by the same click", async (t) => {
  const r = await setup(t);
  const first = await r.status((await r.submit("write README.md jeden")).id, "completed");
  const second = await r.status((await r.submit("write README.md dwa")).id, "completed");
  const notes = async (id: string) => (await r.call("runs.get", { id })).messages.filter((m: any) => m.kind === "system").map((m: any) => m.text).join("\n");
  await until("the warning", async () => /niescalona praca „write README.md jeden”: README.md/.test(await notes(second.id)));
  // The check of the result (ADR-084) comes after the warning; a click before its end would race with it.
  await until("the check", async () => (await r.call("runs.get", { id: second.id })).plan?.review?.state === "passed");

  assert.equal((await r.call("runs.integrate", { id: first.id })).merged, true);
  const clash = await r.call("runs.integrate", { id: second.id });
  assert.equal(clash.merged, false);
  assert.match(clash.reason, /kolidują/);
  await until("the merge after Claude settled it", async () => (await r.call("runs.get", { id: second.id })).plan?.delivery === "merged");
  assert.equal(readFileSync(join(r.repositoryPath, "README.md"), "utf8"), "dwa\njeden\n", "nothing of either is lost");
  assert.match(r.opens().at(-1)!.prompt, /README\.md[^]*conflict markers/);
  assert.equal(git(r.repositoryPath, "status", "--porcelain"), "");
});

test("a conflict Claude cannot settle goes back twice, then waits for the owner, and nothing is merged", async (t) => {
  const r = await setup(t);
  const run = await r.status((await r.submit("write README.md uparty")).id, "completed");
  await until("the check", async () => (await r.call("runs.get", { id: run.id })).plan?.review?.state === "passed");
  writeFileSync(join(r.repositoryPath, "README.md"), "# owner\n");
  git(r.repositoryPath, "commit", "-q", "-am", "owner went on");
  await r.call("runs.integrate", { id: run.id });
  const ended = await until("the last try", async () => {
    const now = await r.call("runs.get", { id: run.id });
    return now.status === "completed" && now.messages.some((m: any) => /Po 2 próbach/.test(m.text)) && now;
  });
  assert.equal(ended.turns, 3);
  assert.equal(git(r.repositoryPath, "log", "-1", "--format=%s").trim(), "owner went on");
  await assert.rejects(r.call("runs.integrate", { id: run.id, skipChecks: true }).then((x: any) => { if (!x.merged) throw new Error("not merged"); }));
  assert.equal(git(r.repositoryPath, "log", "-1", "--format=%s").trim(), "owner went on");
});

test("a run can go to another branch, also one open in another folder, and a wrong branch is refused", async (t) => {
  const r = await setup(t);
  const folder = join(r.directory, "stage folder");
  git(r.repositoryPath, "worktree", "add", "-q", "-b", "stage", folder);
  writeFileSync(join(folder, "stage.txt"), "stage\n");
  git(folder, "add", "."); git(folder, "commit", "-q", "-m", "stage work");
  const main = git(r.repositoryPath, "rev-parse", "main");
  assert.deepEqual((await r.call("repositories.branches", { repositoryId: r.repository.id })).sort(), ["main", "stage"]);
  await assert.rejects(r.call("runs.submit", { repositoryId: r.repository.id, prompt: "edit", target: "brak" }));

  const run = await r.status((await r.call("runs.submit", { repositoryId: r.repository.id, prompt: "edit", model: "haiku", target: "stage" })).id, "completed");
  assert.ok(existsSync(join(run.worktreePath, "stage.txt")), "it starts from the chosen branch");
  const merged = await r.call("runs.integrate", { id: run.id });
  assert.deepEqual([merged.merged, merged.target], [true, "stage"]);
  assert.equal(readFileSync(join(folder, "created.txt"), "utf8"), "made by claude\n");
  assert.equal(git(r.repositoryPath, "rev-parse", "main"), main);

  // Chosen only after the work was done.
  const late = await r.status((await r.submit("write late.txt x")).id, "completed");
  assert.deepEqual(Object.values((await r.call("runs.setTarget", { id: late.id, branch: "stage" })).plan.targets), ["stage"]);
  assert.equal((await r.call("runs.integrate", { id: late.id })).target, "stage");
  assert.equal(existsSync(join(folder, "late.txt")), true);
  assert.equal(git(r.repositoryPath, "rev-parse", "main"), main);
});

test("a follow-up goes before new work and is done over the current target branch", async (t) => {
  const r = await setup(t);
  const old = await r.status((await r.submit("write a.txt a")).id, "completed");
  await until("the check", async () => (await r.call("runs.get", { id: old.id })).plan?.review?.state === "passed");
  for (const at of [1, 2, 3]) await r.status((await r.submit(`hang ${at}`)).id, "running");
  const busy = await r.submit("hang on");
  await r.status(busy.id, "running");
  const fresh = await r.submit("write b.txt b");
  await r.call("runs.resume", { id: old.id, prompt: "write c.txt c" });
  assert.deepEqual((await r.call("runs.list")).slice(3, 6).map((x: any) => x.id), [busy.id, old.id, fresh.id]);
  writeFileSync(join(r.repositoryPath, "owner.txt"), "o\n");
  git(r.repositoryPath, "add", "."); git(r.repositoryPath, "commit", "-q", "-m", "owner went on");
  await r.call("runs.cancel", { id: busy.id });
  await r.status(fresh.id, "completed");
  const prompts = r.opens().map((o: any) => o.prompt);
  assert.match(prompts.at(-2), /^write c\.txt[^]*brought up to it/);
  assert.match(prompts.at(-1), /^write b\.txt b\n/);
  assert.ok(existsSync(join(old.worktreePath, "owner.txt")));
  assert.deepEqual((await r.call("runs.diff", { id: old.id })).files.map((f: any) => f.path).sort(), ["a.txt", "c.txt"]);
});

test("a reminder whose time has come is sent as a notification and stays open until ticked off", async (t) => {
  const directory = dataDir(t);
  const log = join(directory, "notifications.log");
  const r = await setup(t, { COMMAND_CENTER_TEST_NOTIFY_LOG: log }, directory);
  const startAt = Date.now() - 60_000;
  const { id } = await r.call("calendar.saveBlock", { title: "Odnowić klucz", category: "work", startAt, endAt: startAt + 900_000, tz: "Europe/Warsaw", reminder: true });
  await until("the notification", async () => existsSync(log), 15_000);
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8").trim()), { title: "Przypomnienie", body: "Odnowić klucz" });
  assert.deepEqual((await r.call("calendar.reminders")).map((x: any) => x.id), [id]);
  await r.call("calendar.setReminderDone", { id, done: true });
  assert.deepEqual(await r.call("calendar.reminders"), []);
});

test("a notification comes only when it is the owner's turn: an approval, a finished task (ADR-034)", async (t) => {
  const directory = dataDir(t);
  const log = join(directory, "notifications.log");
  const r = await setup(t, { COMMAND_CENTER_TEST_NOTIFY_LOG: log }, directory);
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const titles = () => lines().map((n: any) => n.title);
  const first = await r.submit("bash push");
  const approval = await until("the approval", async () => (await r.call("approvals.list"))[0]);
  assert.deepEqual(titles(), ["Claude czeka na Twoją zgodę"]);
  assert.match(lines()[0].body, /git push/);
  await r.call("approvals.decide", { id: approval.id, decision: "reject" });
  await r.status(first.id, "completed");
  await until("the notification", async () => titles().length === 2);
  assert.deepEqual(titles(), ["Claude czeka na Twoją zgodę", "Praca zakończona"]);

  await r.call("runs.integrate", { id: first.id }); // adds a line to the finished run
  assert.equal(lines().length, 2, "a finished run is not announced twice");

  await r.call("app.setFocus", { focused: true });
  const second = await r.submit("bash again");
  await until("the second approval", async () => (await r.call("approvals.list"))[0]);
  await r.call("approvals.decide", { id: (await r.call("approvals.list"))[0].id, decision: "reject" });
  await r.status(second.id, "completed");
  assert.equal(lines().length, 2, "nothing is announced while the window has focus");
});

test("the owner's own check decides the merge, a follow-up voids it, and a run can be thrown away", async (t) => {
  const r = await setup(t);
  await r.call("workflow.save", { project: null, stage: "check", settings: { enabled: true, review: true, commands: { [r.repository.localPath]: ["test -f missing"] } }, basedOn: 0 });
  const done = await r.status((await r.submit("edit the readme")).id, "completed");
  assert.equal((await r.call("runs.integrate", { id: done.id })).checking, true);
  const checked = await until("the check", async () => { const run = await r.call("runs.get", { id: done.id }); return run.plan?.verification && run; });
  assert.equal(checked.plan.verification, "failed");
  assert.equal(git(r.repositoryPath, "log", "--oneline").trim().split("\n").length, 1, "nothing was merged");
  await r.call("runs.resume", { id: done.id, prompt: "again" });
  const again = await r.status(done.id, "completed");
  assert.equal(again.plan?.verification, undefined);
  await r.call("runs.discard", { id: done.id });
  assert.equal(existsSync(done.worktreePath), false);
  assert.equal((await r.call("runs.get", { id: done.id })).worktreePath, null);
  assert.equal(git(r.repositoryPath, "branch", "--list", "command-center/*"), "");

  // Deleting a run that still has its copy takes the copy, the branch and the run with it; the usage stays.
  const { path: picture } = await r.call("images.save", { image: Buffer.from("picture").toString("base64"), type: "png" });
  assert.equal(readFileSync(picture, "utf8"), "picture");
  const second = await r.status((await r.submit(`edit the readme\n\nZrzut ekranu: ${picture}`)).id, "completed");
  await until("the check of the result", async () => (await r.call("runs.get", { id: second.id })).plan?.review?.state === "passed");
  const usage = await r.call("usage.summary");
  await r.call("runs.delete", { id: second.id });
  assert.equal(existsSync(second.worktreePath), false);
  assert.equal(existsSync(picture), false, "a pasted picture goes with the conversation");
  assert.equal(git(r.repositoryPath, "branch", "--list", "command-center/*"), "");
  await assert.rejects(r.call("runs.get", { id: second.id }));
  assert.deepEqual((await r.call("runs.list")).map((run: { id: string }) => run.id), [done.id]);
  assert.deepEqual(await r.call("usage.summary"), usage);
});

test("Claude picks the next task of the plan itself, and a task Haiku guessed waits for the owner (ADR-078, ADR-080)", async (t) => {
  const directory = dataDir(t);
  const code = join(directory, "code");
  const vaults = join(directory, "vaults");
  const cards = join(vaults, "Demo", "docs", "task-details");
  mkdirSync(join(code, "demo"), { recursive: true });
  mkdirSync(cards, { recursive: true });
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo\n");
  writeFileSync(join(cards, "UI-1.md"), "---\nstatus: gotowe do startu\n---\n\n# UI-1 — Edit the readme\n\nThe card.");
  writeFileSync(join(cards, "UI-0.md"), "---\nstatus: gotowe do startu\n---\n\n# UI-0 — First in the plan\n");
  git(vaults, "init", "-q"); git(vaults, "add", "."); git(vaults, "commit", "-q", "-m", "vault");
  const [app] = [makeRepository(join(code, "demo"), "app"), makeRepository(join(code, "demo"), "api")];
  const r = await setup(t, { COMMAND_CENTER_PROJECTS: code, COMMAND_CENTER_VAULTS: vaults }, directory);
  const connected = await r.call("repositories.connect", { path: app });
  const order = (prompt: string) => r.call("runs.submit", { repositoryId: connected.id, project: "Demo", prompt });

  const next = await r.status((await order("Wykonaj następne zadanie")).id, "completed");
  assert.deepEqual([next.title, next.plan.task, next.plan.ask], ["Zadanie UI-0: First in the plan", "UI-0", undefined]);
  assert.match(r.opens()[0].prompt, /^Wykonaj następne zadanie\n\n[\s\S]*UI-0, UI-1\./);

  // UI-0 is taken by the run above, so it is not offered again.
  const waiting = await r.status((await order("popraw ekran")).id, "interrupted");
  assert.deepEqual(waiting.plan.ask.tasks, [{ id: "UI-1", title: "Edit the readme", status: "gotowe do startu" }]);
  assert.equal(r.opens().length, 1, "Claude was not started");
  await assert.rejects(r.call("runs.answer", { id: waiting.id, answer: "", model: "sonnet", task: "UI-9" }), /no longer open/);
  await r.call("runs.answer", { id: waiting.id, answer: "", model: "sonnet", task: "UI-1" });
  const done = await r.status(waiting.id, "completed");
  assert.equal(done.title, "Zadanie UI-1: Edit the readme");
  assert.ok(done.messages.some((m: any) => m.kind === "user" && m.text.includes("The card.")));
  assert.deepEqual(done.plan.guess, { kind: "task", accepted: true });

  writeFileSync(join(cards, "UI-2.md"), "---\nstatus: gotowe do startu\n---\n\n# UI-2 — Fix the screen\n\nCard two.");
  const guessed = await r.status((await order("popraw ten ekran")).id, "interrupted");
  assert.deepEqual([guessed.plan.ask.question, guessed.plan.ask.guess], ["Czy chodzi o to zadanie z planu?", { kind: "task", proposed: 1 }]);
  await r.call("runs.answer", { id: guessed.id, answer: "", model: "sonnet", asWritten: true });
  const own = await r.status(guessed.id, "completed");
  assert.deepEqual([own.plan.guess, own.plan.pluginsDue], [{ kind: "task", accepted: false }, undefined]);
  assert.deepEqual(own.messages.filter((m: any) => m.kind === "user").map((m: any) => m.text), ["popraw ten ekran"], "the order went exactly as written");

  const broken = await r.status((await order("zepsute, ale zrób")).id, "completed");
  assert.ok(broken.messages.some((m: any) => m.kind === "system" && m.text.includes("zdecydowały same reguły")));
  assert.deepEqual((await r.call("workflow.get", {})).guesses, { task: { accepted: 1, total: 2 }, choose: { accepted: 0, total: 0 } });
});

test("a change in the workflow applies to the next run without a restart, and without checks nothing merges by itself (ADR-077)", async (t) => {
  const r = await setup(t);
  await r.call("settings.update", { autoMerge: true });
  const send = async (prompt: string) => r.status((await r.call("runs.submit", { repositoryId: r.repository.id, prompt })).id, "completed");
  let basedOn = 0;
  const save = async (stage: string, settings: object) => { basedOn = (await r.call("workflow.save", { project: null, stage, settings, basedOn })).version; };

  assert.equal((await send("look around")).model, "sonnet");
  assert.match(r.opens().at(-1).guidance, /Commit:/);
  await save("model", { enabled: true, default: "opus" });
  await save("instructions", { enabled: true, text: "Pisz krótko." });
  await save("check", { enabled: false, review: true, commands: {} });
  const changed = await send("edit the readme");
  assert.deepEqual([changed.model, r.opens().at(-1).guidance], ["opus", "Pisz krótko."]);
  await until("the note", async () => (await r.call("runs.get", { id: changed.id })).messages.some((m: any) => /sprawdzanie wyniku jest wyłączone/.test(m.text)));
  assert.equal(git(r.repositoryPath, "log", "--oneline").trim().split("\n").length, 1, "nothing was merged");
  await save("instructions", { enabled: false, text: "Pisz krótko." });
  await save("model", { enabled: false, default: "opus" });
  assert.equal((await send("look again")).model, "sonnet");
  assert.equal(r.opens().at(-1).guidance, "");
  assert.equal((await r.call("runs.integrate", { id: changed.id })).merged, true, "the owner's own click still merges");

  const trials = await r.call("workflow.try", { project: null, stage: "recognize", settings: { enabled: true, smart: true, taskWords: [], continueWords: [], nextPhrases: [], vagueWords: 5, maxOffered: 30 } });
  assert.deepEqual(trials.map((x: any) => x.order).sort(), ["edit the readme", "look again", "look around"]);
  await assert.rejects(r.call("workflow.save", { project: null, stage: "plugins", settings: { enabled: false }, basedOn: 0 }), /changed in the meantime/);
});

test("Haiku reads every follow-up: it adds a ticked connector, and a new topic waits for the owner (ADR-079)", async (t) => {
  const r = await setup(t);
  assert.deepEqual((await r.call("workflow.connectors")).map((c: any) => [c.name, c.tools, c.readOnly]), [["Expo", 2, 1], ["Gmail", 0, 0]]);
  const first = await r.status((await r.submit("look around")).id, "completed");
  await r.call("runs.send", { id: first.id, prompt: "look with expo" });
  await until("the second turn", async () => r.opens().length === 2);
  await r.status(first.id, "completed");
  assert.deepEqual(r.opens().at(-1).connectors, [], "not ticked, so not given");

  await r.call("workflow.save", { project: null, stage: "plugins", settings: { enabled: true, smart: true, connectors: ["Expo"] }, basedOn: 0 });
  assert.equal((await r.call("runs.send", { id: first.id, prompt: "connector expo" })).run.id, first.id);
  const request = await until("the question", async () => (await r.call("approvals.list")).find((a: any) => a.runId === first.id && a.status === "pending"));
  assert.match(request.description, /Expo: build_run/);
  assert.deepEqual(r.opens().at(-1).connectors, ["Expo"]);
  assert.ok((await r.call("runs.context", { id: first.id })).plugins.includes("connector:Expo")); // this Mac's own plugins may be there too
  await r.call("approvals.decide", { id: request.id, decision: "reject" });
  await r.status(first.id, "completed");

  const count = r.opens().length;
  assert.deepEqual(await r.call("runs.send", { id: first.id, prompt: "look at inny temat" }), { run: null });
  assert.deepEqual([r.opens().length, (await r.call("runs.get", { id: first.id })).status], [count, "completed"], "nothing was sent");
  const { run } = await r.call("runs.send", { id: first.id, prompt: "look at inny temat", topic: "new" });
  assert.notEqual(run.id, first.id);
  await r.status(run.id, "completed");
  assert.equal((await r.call("runs.send", { id: first.id, prompt: "look at inny temat", topic: "same" })).run.id, first.id);
  await r.status(first.id, "completed");
});

test("a run over a whole project changes, merges and reports each of its repositories", async (t) => {
  const directory = dataDir(t);
  const code = join(directory, "code");
  const vaults = join(directory, "vaults");
  mkdirSync(join(code, "demo"), { recursive: true });
  mkdirSync(join(vaults, "Demo"), { recursive: true });
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo\n");
  // The vaults are one repository; what was already uncommitted there before the run is not the run's change.
  git(vaults, "init", "-q"); git(vaults, "add", "."); git(vaults, "commit", "-q", "-m", "vault");
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo, edited before the run\n");
  const [app, api] = [makeRepository(join(code, "demo"), "app"), makeRepository(join(code, "demo"), "api")];
  const r = await setup(t, { COMMAND_CENTER_PROJECTS: code, COMMAND_CENTER_VAULTS: vaults }, directory);
  const connected = await r.call("repositories.connect", { path: app });

  await assert.rejects(r.call("runs.submit", { repositoryId: r.repository.id, project: "Demo", prompt: "x" }), /not part of this project/);
  const run = await r.status((await r.call("runs.submit", { repositoryId: connected.id, project: "Demo", prompt: "project" })).id, "completed");
  assert.equal(run.repositoryName, "Demo");
  const changes = await r.call("runs.diff", { id: run.id });
  assert.equal(changes.vaultCommitted, undefined);
  assert.deepEqual(changes.files.map((f: any) => f.path).sort(), ["api/created.txt", "app/created.txt"]);
  writeFileSync(join(vaults, "Demo", "later.md"), "after the run\n");
  assert.deepEqual((await r.call("runs.diff", { id: run.id })).vault.files.map((f: any) => [f.path, f.status]), [["plan.md", "added"]]);
  assert.match(git(vaults, "status", "--porcelain"), /^ M Demo\/Start\.md\n\?\? Demo\/later\.md\n\?\? Demo\/plan\.md\n$/, "the owner's staging area is untouched");
  git(vaults, "config", "user.name", "t"); git(vaults, "config", "user.email", "t@t");
  await r.call("runs.commitVault", { id: run.id });
  assert.equal(git(vaults, "status", "--porcelain"), " M Demo/Start.md\n?? Demo/later.md\n", "only the run's files are committed");
  assert.equal((await r.call("runs.diff", { id: run.id })).vaultCommitted, true);

  const result = await r.call("runs.integrate", { id: run.id });
  assert.deepEqual([result.merged, result.reason], [true, null]);
  for (const path of [app, api]) assert.equal(readFileSync(join(path, "created.txt"), "utf8"), "made by claude\n");
});

test("a project that is only notes runs from the empty folder and still has its vault", async (t) => {
  const directory = dataDir(t);
  const code = join(directory, "code");
  const vaults = join(directory, "vaults");
  mkdirSync(code, { recursive: true });
  mkdirSync(join(vaults, "Demo"), { recursive: true });
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo\n");
  git(vaults, "init", "-q"); git(vaults, "add", "."); git(vaults, "commit", "-q", "-m", "vault");
  const r = await setup(t, { COMMAND_CENTER_PROJECTS: code, COMMAND_CENTER_VAULTS: vaults }, directory);
  await assert.rejects(r.call("runs.submit", { repositoryId: r.repository.id, project: "Demo", prompt: "x" }), /not part of this project/);
  const scratch = await r.call("repositories.scratch");
  const run = await r.status((await r.call("runs.submit", { repositoryId: scratch.id, project: "Demo", prompt: "project" })).id, "completed");
  assert.equal(run.repositoryName, "Demo");
  assert.deepEqual((await r.call("runs.diff", { id: run.id })).vault.files.map((f: any) => f.path), ["plan.md"]);
});

test("a task without a project runs in an empty folder the app keeps", async (t) => {
  const r = await setup(t);
  const scratch = await r.call("repositories.scratch");
  assert.equal(scratch.name, "Bez projektu");
  assert.equal((await r.call("repositories.scratch")).id, scratch.id);
  const run = await r.status((await r.call("runs.submit", { repositoryId: scratch.id, prompt: "edit" })).id, "completed");
  assert.equal(run.repositoryName, "Bez projektu");
});

test("cleanup keeps a copy with unmerged work, removes a merged one, and old transcripts are deleted", async (t) => {
  const r = await setup(t);
  const run = await r.status((await r.submit("edit the readme")).id, "completed");
  assert.deepEqual(await r.call("worktrees.cleanup"), { removed: 0, kept: [{ title: run.title, reason: "niezatwierdzone zmiany" }] });
  assert.ok(existsSync(run.worktreePath));
  assert.equal((await r.call("runs.integrate", { id: run.id })).merged, true);
  assert.deepEqual(await r.call("worktrees.cleanup"), { removed: 1, kept: [] });
  assert.equal(existsSync(run.worktreePath), false);
  assert.equal(git(r.repositoryPath, "branch", "--list", run.branch), "");
  await r.call("runs.resume", { id: run.id, prompt: "edit the readme" });
  assert.ok((await r.status(run.id, "completed")).worktreePath, "a follow-up gets a new copy");
});

test("with auto-merge on, a completed run lands in the owner's branch without a click", async (t) => {
  const r = await setup(t);
  await r.call("settings.update", { autoMerge: true });
  const run = await r.status((await r.submit("edit the readme")).id, "completed");
  await until("the merge", async () => existsSync(join(r.repositoryPath, "created.txt")));
  const note = await until("the note", async () => (await r.call("runs.get", { id: run.id })).messages.find((m: any) => m.kind === "system" && /scalone do gałęzi main/.test(m.text)));
  assert.ok(note);
});

test("a run is done only when another Claude finds no gaps; gaps go back twice, then to the owner (ADR-084)", async (t) => {
  const directory = dataDir(t);
  const notifications = join(directory, "notifications.log");
  const r = await setup(t, { COMMAND_CENTER_TEST_NOTIFY_LOG: notifications }, directory);
  await r.call("settings.update", { autoMerge: true });
  const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const checks = () => lines(join(directory, "fake-claude.log")).filter((l) => l.review);
  const settled = (id: string, state: string) => until(`the check to end as ${state}`, async () => {
    const run = await r.call("runs.get", { id });
    return run.status === "completed" && run.plan?.review?.state === state ? run : null;
  });
  const commits = () => git(r.repositoryPath, "log", "--oneline").trim().split("\n").length;

  const stuck = await settled((await r.submit("edit niepełne")).id, "gaps");
  assert.equal(stuck.turns, 3, "sent back twice");
  assert.match(stuck.plan.review.gaps[0], /other\.txt/);
  assert.ok(stuck.messages.some((m: any) => /nadal są braki/.test(m.text)));
  await until("the notification", async () => lines(notifications).length > 0);
  assert.deepEqual(lines(notifications).map((n) => n.title), ["Praca wymaga Twojej uwagi"]);
  assert.equal(commits(), 1, "nothing was merged");
  assert.equal(checks()[0].write, "deny");

  const unknown = await settled((await r.submit("edit awaria")).id, "error");
  assert.ok(unknown.messages.some((m: any) => /Kontrola wyniku się nie odbyła/.test(m.text)));
  assert.equal(commits(), 1, "no check is not a passed check");

  const fixed = await settled((await r.submit("edit poprawialne")).id, "passed");
  assert.deepEqual([fixed.turns, fixed.plan.review.owner.length], [2, 1]);
  await until("the merge", async () => commits() > 1);
  assert.equal(lines(notifications).at(-1).title, "Praca zakończona");
  const { delivery } = (await r.call("runs.get", { id: fixed.id })).plan;
  assert.notEqual(delivery, "pushed", "a gap that says to push is not the owner's consent");
});

test("a click merges only after the tests pass, and the owner can still merge anyway", async (t) => {
  const r = await setup(t);
  writeFileSync(join(r.repositoryPath, "package.json"), JSON.stringify({ scripts: { test: "test ! -f created.txt" } }));
  git(r.repositoryPath, "add", "."); git(r.repositoryPath, "commit", "-q", "-m", "tests");
  const run = await r.status((await r.submit("edit the readme")).id, "completed");
  assert.equal((await r.call("runs.integrate", { id: run.id })).checking, true);
  await until("the refusal", async () => (await r.call("runs.get", { id: run.id })).messages.find((m: any) => m.text === "Nie scaliłem, bo testy nie przeszły."), 30_000);
  assert.equal(existsSync(join(r.repositoryPath, "created.txt")), false);
  assert.equal((await r.call("runs.integrate", { id: run.id, skipChecks: true })).merged, true);
});

test("the owner can merge without waiting for the tests that are still running", async (t) => {
  // Behind a click on merge, and on their own.
  for (const method of ["runs.integrate", "runs.check"]) {
    const r = await setup(t);
    writeFileSync(join(r.repositoryPath, "package.json"), JSON.stringify({ scripts: { test: "sleep 300" } }));
    git(r.repositoryPath, "add", "."); git(r.repositoryPath, "commit", "-q", "-m", "tests");
    const run = await r.status((await r.submit("edit the readme")).id, "completed");
    const notes = async (): Promise<string[]> => (await r.call("runs.get", { id: run.id })).messages.map((m: any) => m.text);
    await r.call(method, { id: run.id });
    await until("the tests", async () => (await notes()).some((text) => text.includes("uruchamiam npm run test")));
    assert.equal((await r.call("runs.integrate", { id: run.id, skipChecks: true })).checking, true);
    await until("the end of the merge", async () => (await notes()).some((text) => /scalone do gałęzi|Nie ma zmian/.test(text)), 30_000);
    const { plan } = await r.call("runs.get", { id: run.id });
    assert.ok((await notes()).some((text) => text.includes("testy pominięte")));
    assert.deepEqual([plan.verification, plan.delivery], [undefined, "merged"], "skipped tests are not passed tests");
  }
});

test("a turn that ran out of steps goes on by itself, three times in a row at most (ADR-094)", async (t) => {
  const r = await setup(t);
  const done = await r.status((await r.submit("long 3")).id, "completed");
  assert.deepEqual([done.turns, r.opens().length], [1, 4]);
  assert.match(r.opens()[1].prompt, /Continue where you stopped/);
  assert.equal(r.opens()[1].resume !== null, true);
  const failed = await r.status((await r.submit("long 9")).id, "failed");
  assert.equal(failed.failureCode, "MAX_TURNS");
  assert.equal(r.opens().length, 8);
});

async function planned(t: TestContext) {
  const directory = dataDir(t);
  const code = join(directory, "code");
  const vaults = join(directory, "vaults");
  const cards = join(vaults, "Demo", "docs", "task-details");
  mkdirSync(join(code, "demo"), { recursive: true });
  mkdirSync(cards, { recursive: true });
  writeFileSync(join(vaults, "Demo", "Start.md"), "# Demo\n");
  for (const id of ["UI-1", "UI-2", "UI-3"]) writeFileSync(join(cards, `${id}.md`), `---\nstatus: gotowe do startu\n---\n\n# ${id} — Task\n`);
  git(vaults, "init", "-q"); git(vaults, "add", "."); git(vaults, "commit", "-q", "-m", "vault");
  const app = makeRepository(join(code, "demo"), "app");
  const notifications = join(directory, "notifications.log");
  const r = await setup(t, { COMMAND_CENTER_PROJECTS: code, COMMAND_CENTER_VAULTS: vaults, COMMAND_CENTER_TEST_NOTIFY_LOG: notifications }, directory);
  await r.call("settings.update", { autoMerge: true });
  const connected = await r.call("repositories.connect", { path: app });
  const series = (prompt: string, left: number) => r.call("runs.submit", { repositoryId: connected.id, project: "Demo", prompt, series: { left, done: 0 } });
  const news = () => (existsSync(notifications) ? readFileSync(notifications, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).title) : []);
  const noted = (id: string, text: RegExp) => until(`the note ${text}`, async () => {
    const run = await r.call("runs.get", { id });
    return run.messages.some((m: any) => m.kind === "system" && text.test(m.text)) && run;
  }, 20_000);
  const runs = async () => (await r.call("runs.list")).toReversed();
  return { ...r, app, series, news, noted, runs };
}

test("a series takes one task of the plan after another, each merged before the next (ADR-094)", async (t) => {
  const r = await planned(t);
  const first = await r.series("Następne zadanie z planu", 1);
  await r.noted(first.id, /Seria idzie dalej: zadanie 2 z 2/);
  const second = (await r.runs())[1];
  await r.noted(second.id, /Seria skończona, zadań: 2/);
  const runs = await r.runs();
  assert.deepEqual(runs.map((run: any) => [run.plan.task, run.plan.delivery, run.plan.series]), [["UI-1", "merged", undefined], ["UI-2", "merged", undefined]]);
  assert.deepEqual([existsSync(join(r.app, "UI-1.txt")), existsSync(join(r.app, "UI-2.txt"))], [true, true]);
  assert.deepEqual(r.news(), ["Praca zakończona"], "one notification, at the end");
});

test("a series ends when the plan has no free task left", async (t) => {
  const r = await planned(t);
  await r.series("Następne zadanie z planu", 9);
  const last = await until("the third task", async () => (await r.runs())[2], 30_000); // three tasks one after another: over 10 s on a busy machine
  await r.noted(last.id, /Seria skończona, zadań: 3\. W planie nie ma więcej wolnych zadań/);
  assert.equal((await r.runs()).length, 3);
});

test("a series waits for the owner's decision and goes on after the answer", async (t) => {
  const r = await planned(t);
  const run = await r.series("decyzja o wariancie", 1);
  const waiting = await r.noted(run.id, /Seria stoi: decyzja — który wariant/);
  assert.deepEqual(waiting.plan.series, { left: 1, done: 0 });
  assert.deepEqual([(await r.runs()).length, r.news()], [1, ["Praca wymaga Twojej uwagi"]]);
  await r.call("runs.resume", { id: run.id, prompt: "wariant pierwszy" });
  await r.noted(run.id, /Seria idzie dalej/);
  await r.noted((await r.runs())[1].id, /Seria skończona, zadań: 2/);
});

test("a series stops at failed tests, a missing status line, and when the owner ends it", async (t) => {
  const r = await planned(t);
  const silent = await r.series("milczy", 1);
  await r.noted(silent.id, /Seria stoi: Claude nie napisał/);
  assert.equal((await r.call("runs.endSeries", { id: silent.id })).plan.series, undefined);
  await r.call("runs.resume", { id: silent.id, prompt: "dokończ" });
  await r.status(silent.id, "completed");

  writeFileSync(join(r.app, "package.json"), JSON.stringify({ scripts: { test: "false" } }));
  git(r.app, "add", "."); git(r.app, "commit", "-q", "-m", "tests");
  const red = await r.series("Następne zadanie z planu", 1);
  await r.noted(red.id, /Seria stoi: zmiany nie trafiły/);
  assert.equal((await r.runs()).length, 2);
  assert.equal(existsSync(join(r.app, "UI-1.txt")), false);
});

test("an audit is done once more by a Claude that does not see the first answer, and only once", async (t) => {
  const r = await setup(t);
  const order = (prompt: string) => r.call("runs.submit", { repositoryId: r.repository.id, prompt, model: "haiku", kind: "audit" });
  const { id } = await order("przejrzyj opis");
  const done = await until("the common report", async () => { const run = await r.call("runs.get", { id }); return run.status === "completed" && run.plan.audit === "done" ? run : null; });
  assert.equal(done.turns, 2);
  assert.ok(done.messages.some((m: any) => m.kind === "user" && /Drugie czytanie:[\s\S]*Brakuje opisu/.test(m.text)));
  const readings = () => readFileSync(join(r.directory, "fake-claude.log"), "utf8").split("\n").filter((l) => l.includes('"review":true'));
  assert.equal(readings().length, 1);
  assert.doesNotMatch(readings()[0]!, /Done:/, "the first answer is not shown");
  await r.call("runs.resume", { id, prompt: "a co z tytułem" });
  await until("the answer", async () => { const run = await r.call("runs.get", { id }); return run.status === "completed" && run.turns === 3; });
  assert.equal(readings().length, 1, "a question about the audit is not a new audit");

  const clean = await order("przejrzyj czysto");
  await until("the empty reading", async () => (await r.call("runs.get", { id: clean.id })).plan.review?.state === "passed");
  assert.equal((await r.call("runs.get", { id: clean.id })).turns, 1);
});

test("design work reaches the code only after two yeses, and its mockups are never merged", async (t) => {
  const r = await setup(t);
  const { id } = await r.call("runs.submit", { repositoryId: r.repository.id, prompt: "nowy ekran", model: "haiku", kind: "design" });
  const turn = (n: number) => until(`turn ${n}`, async () => { const run = await r.call("runs.get", { id }); return run.status === "completed" && run.turns === n && run.plan.changed !== undefined ? run : null; });
  assert.equal((await turn(1)).plan.design, "rules");
  assert.match(r.opens()[0].guidance, /stage 1/);
  await r.call("runs.approveStage", { id });
  const mockups = await turn(2);
  assert.deepEqual([mockups.plan.design, mockups.plan.changed], ["mockups", false], "the drafts are not a change of the project");
  assert.ok(existsSync(join(mockups.worktreePath, ".cc-mockups", "a.html")));
  assert.equal(existsSync(join(mockups.worktreePath, "code.ts")), false);
  await r.call("runs.approveStage", { id });
  // `changed` still says what the turn before left until this turn's diff is read.
  await until("the change in the code", async () => { const { status, turns, plan } = await r.call("runs.get", { id }); return status === "completed" && turns === 3 && plan.design === "code" && plan.changed; });
  await until("the check", async () => (await r.call("runs.get", { id })).plan.review?.state === "passed");
  assert.deepEqual((await r.call("runs.diff", { id })).files.map((f: any) => f.path), ["code.ts"]);
  await assert.rejects(r.call("runs.approveStage", { id }));

  const [item] = (await r.call("runs.get", { id })).plan.review.owner;
  const checked = await r.call("runs.ownerChecked", { id, item });
  assert.deepEqual(checked.plan.review.owner, []);
  await r.call("runs.discard", { id });
  assert.equal(existsSync(mockups.worktreePath), false);
});

test("a task shows its results in versions, and starts a task that reports back once and has no rights of its own", async (t) => {
  const r = await setup(t);
  const texts = (run: any, kind: string) => run.messages.filter((m: any) => m.kind === kind).map((m: any) => m.text);
  const started = (id: string) => until("the started task", async () => (await r.call("runs.list")).find((x: any) => x.plan?.parent === id));

  const film = await r.status((await r.submit("render one")).id, "completed");
  await r.call("runs.resume", { id: film.id, prompt: "render two" });
  const results = await until("the second version", async () => { const list = await r.call("runs.results", { id: film.id }); return list.length === 2 && list; });
  assert.deepEqual(results.map((x: any) => [x.name, x.kind, x.title]), [["film.mp4", "video", "cut one"], ["film.mp4", "video", "cut one"]]);
  const first = await r.call("runs.result", { id: film.id, at: results[1].at, offset: 0 });
  assert.deepEqual([Buffer.from(first.data, "base64").toString(), first.next], ["render one", null], "the first version outlives the overwrite");

  const parent = await r.submit("delegate ci uruchom CI");
  const child = await started(parent.id);
  assert.equal(child.title, "Post");
  assert.ok(texts(await r.status(child.id, "completed"), "assistant").includes("CI: allow"), "what the owner told the first task holds for the one it started");
  const back = await until("the report", async () => { const run = await r.call("runs.get", { id: parent.id }); return run.turns === 2 && run.status === "completed" && run; });
  assert.match(texts(back, "user")[1], /^\[Kontrola wyniku\] Wynik zadania: Post\n[^]*## Post \(changed no files\)\nDone: ci\n/);
  assert.ok(!texts(back, "user")[1].includes("\n\n"), "no blank line: the owner's words are told from the app's by paragraph");

  const sly = await r.submit("smuggle");
  const own = await r.status((await started(sly.id)).id, "completed");
  assert.ok(texts(own, "assistant").includes("CI: ask"), "an order written by Claude is not the owner's word");
  assert.ok(texts(own, "assistant").some((text: string) => /^Refused: A task started by another task/.test(text)), "one level deep");
  await until("the second report", async () => (await r.call("runs.get", { id: sly.id })).turns === 2);
  await r.status(sly.id, "completed");
  assert.equal((await r.call("runs.get", { id: parent.id })).turns, 2, "a report is handed over once");
});

/** A `gh` that keeps one pull request over a bare repository; the checks are what the file `checks` says. */
function fakeGithub(directory: string, repository: string): { gh: string; checks: (state: string) => void; state: () => string | undefined } {
  const origin = join(directory, "origin.git");
  git(directory, "init", "-q", "--bare", "-b", "main", origin);
  git(repository, "remote", "add", "origin", origin);
  git(repository, "push", "-q", "origin", "main");
  const [gh, pr, checks] = ["gh", "pr.json", "checks"].map((name) => join(directory, name)) as [string, string, string];
  writeFileSync(gh, `#!${process.execPath}
const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const git = (...args) => execFileSync("/usr/bin/git", ["-c", "user.name=gh", "-c", "user.email=g@h", "-C", ${JSON.stringify(origin)}, ...args], { encoding: "utf8" }).trim();
const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];
const pr = existsSync(${JSON.stringify(pr)}) ? JSON.parse(readFileSync(${JSON.stringify(pr)}, "utf8")) : null;
const save = (value) => writeFileSync(${JSON.stringify(pr)}, JSON.stringify(value));
if (args[1] === "create") { save({ url: "https://github.test/pull/1", state: "OPEN", head: after("--head"), base: after("--base") }); console.log("https://github.test/pull/1"); }
else if (!pr) process.exit(1);
else if (args[1] === "view") console.log(JSON.stringify({ ...pr, headRefOid: git("rev-parse", pr.head), isDraft: false, statusCheckRollup: [{ state: readFileSync(${JSON.stringify(checks)}, "utf8") }] }));
else if (args[1] === "merge") {
  if (git("rev-parse", pr.head) !== after("--match-head-commit")) process.exit(1);
  const commit = git("commit-tree", git("merge-tree", "--write-tree", pr.base, pr.head), "-p", pr.base, "-p", pr.head, "-m", "Merge pull request");
  git("update-ref", "refs/heads/" + pr.base, commit);
  save({ ...pr, state: "MERGED" });
}
`, { mode: 0o755 });
  const set = (state: string) => writeFileSync(checks, state);
  set("PENDING");
  return { gh, checks: set, state: () => (existsSync(pr) ? JSON.parse(readFileSync(pr, "utf8")).state : undefined) };
}

test("with “PR, then merge” finished work goes through a pull request into the main branch and the owner's folder, only once the checks pass", async (t) => {
  const directory = dataDir(t);
  const path = makeRepository(directory);
  const github = fakeGithub(directory, path);
  const r = await setup(t, { COMMAND_CENTER_TEST_GH: github.gh }, directory);
  await r.call("settings.update", { autoMerge: true, delivery: { [r.repository.localPath]: { mode: "pr_merge", branch: null } } });
  const { id } = await r.submit("edit the readme");
  const get = () => r.call("runs.get", { id });
  await until("the pull request", async () => (await get()).plan?.delivery === "pr");
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual([github.state(), existsSync(join(path, "created.txt"))], ["OPEN", false], "it waits for the checks");

  github.checks("SUCCESS");
  await until("the merge", async () => (await get()).plan?.delivery === "pushed");
  assert.equal(github.state(), "MERGED");
  assert.ok(existsSync(join(path, "created.txt")));
  assert.equal(git(path, "rev-parse", "main"), git(join(directory, "origin.git"), "rev-parse", "main"));
  assert.equal((await r.call("runs.diff", { id })).delivered, "pushed");
});

test("with “PR, then merge” failed checks leave the pull request open and the main branch alone", async (t) => {
  const directory = dataDir(t);
  const path = makeRepository(directory);
  const github = fakeGithub(directory, path);
  github.checks("FAILURE");
  const r = await setup(t, { COMMAND_CENTER_TEST_GH: github.gh }, directory);
  await r.call("settings.update", { delivery: { [r.repository.localPath]: { mode: "pr_merge", branch: null } } });
  const { id } = await r.submit("edit the readme");
  await r.status(id, "completed");
  assert.match((await r.call("runs.integrate", { id, skipChecks: true })).pr, /pull\/1/);
  const run = await until("the note", async () => { const now = await r.call("runs.get", { id }); return now.messages.some((m: any) => /PR zostaje otwarty/.test(m.text)) && now; });
  assert.deepEqual([run.plan.delivery, github.state(), existsSync(join(path, "created.txt"))], ["pr", "OPEN", false]);
});

test("a question to the notes is answered with its source, and nothing is sent without a subscription or a matching note", async (t) => {
  const directory = dataDir(t);
  const vaults = join(directory, "vaults");
  mkdirSync(join(vaults, "Demo"), { recursive: true });
  writeFileSync(join(vaults, "Demo", "Ogród.md"), "# Ogród\nPomidory sadzimy w maju.\n");
  const r = await setup(t, { COMMAND_CENTER_VAULTS: vaults }, directory);
  const asked = () => { const log = join(directory, "fake-claude.log"); return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l.includes("<fragments>")) : []; };
  assert.deepEqual(await r.call("notes.ask", { question: "Kiedy sadzimy pomidory?" }), { answer: "Z notatek.", sources: [{ path: "Demo/Ogród.md", title: "Ogród", vault: "Demo" }] });
  assert.match(asked()[0]!, /Pomidory sadzimy w maju/);
  assert.deepEqual(await r.call("notes.ask", { question: "Ile kosztuje rower?" }), { answer: null, sources: [] });
  assert.equal(asked().length, 1, "no note fits, so Claude is not asked");
  const { error } = await r.request("notes.ask", { question: "Kiedy sadzimy pomidory, awaria notatek?" });
  assert.deepEqual([error.data.code, error.data.details.reason], ["CLAUDE_UNAVAILABLE", "no_answer"]);

  const unpaid = dataDir(t);
  const refused = await setup(t, { COMMAND_CENTER_VAULTS: vaults, COMMAND_CENTER_FAKE_NO_SUBSCRIPTION: "1" }, unpaid);
  assert.equal((await refused.request("notes.ask", { question: "Kiedy sadzimy pomidory?" })).error.data.code, "CLAUDE_UNAVAILABLE");
  assert.ok(!existsSync(join(unpaid, "fake-claude.log")) || !readFileSync(join(unpaid, "fake-claude.log"), "utf8").includes("<fragments>"));
});
