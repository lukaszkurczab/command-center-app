import { execFile } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Integration, PushResult, RunDiff } from "@command-center/contracts";
import type { WorktreeManager } from "@command-center/core";
import type { GitRunner } from "../system/git-runner.ts";

const maxPatchBytes = 1_000_000;
/** Pathspec that keeps the cloned dependencies out of what is added. */
export const dependencyPath = ":(exclude)node_modules";

/** Every run works in its own checkout of HEAD on its own branch (ADR-011); the owner's checkout is never touched. */
export class GitWorktrees implements WorktreeManager {
  readonly #git: GitRunner;
  readonly #root: string;
  /** The last index-writing job of each copy. */
  readonly #busy = new Map<string, Promise<unknown>>();

  constructor(git: GitRunner, root: string) {
    this.#git = git;
    this.#root = root;
  }

  async create(repositoryPath: string, runId: string, repositoryName: string) {
    const short = runId.slice(-8);
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    return this.#add(repositoryPath, join(this.#root, `${folderName(repositoryName)}-${short}`), `command-center/${short}`);
  }

  async createWorkspace(repos: readonly { name: string; path: string }[], runId: string, project: string) {
    const short = runId.slice(-8);
    const path = join(this.#root, `${folderName(project)}-${short}`);
    const branch = `command-center/${short}`;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const made: { name: string; path: string; baseCommit: string }[] = [];
    try {
      for (const repo of repos) made.push({ name: repo.name, path: repo.path, baseCommit: (await this.#add(repo.path, join(path, repo.name), branch)).baseCommit });
    } catch (error) {
      // Nothing has worked in them yet. Left behind, their branch would make every retry fail.
      for (const repo of made) {
        await this.#git.run(repo.path, ["worktree", "remove", "--force", join(path, repo.name)]).catch(() => {});
        await this.#git.run(repo.path, ["branch", "-D", branch]).catch(() => {});
      }
      throw error;
    }
    return { path, branch, baseCommit: made[0]!.baseCommit, repos: made };
  }

  async #add(repositoryPath: string, path: string, branch: string) {
    const baseCommit = (await this.#git.run(repositoryPath, ["rev-parse", "--verify", "HEAD^{commit}"]).catch(() => {
      throw new Error("The repository has no commits yet; commit once so that Claude has a base to work from");
    })).stdout.trim();
    // A start cut off while cloning leaves its copy behind, and its branch would make every retry fail.
    if (this.exists(path) && (await this.removalBlocker({ repositoryPath, worktreePath: path, baseCommit })) === null) await this.discard({ repositoryPath, worktreePath: path, branch });
    await this.#git.run(repositoryPath, ["worktree", "add", "-b", branch, path, baseCommit]);
    await this.#cloneDependencies(repositoryPath, path);
    return { path, branch, baseCommit };
  }

  /**
   * A fresh worktree has no installed dependencies, so the agent could not run a test or a type check. It gets a
   * copy-on-write clone of the owner's `node_modules`: a link would lead outside the worktree, which Turbopack refuses.
   * Relative links (pnpm, workspace packages) then lead to the worktree's own files. The clone is left out of every diff and commit.
   */
  async #cloneDependencies(repositoryPath: string, worktreePath: string): Promise<void> {
    const clone = async (folder: string) => {
      const source = join(repositoryPath, folder, "node_modules");
      const target = join(worktreePath, folder, "node_modules");
      if (!existsSync(source) || lstatSync(target, { throwIfNoEntry: false })) return;
      try {
        // The trailing "/." also follows a `node_modules` that is itself a link.
        await promisify(execFile)("/bin/cp", ["-cR", `${source}/.`, target]);
      } catch {
        rmSync(target, { recursive: true, force: true }); // half a clone is worse than none
      }
    };
    try {
      await clone("");
      // Workspace packages of a monorepo keep their own `node_modules`, only where git ignores it.
      for (const folder of await this.#packages(worktreePath)) {
        if (await this.#git.run(worktreePath, ["check-ignore", "-q", `${folder}/node_modules/`]).then(() => true, () => false)) await clone(folder);
      }
    } catch { /* the run still works, only without dependencies */ }
  }

  /** Folders below the root that have their own `package.json`. */
  async #packages(worktreePath: string): Promise<string[]> {
    const out = await this.#git.run(worktreePath, ["ls-files", "-z", "--", "*/package.json"]);
    return out.stdout.split("\0").filter(Boolean).map((file) => dirname(file));
  }

