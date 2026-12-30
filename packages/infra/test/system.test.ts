import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AppError } from "@command-center/core";
import { createLogger, directoryInspector, executableInspector, type ProcessInfo, signalGroup, survivingMembers } from "../src/index.ts";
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
