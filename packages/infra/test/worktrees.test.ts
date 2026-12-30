import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

test("a whole-project run starts with the project's rules in its folder, and the folder goes with its last repository and what the run wrote in it", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repos = ["app", "api"].map((name) => ({ name, path: join(root, name) }));
  for (const repo of repos) { mkdirSync(repo.path); git(repo.path, "init", "-q"); git(repo.path, "commit", "-q", "--allow-empty", "-m", "first"); }
  writeFileSync(join(root, "rules.md"), "# Zasady\n");
  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const made = await trees.createWorkspace(repos, "12345678", "Project", join(root, "rules.md"));
  assert.match(readFileSync(join(made.path, "AGENTS.md"), "utf8"), /^Copy of .*rules\.md.*\n\n# Zasady\n$/);
  assert.equal(existsSync(join((await trees.createWorkspace(repos, "87654321", "Project", join(root, "none.md"))).path, "AGENTS.md")), false);
  writeFileSync(join(made.path, "film.mp4"), ""); // a run may write beside its copies
  const discard = (repo: (typeof repos)[number]) => trees.discard({ repositoryPath: repo.path, worktreePath: join(made.path, repo.name), branch: made.branch });
  await discard(repos[0]!);
  assert.equal(existsSync(join(made.path, "film.mp4")), true, "another copy still works in the folder");
  await discard(repos[1]!);
  assert.equal(existsSync(made.path), false);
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

test("with a stage branch, a run starts from it and is merged into it without touching the branch the owner is on", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "init", "-q", "-b", "main"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  git(repo, "checkout", "-q", "-b", "stage");
  writeFileSync(join(repo, "stage.txt"), "stage\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "stage work");
  git(repo, "checkout", "-q", "main");
  const main = git(repo, "rev-parse", "main");

  const trees = new GitWorktrees(runner as never, join(root, "trees"), () => "stage");
  const made = await trees.create(repo, "12345678", "repo");
  assert.ok(existsSync(join(made.path, "stage.txt")), "the copy starts from the stage branch");
  writeFileSync(join(made.path, "a.txt"), "mine\n");
  const options = { repositoryPath: repo, worktreePath: made.path, branch: made.branch, baseCommit: made.baseCommit };
  const result = await trees.integrate({ ...options, message: "mine" });
  assert.deepEqual([result.merged, result.target], [true, "stage"]);
  assert.equal(git(repo, "rev-parse", "stage").trim(), result.commit);
  assert.equal(git(repo, "rev-parse", "main"), main, "main did not move");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "a\n", "the owner's folder is untouched");
  assert.equal(await trees.isMerged(options), true);
  assert.equal(await trees.removalBlocker(options), null);
  assert.equal(await trees.currentBranch(repo), "stage");
});

test("when the target branch went on, the run's changes are moved onto it and then merge; a conflict changes nothing", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.name", "t"); git(repo, "config", "user.email", "t@t");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const start = async (id: string, file: string) => {
    const made = await trees.create(repo, id, "repo");
    writeFileSync(join(made.path, file), "run\n");
    return { repositoryPath: repo, worktreePath: made.path, branch: made.branch, baseCommit: made.baseCommit, message: id };
  };
  const clean = await start("11111111", "new.txt");
  const clash = await start("22222222", "a.txt");
  writeFileSync(join(repo, "a.txt"), "owner\n"); git(repo, "commit", "-q", "-am", "owner went on");

  assert.deepEqual(await trees.catchUp(clean), { moved: true, base: git(repo, "rev-parse", "main").trim(), conflict: [] });
  assert.deepEqual((await trees.diff(clean.worktreePath, clean.baseCommit)).files.map((f) => f.path), ["new.txt"], "only its own change");
  const merged = await trees.integrate(clean);
  assert.equal(merged.merged, true);
  await trees.annotate(repo, merged.commit!, "Testy: przeszły");
  assert.match(git(repo, "log", "-1", "--notes=command-center"), /Testy: przeszły/);

  const conflict = await trees.catchUp(clash);
  assert.equal(conflict.moved, false);
  assert.deepEqual(conflict.conflict, ["a.txt"]);
  assert.equal(git(clash.worktreePath, "status", "--porcelain"), "", "no rebase left half-way");
  assert.equal(readFileSync(join(clash.worktreePath, "a.txt"), "utf8"), "run\n");
});

