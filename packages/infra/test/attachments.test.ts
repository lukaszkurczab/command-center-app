import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AppError } from "@command-center/core";
import type { SpawnOptions } from "../src/process/child-processes.ts";
import { Attachments, safeName } from "../src/mail/attachments.ts";

/** Stand-ins for ClamAV: the scanner goes by the file's words. Nothing is really opened. */
function setup(t: TestContext, installed = true) {
  const root = mkdtempSync(join(tmpdir(), "cc-attachments-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const program = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  const updater = (code: number) => program("freshclam", `exit ${code}`);
  if (installed) {
    updater(0);
    program("clamscan", `for f; do :; done
if grep -q virus "$f"; then echo "$f: Eicar-Test FOUND"; exit 1; fi
if grep -q broken "$f"; then echo "$f: OK"; exit 2; fi
echo "$f: OK"`);
  }
  const opened: string[][] = [];
  const children = {
    spawn: async (options: SpawnOptions) => {
      const isOpen = options.command === "/usr/bin/open";
      if (isOpen) opened.push([...options.args]);
      const child = spawn(isOpen ? "/usr/bin/true" : options.command, options.args, { env: options.env });
      options.onStarted?.(child);
      return child;
    },
  };
  const attachments = new Attachments(children, root, [bin]);
  return { attachments, opened, updater, kept: () => readdirSync(join(root, "attachments")), mark: join(root, "clamav", "updated") };
}
const reason = (expected: string) => (e: unknown) => e instanceof AppError && e.details?.["reason"] === expected;

test("a clean document is opened, and a clean file that could run is only shown in Finder", async (t) => {
  const { attachments, opened } = setup(t);
  assert.deepEqual(await attachments.open("../faktura.pdf", Buffer.from("fine")), { state: "opened" });
  assert.equal(readFileSync(opened[0]![0]!, "utf8"), "fine");
  assert.match(opened[0]![0]!, /\/attachments\/[0-9a-f-]{36}\/_faktura\.pdf$/);
  for (const name of ["setup.command", "report.zip", "page.html", "bez-kropki"]) assert.deepEqual(await attachments.open(name, Buffer.from("fine")), { state: "shown" }, name);
  assert.ok(opened.slice(1).every(([flag]) => flag === "-R"));
});

test("what is infected or could not be checked is neither opened nor kept", async (t) => {
  const { attachments, opened, kept } = setup(t);
  assert.deepEqual(await attachments.open("a.pdf", Buffer.from("virus")), { state: "refused", threat: "Eicar-Test" });
  await assert.rejects(attachments.open("a.pdf", Buffer.from("broken")), reason("mail_scan_failed"));
  assert.deepEqual([opened, kept()], [[], []]);
  const missing = setup(t, false);
  await assert.rejects(missing.attachments.open("a.pdf", Buffer.from("fine")), reason("mail_scanner_missing"));
  assert.deepEqual(missing.opened, []);
});

test("signatures that cannot be renewed serve for a week, and without any nothing opens", async (t) => {
  const { attachments, updater, mark } = setup(t);
  updater(1);
  await assert.rejects(attachments.open("a.pdf", Buffer.from("fine")), reason("mail_signatures"));
  assert.ok(!existsSync(mark));
  const aged = (days: number) => { const at = new Date(Date.now() - days * 86_400_000); writeFileSync(mark, ""); utimesSync(mark, at, at); };
  aged(3);
  assert.deepEqual(await attachments.open("a.pdf", Buffer.from("fine")), { state: "opened" });
  aged(8);
  await assert.rejects(attachments.open("a.pdf", Buffer.from("fine")), reason("mail_signatures"));
});

test("a sender's file name cannot leave the folder, hide the file or disguise its ending", () => {
  assert.equal(safeName("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(safeName(".zshrc"), "zshrc");
  assert.equal(safeName("faktura\u202Efdp.exe"), "faktura_fdp.exe");
  assert.equal(safeName(`${"a".repeat(300)}.pdf`).endsWith("a.pdf"), true);
  assert.equal(safeName(""), "zalacznik");
});
