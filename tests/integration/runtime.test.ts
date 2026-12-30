import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  assert.equal((await first.call("settings.get")).language, "pl", "a database that never stored a language opens in Polish");
  await first.call("settings.update", { language: "en" });
  const kids = await first.child();
  await first.call("runtime.shutdown");
  assert.deepEqual(await waitForExit([first.pid, first.hostPid, ...kids], 6_000), []);
  const second = await start(t, directory);
  assert.equal(second.status.previousShutdown, "clean");
  assert.equal(second.status.reapedProcesses, 0);
  assert.deepEqual(await second.call("repositories.list"), [connected]);
  assert.equal((await second.call("settings.get")).language, "en");
  await second.call("workflow.save", { project: null, stage: "title", settings: { enabled: true, format: "{id} {title}" }, basedOn: 0 });
  assert.match((await second.call("workflow.get")).versions[0].note, /: change$/, "the runtime itself writes in English again");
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

test("changing one setting leaves the others", async (t) => {
  const r = await start(t, dataDir(t));
  const kept = { writeFolders: ["/tmp/notes"], delivery: { "/tmp/repo": { mode: "pr" as const, branch: null } } };
  await r.call("settings.update", kept);
  const after = await r.call("settings.update", { autoMerge: true });
  assert.deepEqual({ writeFolders: after.writeFolders, delivery: after.delivery }, kept);
});

test("a mailbox is stored only after its password came from the host, and the password is asked for once", async (t) => {
  const directory = dataDir(t);
  const r = await start(t, directory);
  const mailbox = { address: "kontakt@zielnik.example", imapHost: "imap.example.com", smtpHost: "smtp.example.com" };
  const asked = () => r.messages.filter((m) => m.method === "host.secret");
  const connect = async (value: string | null) => {
    const before = asked().length;
    const id = r.send("mail.connect", { project: "Zielnik", mailbox });
    const ask = await waitFor("the question to the host", () => asked()[before]);
    assert.deepEqual(Object.keys(ask.params).sort(), ["id", "name"]);
    assert.equal(ask.params.name, "mail:kontakt@zielnik.example");
    await r.call("runtime.secret", { id: ask.params.id, value });
    return waitFor("the answer", () => r.messages.find((m) => m.id === id));
  };
  assert.equal((await connect(null)).error.data.details.reason, "mail_auth");
  assert.deepEqual((await r.call("settings.get")).mailboxes, {});
  assert.equal((await connect("synthetic-password")).error, undefined);
  assert.deepEqual((await r.call("settings.get")).mailboxes, { Zielnik: mailbox });

  const questions = asked().length;
  assert.deepEqual(await r.call("mail.folders", { project: "Zielnik" }), []);
  await r.call("mail.send", { project: "Zielnik", draft: { to: ["ktos@example.com"], cc: [], subject: "Temat", text: "Treść" } });
  assert.equal(asked().length, questions);
  assert.equal((await r.request("mail.send", { project: "Zielnik", draft: { to: ["not an address"], cc: [], subject: "", text: "x" } })).error.code, -32602);
  assert.equal((await r.request("mail.folders", { project: "Inny" })).error.data.code, "NOT_FOUND");

  const db = new DatabaseSync(join(directory, "data", "command-center.db"), { readOnly: true });
  t.after(() => db.close());
  const sent = db.prepare("SELECT details_json FROM audit_records WHERE action = 'mail.sent'").all();
  assert.deepEqual(sent.map((row) => JSON.parse(String(row["details_json"]))), [{ project: "Zielnik", recipients: 1, reply: false }]);
  // Nothing of the owner's stays behind: neither the password nor a word of the letter.
  const everything = JSON.stringify(db.prepare("SELECT * FROM audit_records").all()) + JSON.stringify(db.prepare("SELECT * FROM application_settings").all());
  for (const secret of ["synthetic-password", "ktos@example.com", "Temat", "Treść"]) assert.ok(!everything.includes(secret), secret);

  await r.call("mail.disconnect", { project: "Zielnik" });
  assert.deepEqual((await r.call("settings.get")).mailboxes, {});
});

test("an analytics source is stored only after its key came from the host, and the key stays out of the database", async (t) => {
  const directory = dataDir(t);
  const r = await start(t, directory);
  const key = JSON.stringify({ type: "service_account", client_email: "reader@demo.example", private_key: "synthetic-private-key ".repeat(100) });
  const connect = async (value: string | null) => {
    const before = r.messages.filter((m) => m.method === "host.secret").length;
    const id = r.send("analytics.connect", { project: "Zielnik", origin: "https://api.demo.example" });
    const ask = await waitFor("the question to the host", () => r.messages.filter((m) => m.method === "host.secret")[before]);
    assert.equal(ask.params.name, "analytics:https://api.demo.example");
    await r.call("runtime.secret", { id: ask.params.id, value });
    return waitFor("the answer", () => r.messages.find((m) => m.id === id));
  };
  assert.equal((await connect(null)).error.data.details.reason, "analytics_key");
  assert.deepEqual((await r.call("settings.get")).analytics, {});
  assert.equal((await connect(key)).error, undefined, "a key of a real key's length passes");
  assert.deepEqual((await r.call("settings.get")).analytics, { Zielnik: { origin: "https://api.demo.example", account: "reader@demo.example" } });
  assert.deepEqual((await r.call("analytics.report", { project: "Zielnik", days: 28 })).days, []);
  assert.equal((await r.request("analytics.report", { project: "Zielnik", days: 30 })).error.code, -32602);
  for (const origin of ["http://api.demo.example", "https://api.demo.example/v1", "https://user@api.demo.example"]) {
    assert.equal((await r.request("analytics.connect", { project: "Zielnik", origin })).error.code, -32602, origin);
  }

  const db = new DatabaseSync(join(directory, "data", "command-center.db"), { readOnly: true });
  t.after(() => db.close());
  const everything = JSON.stringify(db.prepare("SELECT * FROM audit_records").all()) + JSON.stringify(db.prepare("SELECT * FROM application_settings").all());
  assert.ok(!everything.includes("synthetic-private-key"));

  await r.call("analytics.disconnect", { project: "Zielnik" });
  assert.deepEqual((await r.call("settings.get")).analytics, {});
});