test("a copy moved onto someone's branch shows only its own changes and is not merged with their commits", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "init", "-q", "-b", "main"); git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  git(repo, "checkout", "-q", "-b", "theirs");
  writeFileSync(join(repo, "theirs.txt"), "theirs\n");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "their work");
  git(repo, "checkout", "-q", "main");

  const trees = new GitWorktrees(runner as never, join(root, "trees"));
  const made = await trees.create(repo, "12345678", "repo");
  git(made.path, "merge", "-q", "--ff-only", "theirs");
  writeFileSync(join(made.path, "a.txt"), "mine\n");
  assert.deepEqual((await trees.diff(made.path, made.baseCommit)).files.map((f) => f.path), ["a.txt"]);

  const result = await trees.integrate({ repositoryPath: repo, worktreePath: made.path, branch: made.branch, baseCommit: made.baseCommit, message: "mine" });
  assert.equal(result.merged, false);
  assert.match(result.reason ?? "", /cudze commity \(1\)/);
  assert.equal(existsSync(join(repo, "theirs.txt")), false, "the owner's branch did not move");
  // Its own commit is still its own change, and it merges once their branch is what the owner is on.
  assert.deepEqual((await trees.diff(made.path, made.baseCommit)).files.map((f) => f.path), ["a.txt"]);
  git(repo, "checkout", "-q", "theirs");
  assert.equal((await trees.integrate({ repositoryPath: repo, worktreePath: made.path, branch: made.branch, baseCommit: made.baseCommit, message: "mine" })).merged, true);
});

/** A repository on main with one commit, its copies, and a run started in one of them. */
async function workplace(t: { after(fn: () => void): void }, stage: string | null = null) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-wt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.name", "t"); git(repo, "config", "user.email", "t@t");
  git(repo, "add", "."); git(repo, "commit", "-q", "-m", "first");
  git(repo, "branch", "stage");
  const trees = new GitWorktrees(runner as never, join(root, "trees"), () => stage);
  const start = async (id: string, target: string | null = null) => {
    const made = await trees.create(repo, id, "repo", target);
    return { repositoryPath: repo, worktreePath: made.path, branch: made.branch, baseCommit: made.baseCommit, message: id, target };
  };
  const commit = (cwd: string, file: string, text: string) => { writeFileSync(join(cwd, file), text); git(cwd, "add", "."); git(cwd, "commit", "-q", "-m", file); return git(cwd, "rev-parse", "HEAD").trim(); };
  return { root, repo, trees, start, commit };
}

for (const stage of [null, "stage"]) {
  test(`work the agent committed on a branch of its own is what gets merged (${stage ?? "the owner's branch"})`, async (t) => {
    const { repo, trees, start, commit } = await workplace(t, stage);
    const run = await start("11111111");
    commit(run.worktreePath, "first.txt", "1\n"); // before switching: still its own, not someone else's
    git(run.worktreePath, "switch", "-q", "-c", "feature");
    const last = commit(run.worktreePath, "second.txt", "2\n");
    const result = await trees.integrate(run);
    assert.deepEqual(result, { commit: last, merged: true, target: stage ?? "main", reason: null });
    assert.equal(git(repo, "rev-parse", stage ?? "main").trim(), last);
    assert.equal((await trees.delivery(run))?.commit, last);
  });
}

test("a run's own target branch is merged in the folder it is open in, unless the owner has uncommitted changes to the same files", async (t) => {
  const { root, repo, trees, start, commit } = await workplace(t);
  const folder = join(root, "stage folder");
  git(repo, "worktree", "add", "-q", folder, "stage");
  commit(folder, "own.txt", "own\n");
  const main = git(repo, "rev-parse", "main");
  const run = await start("11111111", "stage");
  const last = commit(run.worktreePath, "a.txt", "run\n");

  writeFileSync(join(folder, "a.txt"), "owner\n");
  const dirty = await trees.integrate(run);
  assert.equal(dirty.merged, false);
  assert.match(dirty.reason ?? "", /niezatwierdzone zmiany.*\(a\.txt\)/);
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "owner\n");
  git(folder, "checkout", "-q", "a.txt");
  writeFileSync(join(folder, "own.txt"), "owner\n"); // not in the merge's way: it goes through and leaves this as it is

  assert.deepEqual(await trees.integrate(run), { commit: last, merged: true, target: "stage", reason: null });
  assert.equal(readFileSync(join(folder, "a.txt"), "utf8"), "run\n", "the folder shows the merged file");
  assert.equal(git(folder, "status", "--porcelain").trim(), "M own.txt");
  assert.equal(readFileSync(join(folder, "own.txt"), "utf8"), "owner\n");
  git(folder, "checkout", "-q", "own.txt");
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.deepEqual((await trees.branches(repo)).sort(), ["main", "stage"]);

  const late = await start("22222222", "stage");
  commit(late.worktreePath, "b.txt", "b\n");
  git(repo, "worktree", "remove", folder); git(repo, "branch", "-D", "stage");
  await assert.rejects(trees.integrate(late), /Nie ma już gałęzi docelowej stage/);
});

