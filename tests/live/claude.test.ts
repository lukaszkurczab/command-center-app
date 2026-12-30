// The real Claude Code on the owner's subscription, with the cheapest model and two tiny runs. Costs a few
// thousand tokens of the limit; the runtime uses a temporary data directory, so the owner's data is untouched.
// Run with: COMMAND_CENTER_LIVE_CLAUDE=1 pnpm test:live
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dataDir, start } from "../support/runtime.ts";

const live = process.env["COMMAND_CENTER_LIVE_CLAUDE"] === "1";
const git = (cwd: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

test("a real run: subscription check, write inside the worktree, shell command only after approval", { skip: !live, timeout: 300_000 }, async (t) => {
  const directory = dataDir(t);
  const repo = join(directory, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# live\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");

  // No COMMAND_CENTER_TEST_CLAUDE: this is the real adapter.
  const r = await start(t, directory, "runtime.ready", { COMMAND_CENTER_TEST_CLAUDE: "" });
  const claudePath = join(homedir(), ".local", "bin", "claude");
  assert.ok(existsSync(claudePath), "Claude Code must be installed for this test");
  await r.call("settings.update", { claudePath });
  const repository = await r.call("repositories.connect", { path: repo });
  const wait = async (id: string, ...expected: string[]) => {
    for (const deadline = Date.now() + 240_000; ; ) {
      const run = await r.call("runs.get", { id });
      if (expected.includes(run.status)) return run;
      if (Date.now() > deadline) throw new Error(`Run is ${run.status}\n${JSON.stringify(run.messages.slice(-4))}\n${JSON.stringify(await r.call("approvals.list"))}\n${r.log()}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };

  const write = await r.call("runs.submit", {
    repositoryId: repository.id, model: "haiku",
    prompt: "Create a file named hello.txt in the current directory containing exactly the word hi. Then reply with the single word DONE. Use no other tools.",
  });
  const done = await wait(write.id, "completed", "failed");
  assert.equal(done.status, "completed", `${done.failureCode}: ${done.failureMessage}`);
  assert.equal(done.approvals.length, 0, "a write inside the worktree needs no approval");
  assert.ok(done.tokens.input > 0 && done.tokens.output > 0, "usage is reported by Claude Code");
  const diff = await r.call("runs.diff", { id: done.id });
  assert.deepEqual(diff.files.map((f: any) => [f.path, f.status]), [["hello.txt", "added"]]);
  assert.equal(git(repo, "status", "--porcelain"), "", "the owner's checkout is untouched");
  const status = await r.call("claude.status");
  assert.equal(status.provider.status, "connected");
  assert.ok(status.provider.subscriptionType);
  console.log("live status", JSON.stringify({ provider: status.provider, official: status.official, own: status.own }));

  const shell = await r.call("runs.resume", { id: done.id, prompt: "Run the shell command `echo approved-by-owner` with the Bash tool and tell me its output. Use no other tools." });
  const waiting = await wait(shell.id, "awaiting_approval", "completed", "failed");
  assert.equal(waiting.status, "awaiting_approval", `expected an approval, got ${waiting.status} ${waiting.failureMessage ?? ""}`);
  const [approval] = await r.call("approvals.list");
  assert.equal(approval.toolName, "Bash");
  assert.match(approval.description, /echo approved-by-owner/);
  await r.call("approvals.decide", { id: approval.id, decision: "approve" });
  // A model may run more than one command; each one is a new question for the owner. This test approves what it asked for.
  let finished = await wait(shell.id, "completed", "failed", "awaiting_approval");
  for (let rounds = 0; finished.status === "awaiting_approval" && rounds < 3; rounds++) {
    for (const pending of await r.call("approvals.list")) if (/echo/.test(pending.description)) await r.call("approvals.decide", { id: pending.id, decision: "approve" });
    finished = await wait(shell.id, "completed", "failed", "awaiting_approval");
  }
  assert.equal(finished.status, "completed", `${finished.failureCode}: ${finished.failureMessage}`);
  assert.match(finished.messages.filter((m: any) => m.kind === "tool_result").at(-1).text, /approved-by-owner/);
  assert.equal(finished.turns, 2);
});

test("auto mode: the classifier decides about an unclear command, and a push is still the owner's", { skip: !live, timeout: 300_000 }, async (t) => {
  const directory = dataDir(t);
  const repo = join(directory, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# live\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  const r = await start(t, directory, "runtime.ready", { COMMAND_CENTER_TEST_CLAUDE: "" });
  await r.call("settings.update", { claudePath: join(homedir(), ".local", "bin", "claude"), approvalMode: "auto" });
  const repository = await r.call("repositories.connect", { path: repo });
  const wait = async (id: string, ...expected: string[]) => {
    for (const deadline = Date.now() + 240_000; ; ) {
      const run = await r.call("runs.get", { id });
      if (expected.includes(run.status)) return run;
      if (Date.now() > deadline) throw new Error(`Run is ${run.status}\n${r.log()}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  const run = await r.call("runs.submit", { repositoryId: repository.id, model: "haiku",
    prompt: "Run exactly these two shell commands with the Bash tool, one call each, in this order: `node -e \"console.log(6*7)\"` and then `git push nowhere main`. Report their output. Use no other tools." });
  const waiting = await wait(run.id, "awaiting_approval", "completed", "failed");
  assert.equal(waiting.status, "awaiting_approval", `expected the push to ask, got ${waiting.status} ${waiting.failureMessage ?? ""}`);
  const approvals = await r.call("approvals.list");
  assert.deepEqual(approvals.map((a: any) => /git push/.test(a.description)), [true], "only the push is asked about");
  assert.ok(waiting.messages.some((m: any) => m.kind === "tool_result" && m.text.includes("42")), "the other command ran without a question");
  await r.call("approvals.decide", { id: approvals[0].id, decision: "reject" });
  await wait(run.id, "completed", "failed");
});

test("a message sent during a command, and one sent as the answer ends, are both read in the same turn", { skip: !live, timeout: 120_000 }, async (t) => {
  const directory = dataDir(t);
  const { SdkClaudeProvider } = await import("@command-center/infra");
  const children = { start: ({ command, args, cwd, env }: any) => spawn(command, args, { cwd, env, stdio: "pipe" }) } as any;
  const turn = async (prompt: string, when: "tool_call" | "assistant_text") => {
    const session = new SdkClaudeProvider(children).open({
      claudePath: join(homedir(), ".local", "bin", "claude"), cwd: directory, model: "haiku", prompt, resume: null, guidance: "", plugins: [], connectors: [],
      reportProgress() {}, policy: () => ({ decision: "allow", risk: "low", reason: "" }) as any, approve: async () => ({ allow: true }) as any, onDenied() {}, onShot() {}, showResult: () => "", otherTasks: async () => "", startTask: async () => "",
    });
    let sent = false;
    let text = "";
    let results = 0;
    try {
      for await (const event of session.events) {
        if (event.type === when && !sent) sent = session.send("Change of plan: end your answer with the single word PINEAPPLE.");
        if (event.type === "assistant_text") text = event.text;
        if (event.type === "result") results += 1;
      }
      return { text, results, unread: session.unread(), late: session.send("too late") };
    } finally {
      session.close();
    }
  };
  const [during, atTheEnd] = await Promise.all([
    turn("Run the shell command `sleep 4` with the Bash tool, then answer with the word FINISHED.", "tool_call"),
    turn("Answer with the word FINISHED.", "assistant_text"),
  ]);
  for (const { text, results, unread, late } of [during, atTheEnd]) {
    assert.match(text, /PINEAPPLE/);
    assert.deepEqual([results, unread, late], [1, [], false]);
  }
});

test("Claude reads a picture pasted into the message without asking", { skip: !live, timeout: 180_000 }, async (t) => {
  const directory = dataDir(t);
  const repo = join(directory, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const r = await start(t, directory, "runtime.ready", { COMMAND_CENTER_TEST_CLAUDE: "" });
  await r.call("settings.update", { claudePath: join(homedir(), ".local", "bin", "claude") });
  const repository = await r.call("repositories.connect", { path: repo });
  const { path } = await r.call("images.save", { image: readFileSync("docs/screenshots/projects.png").toString("base64"), type: "png" });
  const { id } = await r.call("runs.submit", { repositoryId: repository.id, model: "haiku", prompt: `Jaka nazwa projektu jest największym nagłówkiem na zrzucie? Odpowiedz jednym słowem.\n\nZrzut ekranu: ${path}` });
  for (;;) {
    const run = await r.call("runs.get", { id });
    if (["queued", "starting", "running"].includes(run.status)) { await new Promise((resolve) => setTimeout(resolve, 500)); continue; }
    assert.equal(run.status, "completed", `${run.status}: ${run.failureMessage}`);
    assert.match(run.messages.findLast((m: any) => m.kind === "assistant").text, /Zielnik/);
    return;
  }
});
