import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AppError } from "@command-center/core";
import { createLogger, directoryInspector, executableInspector, inputReader, parseStatus, type ProcessInfo, signalGroup, survivingMembers } from "../src/index.ts";
import { gitDir, tempDir } from "./helpers.ts";

const reason = (expected: string) => (e: unknown) => e instanceof AppError && e.details?.["reason"] === expected;

test("working directories are canonical git repositories below home", (t) => {
  const root = tempDir(t);
  const repo = gitDir(root, "repo");
  symlinkSync(repo, join(root, "link"));
  assert.equal(directoryInspector.inspectGitDirectory(join(root, "link")).realPath, realpathSync(repo));
  mkdirSync(join(root, "plain"));
  writeFileSync(join(root, "file"), "");
  for (const [path, expected] of [
    ["repo", "not_absolute"], [join(root, "none"), "not_found"], [join(root, "file"), "not_a_directory"],
    [join(root, "plain"), "not_a_git_repository"], [homedir(), "too_broad"], [dirname(homedir()), "too_broad"], ["/", "too_broad"],
  ] as const) assert.throws(() => directoryInspector.inspectGitDirectory(path), reason(expected), path);
});

test("the claude path must be an executable file", (t) => {
  const file = join(tempDir(t), "claude");
  writeFileSync(file, "");
  assert.throws(() => executableInspector.assertExecutable(file), reason("not_executable"));
  assert.throws(() => executableInspector.assertExecutable(dirname(file)), reason("not_executable"));
  chmodSync(file, 0o755);
  executableInspector.assertExecutable(file);
});

test("reaping never touches a process that merely reuses the PID", () => {
  const child = { pid: 100, spawnedAt: 10_400, processStartedAt: 10_000, instanceLastSeenAt: 60_000 };
  const p = (pid: number, pgid: number, startedAt: number): ProcessInfo => ({ pid, pgid, startedAt });
  const [leader, descendant] = [p(100, 100, 10_000), p(101, 100, 20_000)];
  assert.deepEqual(survivingMembers(child, [leader, descendant, p(7, 7, 1)]), [leader, descendant]);
  assert.deepEqual(survivingMembers(child, [descendant]), [descendant], "leader gone, descendant left");
  assert.deepEqual(survivingMembers(child, [p(100, 100, 99_000)]), [], "PID reused by a new group");
  assert.deepEqual(survivingMembers(child, [p(100, 55, 10_000)]), [], "not a group leader");
  assert.deepEqual(survivingMembers(child, [p(101, 100, 99_000)]), [], "group created after our runtime died");
  const unknownStart = { ...child, processStartedAt: null };
  assert.deepEqual(survivingMembers(unknownStart, [leader]), [leader]);
  assert.deepEqual(survivingMembers(unknownStart, [p(100, 100, 30_000)]), []);
});

test("refuses to signal special process groups", () => {
  for (const pgid of [1, 0, -1]) assert.throws(() => signalGroup(pgid, "SIGKILL"), /Refusing/);
});

test("logs are one JSON object per line and respect the level", () => {
  const lines: string[] = [];
  const logger = createLogger((l) => lines.push(l), "info", { component: "x" });
  logger.debug("hidden");
  logger.error("failed", { error: new Error("multi\nline") });
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.trimEnd().includes("\n"), false);
  const entry = JSON.parse(lines[0]!);
  assert.deepEqual([entry.level, entry.msg, entry.component, entry.error.message], ["error", "failed", "x", "multi\nline"]);
});

test("job input is a readable text file of limited size", (t) => {
  const root = tempDir(t);
  const write = (name: string, content: string | Buffer) => { writeFileSync(join(root, name), content); return join(root, name); };
  const read = (path: string) => inputReader.read({ kind: "file", path });
  assert.deepEqual(read(write("build.log", "zażółć\n")), { text: "zażółć\n", title: "build.log" });
  mkdirSync(join(root, "dir"));
  execFileSync("/usr/bin/mkfifo", [join(root, "pipe")]);
  for (const [path, expected] of [
    ["build.log", "not_absolute"], [join(root, "none"), "file_not_found"], [join(root, "dir"), "not_a_file"], [join(root, "pipe"), "not_a_file"],
    [write("binary", Buffer.from([1, 0, 2])), "not_text"], [write("empty", " \n"), "empty"], [write("big", "x".repeat(1_000_001)), "too_large"],
  ] as const) assert.throws(() => read(path), reason(expected), path);
  assert.equal(inputReader.read({ kind: "text", text: `${"t".repeat(200)}\nsecond` }).title.length, 80);
});

test("reads git status, including renames and names with spaces", () => {
  assert.deepEqual(parseStatus(" M src/a b.ts\0R  new.ts\0old.ts\0?? zażółć.md\0 D gone.ts\0A  added.ts\0"), [
    { path: "src/a b.ts", status: "modified" }, { path: "new.ts", status: "renamed" }, { path: "zażółć.md", status: "added" },
    { path: "gone.ts", status: "deleted" }, { path: "added.ts", status: "added" },
  ]);
  assert.deepEqual(parseStatus(""), []);
});