test("before a turn a conflict stays in the files, a merge with markers cannot be committed, a settled one merges", async (t) => {
  const { repo, trees, start, commit } = await workplace(t);
  const run = await start("11111111");
  commit(run.worktreePath, "a.txt", "run\n");
  const tip = commit(repo, "a.txt", "owner\n");

  assert.deepEqual((await trees.catchUp({ ...run, forTurn: true })).conflict, ["a.txt"]);
  assert.match(readFileSync(join(run.worktreePath, "a.txt"), "utf8"), /<{7}/);
  await trees.diff(run.worktreePath, run.baseCommit); // the app reads the changes at any time, and must not settle the merge by that
  assert.deepEqual((await trees.catchUp(run)).conflict, ["a.txt"]);
  await assert.rejects(trees.integrate(run), /nierozstrzygnięte konflikty: a\.txt/);

  writeFileSync(join(run.worktreePath, "a.txt"), "owner and run\n");
  assert.deepEqual(await trees.catchUp(run), { moved: false, base: tip, conflict: [] });
  // The target moves again: the settled merge must survive it.
  commit(repo, "b.txt", "b\n");
  assert.equal((await trees.catchUp(run)).moved, true);
  assert.equal((await trees.integrate(run)).merged, true);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "owner and run\n");
  assert.equal(readFileSync(join(repo, "b.txt"), "utf8"), "b\n");
});

test("a merge settled in favour of the run alone is committed too", async (t) => {
  const { repo, trees, start, commit } = await workplace(t);
  const run = await start("11111111");
  commit(run.worktreePath, "a.txt", "run\n");
  commit(repo, "a.txt", "owner\n");
  await trees.catchUp({ ...run, forTurn: true });
  writeFileSync(join(run.worktreePath, "a.txt"), "run\n");
  assert.equal((await trees.integrate(run)).merged, true);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "run\n");
});

test("before a turn a copy with nothing of its own goes to the tip and still counts as unchanged", async (t) => {
  const { repo, trees, start, commit } = await workplace(t);
  const run = await start("11111111");
  const tip = commit(repo, "b.txt", "b\n");
  const caught = await trees.catchUp({ ...run, forTurn: true });
  assert.deepEqual(caught, { moved: true, base: tip, conflict: [] });
  assert.ok(existsSync(join(run.worktreePath, "b.txt")));
  assert.equal((await trees.integrate({ ...run, baseCommit: tip })).commit, null);
});

test("commits that came from the target branch are not the run's own when it is pushed", async (t) => {
  const { repo, trees, start, commit } = await workplace(t);
  const run = await start("11111111");
  commit(run.worktreePath, "b.txt", "b\n");
  commit(repo, "c.txt", "c\n");
  const { base } = await trees.catchUp(run);
  const moved = { ...run, baseCommit: base! };
  await trees.integrate(moved);
  const others = await trees.unpushedOthers(moved);
  assert.ok(others.some((line) => line.endsWith("c.txt")));
  assert.ok(!others.some((line) => line.endsWith("b.txt")));
});

test("a branch already on GitHub is brought up to date without rewriting it, and the owner's branch only follows the remote forward", async (t) => {
  const { root, repo, trees, start, commit } = await workplace(t);
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(repo, "remote", "add", "origin", join(root, "origin.git"));
  git(repo, "push", "-q", "origin", "main");
  const run = await start("11111111");
  const first = commit(run.worktreePath, "b.txt", "b\n");
  assert.equal((await trees.push(repo, run.branch, first)).pushed, true);

  const other = join(root, "other");
  git(root, "clone", "-q", join(root, "origin.git"), other);
  const theirs = commit(other, "c.txt", "c\n");
  git(other, "push", "-q", "origin", "main");
  await trees.pull(run);
  assert.equal(git(repo, "rev-parse", "main").trim(), theirs);
  assert.ok(existsSync(join(repo, "c.txt")), "the owner's folder has the files too");

  assert.equal((await trees.catchUp(run)).moved, true);
  const tip = git(run.worktreePath, "rev-parse", "HEAD").trim();
  assert.deepEqual(await trees.push(repo, run.branch, tip), { pushed: true, remote: "origin", branch: run.branch, reason: null });

  commit(repo, "mine.txt", "mine\n");
  await assert.rejects(trees.pull(run), /nie ma na GitHubie/);
});