  /**
   * The state of a folder that is not copied for the run (the vault), as a git tree: uncommitted and new files included.
   * It works on a copy of the index, so the owner's staging area is never touched. Null when the folder is not in git.
   * shortcut: nothing refers to the tree, so git may drop it after about two weeks; add a ref if older runs must show it.
   */
  async snapshot(folder: string): Promise<string | null> {
    const scratch = mkdtempSync(join(tmpdir(), "cc-index-"));
    try {
      const index = (await this.#git.run(folder, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).stdout.trim();
      const env = { GIT_INDEX_FILE: join(scratch, "index") };
      if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
      await this.#git.run(folder, ["add", "--all", "--", "."], { env, timeoutMs: 60_000 });
      return (await this.#git.run(folder, ["write-tree"], { env })).stdout.trim();
    } catch {
      return null;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** What changed in `folder` between two snapshots, with paths relative to it. */
  async snapshotDiff(folder: string, from: string, to: string): Promise<Omit<RunDiff, "baseCommit" | "vault">> {
    const args = ["diff", "--relative", "--find-renames"];
    const [names, numbers, patch] = await Promise.all([
      this.#git.run(folder, [...args, "--name-status", "-z", from, to]),
      this.#git.run(folder, [...args, "--numstat", "-z", from, to]),
      this.#git.run(folder, [...args, "--no-color", "--unified=3", from, to], { maxBytes: maxPatchBytes }),
    ]);
    const stats = parseNumstat(numbers.stdout);
    const files = parseNameStatus(names.stdout).map((f) => ({ ...f, ...(stats.get(f.path) ?? { additions: 0, deletions: 0 }) }));
    return { files: files.slice(0, 500), patch: patch.stdout, truncated: patch.truncated };
  }

  /** Paths (relative to `folder`) that differ between two snapshots; a rename is both of its names. */
  async changedBetween(folder: string, from: string, to: string): Promise<string[]> {
    const out = await this.#git.run(folder, ["diff", "--relative", "--no-renames", "--name-only", "-z", from, to]);
    return out.stdout.split("\0").filter(Boolean);
  }

  /** True when HEAD already holds these paths as they are in `tree`. */
  async isCommitted(folder: string, tree: string, paths: readonly string[]): Promise<boolean> {
    if (paths.length === 0) return true;
    return this.#git.run(folder, ["diff", "--quiet", tree, "HEAD", "--", ...paths]).then(() => true, () => false);
  }

  /** Commits these paths and nothing else, whatever else is staged or modified in the owner's repository. */
  async commitPaths(folder: string, paths: readonly string[], message: string): Promise<string> {
    await this.#git.run(folder, ["add", "--all", "--", ...paths]);
    await this.#git.run(folder, ["commit", "-q", "-m", message, "--", ...paths]);
    return (await this.#git.run(folder, ["rev-parse", "HEAD"])).stdout.trim();
  }

  /** `git add` refuses a pathspec that names an ignored path, even to exclude it; an ignored folder needs no excluding. */
  async #everything(worktreePath: string): Promise<string[]> {
    const ignored = await this.#git.run(worktreePath, ["check-ignore", "-q", "node_modules"]).then(() => true, () => false);
    return ignored ? ["."] : [".", dependencyPath];
  }

  exists(worktreePath: string): boolean {
    return existsSync(join(worktreePath, ".git"));
  }

  integrate(options: { repositoryPath: string; worktreePath: string; branch: string; baseCommit: string; message: string }): Promise<Integration> {
    return this.#alone(options.worktreePath, () => this.#integrate(options));
  }

  async #integrate(options: { repositoryPath: string; worktreePath: string; branch: string; baseCommit: string; message: string }): Promise<Integration> {
    const { repositoryPath, worktreePath, branch, baseCommit, message } = options;
    const git = (cwd: string, ...args: string[]) => this.#git.run(cwd, args);
    const isAncestor = (cwd: string, ancestor: string, of: string) => git(cwd, "merge-base", "--is-ancestor", ancestor, of).then(() => true, () => false);

    // 1. What the agent left in the worktree becomes one commit (hooks are off for every git call of the app, see GitRunner).
    await git(worktreePath, "add", "-A", "--", ...(await this.#everything(worktreePath)));
    if ((await git(worktreePath, "diff", "--cached", "--name-only")).stdout.trim() !== "") await git(worktreePath, "commit", "-q", "-m", message);
    const commit = (await git(worktreePath, "rev-parse", "HEAD")).stdout.trim();
    if (commit === baseCommit) return { commit: null, merged: false, target: null, reason: "Nie ma zmian do zatwierdzenia." };

    // 2. The owner's checkout may only be moved forward, and only when that cannot lose anything.
    const target = (await git(repositoryPath, "rev-parse", "--abbrev-ref", "HEAD")).stdout.trim();
    if (target === "HEAD") return { commit, merged: false, target: null, reason: `Twój katalog nie jest na żadnej gałęzi (odłączona głowica). Zmiany są na gałęzi ${branch}.` };
    if (await isAncestor(repositoryPath, commit, "HEAD")) return { commit, merged: true, target, reason: `Te zmiany są już w gałęzi ${target}.` };
    if ((await git(repositoryPath, "status", "--porcelain", "--untracked-files=no")).stdout.trim() !== "") {
      return { commit, merged: false, target, reason: `Twój katalog ma niezatwierdzone zmiany, więc nie scalam. Zatwierdź je albo schowaj i spróbuj ponownie. Zmiany są na gałęzi ${branch}.` };
    }
    if (!(await isAncestor(repositoryPath, "HEAD", commit))) {
      return { commit, merged: false, target, reason: `Gałąź ${target} poszła dalej od startu tej pracy, więc scalenie nie jest przewinięciem. Scal gałąź ${branch} ręcznie.` };
    }
    await git(repositoryPath, "merge", "--ff-only", branch);
    return { commit, merged: true, target, reason: null };
  }

  /** Why removing this worktree would lose work; null when everything in it is already in the owner's branch. */
  async removalBlocker(options: { repositoryPath: string; worktreePath: string; baseCommit: string }): Promise<string | null> {
    const { repositoryPath, worktreePath, baseCommit } = options;
    const changed = (await this.#git.run(worktreePath, ["status", "--porcelain", "--untracked-files=all", "--", ".", dependencyPath])).stdout.trim();
    if (changed !== "") return "niezatwierdzone zmiany";
    const tip = (await this.#git.run(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
    if (tip === baseCommit) return null;
    return this.#git.run(repositoryPath, ["merge-base", "--is-ancestor", tip, "HEAD"]).then(() => null, () => "niescalone commity");
  }

  /** Only after `removalBlocker` said null. Git's own safe commands: no `--force`, no `-D`. */
  async remove(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void> {
    const { repositoryPath, worktreePath, branch } = options;
    // Older copies hold a link to the owner's folder; removing never follows a link.
    for (const folder of ["", ...(await this.#packages(worktreePath))]) rmSync(join(worktreePath, folder, "node_modules"), { recursive: true, force: true });
    await this.#git.run(repositoryPath, ["worktree", "remove", worktreePath]);
    await this.#git.run(repositoryPath, ["branch", "-d", branch]).catch(() => {});
    // The folder of a whole-project run goes with its last repository; it stays if anything else is in it.
    if (dirname(worktreePath) !== this.#root) {
      try { rmdirSync(dirname(worktreePath)); } catch { /* not empty */ }
    }
  }

  /** The owner threw the run away: the copy goes with its uncommitted files and its branch with its commits. */
  async discard(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void> {
    const { repositoryPath, worktreePath, branch } = options;
    if (!worktreePath.startsWith(`${this.#root}/`) || !branch.startsWith("command-center/")) throw new Error(`Not a copy made by this app: ${worktreePath}`);
    for (const folder of ["", ...(await this.#packages(worktreePath))]) rmSync(join(worktreePath, folder, "node_modules"), { recursive: true, force: true });
    await this.#git.run(repositoryPath, ["worktree", "remove", "--force", worktreePath]);
    await this.#git.run(repositoryPath, ["branch", "-D", branch]).catch(() => {});
    if (dirname(worktreePath) !== this.#root) {
      try { rmdirSync(dirname(worktreePath)); } catch { /* not empty */ }
    }
  }

  /** What of the run's branch the owner already has: its tip when merged, and whether the remote has it too. */
  async delivery(repositoryPath: string, branch: string, baseCommit: string): Promise<{ commit: string; pushed: boolean } | null> {
    if (!(await this.isMerged(repositoryPath, branch, baseCommit))) return null;
    const commit = (await this.#git.run(repositoryPath, ["rev-parse", `${branch}^{commit}`])).stdout.trim();
    // The same remote `push` uses, so this also works for a branch without an upstream.
    const target = await this.currentBranch(repositoryPath);
    const remote = await this.#git.run(repositoryPath, ["config", "--get", `branch.${target}.remote`]).then((r) => r.stdout.trim(), () => "origin");
    const pushed = await this.#git.run(repositoryPath, ["merge-base", "--is-ancestor", commit, `refs/remotes/${remote}/${target}`]).then(() => true, () => false);
    return { commit, pushed };
  }

  /** True when the run's branch holds commits of its own and all of them are in the owner's current branch. */
  async isMerged(repositoryPath: string, branch: string, baseCommit: string): Promise<boolean> {
    const tip = await this.#git.run(repositoryPath, ["rev-parse", "--verify", `${branch}^{commit}`]).then((r) => r.stdout.trim(), () => "");
    if (tip === "" || tip === baseCommit) return false; // nothing was committed, so there is nothing to push
    return this.#git.run(repositoryPath, ["merge-base", "--is-ancestor", tip, "HEAD"]).then(() => true, () => false);
  }

  async currentBranch(repositoryPath: string): Promise<string> {
    return (await this.#git.run(repositoryPath, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  }

  /** Unpushed commits of `branch` that are not the run's own: pushing the branch would send them too. */
  async unpushedOthers(repositoryPath: string, branch: string, baseCommit: string, runBranch: string): Promise<string[]> {
    const git = async (...args: string[]) => (await this.#git.run(repositoryPath, args)).stdout.split("\n").filter(Boolean);
    const own = new Set(await git("rev-list", `${baseCommit}..${runBranch}`));
    const unpushed = await git("log", "--format=%H %s", branch, "--not", `--remotes=${await this.#remote(repositoryPath, branch)}`);
    return unpushed.filter((line) => !own.has(line.slice(0, 40))).map((line) => `${line.slice(0, 8)} ${line.slice(41)}`);
  }

  async #remote(repositoryPath: string, branch: string): Promise<string> {
    const configured = await this.#git.run(repositoryPath, ["config", "--get", `branch.${branch}.remote`]).then((r) => r.stdout.trim(), () => "");
    return configured || "origin";
  }

  async push(repositoryPath: string, branch: string): Promise<PushResult> {
    const remote = await this.#remote(repositoryPath, branch);
    try {
      await this.#git.run(repositoryPath, ["push", remote, branch], { timeoutMs: 90_000 });
      return { pushed: true, remote, branch, reason: null };
    } catch (error) {
      return { pushed: false, remote, branch, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Includes new files: `--intent-to-add` lists them in the index without staging their content. */
  diff(worktreePath: string, baseCommit: string, folder: string | null = null): Promise<RunDiff> {
    return this.#alone(worktreePath, () => this.#diff(worktreePath, baseCommit, folder));
  }

  /** Git locks a copy's index while it writes, and a second `git add` fails instead of waiting: one job at a time. */
  #alone<T>(worktreePath: string, job: () => Promise<T>): Promise<T> {
    const done = (this.#busy.get(worktreePath) ?? Promise.resolve()).then(job);
    this.#busy.set(worktreePath, done.catch(() => {}));
    return done;
  }

  async #diff(worktreePath: string, baseCommit: string, folder: string | null): Promise<RunDiff> {
    const under = folder ? `${folder}/` : "";
    await this.#git.run(worktreePath, ["add", "--intent-to-add", "--all", "--", ...(await this.#everything(worktreePath))]);
    const [names, numbers, patch] = await Promise.all([
      this.#git.run(worktreePath, ["diff", "--name-status", "-z", "--find-renames", baseCommit]),
      this.#git.run(worktreePath, ["diff", "--numstat", "-z", "--find-renames", baseCommit]),
      this.#git.run(worktreePath, ["diff", "--no-color", "--find-renames", "--unified=3", `--src-prefix=a/${under}`, `--dst-prefix=b/${under}`, baseCommit], { maxBytes: maxPatchBytes }),
    ]);
    const stats = parseNumstat(numbers.stdout);
    const files = parseNameStatus(names.stdout).map((f) => ({ ...f, ...(stats.get(f.path) ?? { additions: 0, deletions: 0 }), path: under + f.path }));
    return { files: files.slice(0, 500), patch: patch.stdout, truncated: patch.truncated, baseCommit };
  }
}

const folderName = (name: string) => name.replace(/[^\w.-]+/g, "-").slice(0, 40);

type Status = "added" | "modified" | "deleted" | "renamed";

/** `-z` format: `STATUS\0path\0`, a rename or copy has two paths (old, new). */
export function parseNameStatus(output: string): { path: string; status: Status }[] {
  const parts = output.split("\0");
  const files: { path: string; status: Status }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i]!;
    if (!code) continue;
    const kind = code[0]!;
    if (kind === "R" || kind === "C") {
      i += 2;
      files.push({ path: parts[i]!, status: "renamed" });
    } else {
      i += 1;
      files.push({ path: parts[i]!, status: kind === "A" ? "added" : kind === "D" ? "deleted" : "modified" });
    }
  }
  return files;
}

/** `-z` format: `add\tdel\tpath\0`, a rename is `add\tdel\t\0old\0new\0`; binary files show `-`. */
export function parseNumstat(output: string): Map<string, { additions: number; deletions: number }> {
  const parts = output.split("\0");
  const stats = new Map<string, { additions: number; deletions: number }>();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(entry);
    if (!match) continue;
    const numbers = { additions: match[1] === "-" ? 0 : Number(match[1]), deletions: match[2] === "-" ? 0 : Number(match[2]) };
    if (match[3] === "") {
      i += 2;
      stats.set(parts[i]!, numbers);
    } else stats.set(match[3]!, numbers);
  }
  return stats;
}

