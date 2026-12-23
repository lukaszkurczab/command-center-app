import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { GitWorktrees } from "../src/claude/worktrees.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const runner = { run: async (cwd: string, args: readonly string[]) => ({ stdout: execFileSync("/usr/bin/git", [...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), truncated: false }) };

test("a monorepo copy resolves a workspace package to the copy, not to the owner's folder", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const write = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  write(".gitignore", "node_modules/\n");
  write("packages/core/package.json", "{}");
  write("packages/app/package.json", "{}");
  git(repo, "init", "-q"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  write("node_modules/dep/index.js", "");
  mkdirSync(join(repo, "packages/app/node_modules/@ws"), { recursive: true });
  symlinkSync("../../../core", join(repo, "packages/app/node_modules/@ws/core"));
  symlinkSync("../../../node_modules/dep", join(repo, "packages/app/node_modules/dep"));

  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const made = await trees.create(repo, "12345678", "repo");
  assert.equal(realpathSync(join(made.path, "packages/app/node_modules/@ws/core")), join(made.path, "packages/core"));
  assert.equal(realpathSync(join(made.path, "packages/app/node_modules/dep/index.js")), join(made.path, "node_modules/dep/index.js"));
  assert.equal(git(made.path, "status", "--porcelain"), "");
  await trees.remove({ repositoryPath: repo, worktreePath: made.path, branch: made.branch });
  assert.equal(existsSync(made.path), false);
  assert.ok(existsSync(join(repo, "packages/app/node_modules/@ws/core")), "the owner's links stay");
});

test("a start cut off half-way can be repeated, but never over changes", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q"); git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const { path } = await trees.create(repo, "12345678", "repo");
  mkdirSync(join(path, "node_modules/half"), { recursive: true });
  await trees.create(repo, "12345678", "repo");
  assert.equal(existsSync(join(path, "node_modules")), false);
  writeFileSync(join(path, "work.txt"), "");
  await assert.rejects(trees.create(repo, "12345678", "repo"));
  assert.ok(existsSync(join(path, "work.txt")));
});

test("removing or discarding an older copy, whose node_modules is a link, leaves the owner's dependencies", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q"); git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  for (const [id, way] of [["11111111", "remove"], ["22222222", "discard"]] as const) {
    const made = await trees.create(repo, id, "repo");
    mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
    symlinkSync(join(repo, "node_modules"), join(made.path, "node_modules"));
    await trees[way]({ repositoryPath: repo, worktreePath: made.path, branch: made.branch });
    assert.equal(existsSync(made.path), false);
    assert.ok(existsSync(join(repo, "node_modules/dep")), way);
    rmSync(join(repo, "node_modules"), { recursive: true });
  }
});

test("two reads of the changes at once do not trip over git's index lock", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q"); git(root, "commit", "-q", "--allow-empty", "-m", "first");
  for (let i = 0; i < 40; i++) writeFileSync(join(root, `f${i}.txt`), "x".repeat(10_000));
  const slow = { run: (cwd: string, args: readonly string[]) => promisify(execFile)("/usr/bin/git", [...args], { cwd }).then((r) => ({ stdout: r.stdout, truncated: false })) };
  const worktrees = new GitWorktrees(slow as never, root);
  const reads = await Promise.all(Array.from({ length: 8 }, () => worktrees.diff(root, "HEAD")));
  assert.deepEqual(reads.map((r) => r.files.length), Array(8).fill(40));
});

test("discard removes a dirty copy and its branch, and only a copy the app made", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q"); git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const made = await trees.create(repo, "12345678", "repo");
  writeFileSync(join(made.path, "new.txt"), "x");
  await assert.rejects(trees.discard({ repositoryPath: repo, worktreePath: repo, branch: made.branch }), /Not a copy/);
  await assert.rejects(trees.discard({ repositoryPath: repo, worktreePath: made.path, branch: "main" }), /Not a copy/);
  await trees.discard({ repositoryPath: repo, worktreePath: made.path, branch: made.branch });
  assert.equal(existsSync(made.path), false);
  assert.equal(git(repo, "branch", "--list", made.branch), "");
});
