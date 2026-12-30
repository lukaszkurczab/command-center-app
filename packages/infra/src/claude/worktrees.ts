import { execFile } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Integration, mockupsFolder, type PushResult, type RunDiff, tr } from "@command-center/contracts";
import type { CaughtUp, RunCopy, WorktreeManager } from "@command-center/core";
import type { GitRunner } from "../system/git-runner.ts";

const maxPatchBytes = 1_000_000;
/** Pathspec that keeps the cloned dependencies out of what is added. */
export const dependencyPath = ":(exclude)node_modules";
const draftsPath = `:(exclude)${mockupsFolder}`;
/** The project's rules, copied into the folder of a whole-project run. */
const rulesCopy = "AGENTS.md";

/** Drafts lie in the run's folder: the copy itself, or the folder that holds all copies of a project. */
function removeDrafts(worktreePath: string, root: string): void {
  for (const folder of [worktreePath, dirname(worktreePath)]) if (folder !== root) rmSync(join(folder, mockupsFolder), { recursive: true, force: true });
}

/** The pathspec for everything but these paths. */
const without = (paths: readonly string[]) => (paths.length > 0 ? ["--", ".", ...paths.map((path) => `:(exclude,literal)${path}`)] : []);

/** Every run works in its own checkout of HEAD on its own branch (ADR-011); the owner's checkout is never touched. */
export class GitWorktrees implements WorktreeManager {
  readonly #git: GitRunner;
  readonly #root: string;
  /** The last index-writing job of each copy. */
  readonly #busy = new Map<string, Promise<unknown>>();

  /** The stage branch of a repository, when the owner set one: runs start from it and are merged into it, not into the branch the owner is on. */
  readonly #stage: (repositoryPath: string) => string | null;

  constructor(git: GitRunner, root: string, stage: (repositoryPath: string) => string | null = () => null) {
    this.#git = git;
    this.#root = root;
    this.#stage = stage;
  }

  async create(repositoryPath: string, runId: string, repositoryName: string, target: string | null = null) {
    const short = runId.slice(-8);
    mkdirSync(this.#root, { recursive: true, mode: 0o700 });
    return this.#add(repositoryPath, join(this.#root, `${folderName(repositoryName)}-${short}`), `command-center/${short}`, target);
  }

  async createWorkspace(repos: readonly { name: string; path: string; target?: string | null }[], runId: string, project: string, rules?: string) {
    const short = runId.slice(-8);
    const path = join(this.#root, `${folderName(project)}-${short}`);
    const branch = `command-center/${short}`;
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const made: { name: string; path: string; baseCommit: string }[] = [];
    try {
      for (const repo of repos) made.push({ name: repo.name, path: repo.path, baseCommit: (await this.#add(repo.path, join(path, repo.name), branch, repo.target ?? null)).baseCommit });
    } catch (error) {
      // Nothing has worked in them yet. Left behind, their branch would make every retry fail.
      for (const repo of made) {
        await this.#git.run(repo.path, ["worktree", "remove", "--force", join(path, repo.name)]).catch(() => {});
        await this.#git.run(repo.path, ["branch", "-D", branch]).catch(() => {});
      }
      throw error;
    }
    // Claude loads AGENTS.md by itself only from the folder it starts in; asked to read the vault's, it often did not.
    if (rules && existsSync(rules)) writeFileSync(join(path, rulesCopy), `Copy of ${rules}, made when this run started; its links lead into that folder.\n\n${readFileSync(rules, "utf8")}`);
    return { path, branch, baseCommit: made[0]!.baseCommit, repos: made };
  }

  async #add(repositoryPath: string, path: string, branch: string, target: string | null) {
    const goal = target ?? this.#stage(repositoryPath);
    const baseCommit = (await this.#git.run(repositoryPath, ["rev-parse", "--verify", `${this.#targetRef(repositoryPath, target)}^{commit}`]).catch(() => {
      throw new Error(goal ? `The repository has no local branch ${goal}; create it or choose another target branch` : "The repository has no commits yet; commit once so that Claude has a base to work from");
    })).stdout.trim();
    // A start cut off while cloning leaves its copy behind, and its branch would make every retry fail.
    if (this.exists(path) && (await this.removalBlocker({ repositoryPath, worktreePath: path, branch, baseCommit, target })) === null) await this.discard({ repositoryPath, worktreePath: path, branch });
    // Tasks that start together write the same list of copies.
    await this.#alone(repositoryPath, () => this.#git.run(repositoryPath, ["worktree", "add", "-b", branch, path, baseCommit]));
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
      await this.#git.run(folder, ["add", "--all", "--", ...(await this.#everything(folder))], { env, timeoutMs: 60_000 });
      return (await this.#git.run(folder, ["write-tree"], { env })).stdout.trim();
    } catch {
      return null;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** What changed in `folder` between two snapshots, with paths relative to it, `except` those of others. */
  async snapshotDiff(folder: string, from: string, to: string, except: readonly string[] = []): Promise<Omit<RunDiff, "baseCommit" | "vault">> {
    const args = ["diff", "--relative", "--find-renames"];
    const [names, numbers, patch] = await Promise.all([
      this.#git.run(folder, [...args, "--name-status", "-z", from, to, ...without(except)]),
      this.#git.run(folder, [...args, "--numstat", "-z", from, to, ...without(except)]),
      this.#git.run(folder, [...args, "--no-color", "--unified=3", from, to, ...without(except)], { maxBytes: maxPatchBytes }),
    ]);
    const stats = parseNumstat(numbers.stdout);
    const files = parseNameStatus(names.stdout).map((f) => ({ ...f, ...(stats.get(f.path) ?? { additions: 0, deletions: 0 }) }));
    return { files: files.slice(0, 500), patch: patch.stdout, truncated: patch.truncated };
  }

  /** Paths (relative to `folder`) that differ between two snapshots; a rename is both of its names. */
  async changedBetween(folder: string, from: string, to: string, except: readonly string[] = []): Promise<string[]> {
    const out = await this.#git.run(folder, ["diff", "--relative", "--no-renames", "--name-only", "-z", from, to, ...without(except)]);
    return out.stdout.split("\0").filter(Boolean);
  }

  /** True when HEAD already holds these paths as they are in `tree`. */
  async isCommitted(folder: string, tree: string, paths: readonly string[]): Promise<boolean> {
    if (paths.length === 0) return true;
    return this.#git.run(folder, ["diff", "--quiet", tree, "HEAD", "--", ...paths]).then(() => true, () => false);
  }

  /** Commits these paths and nothing else, whatever else is staged or modified in the owner's repository. Null when all of it is committed already. */
  async commitPaths(folder: string, paths: readonly string[], message: string): Promise<string | null> {
    await this.#git.run(folder, ["add", "--all", "--", ...paths]);
    if ((await this.#git.run(folder, ["status", "--porcelain", "--", ...paths])).stdout.trim() === "") return null;
    await this.#git.run(folder, ["commit", "-q", "-m", message, "--", ...paths]);
    return (await this.#git.run(folder, ["rev-parse", "HEAD"])).stdout.trim();
  }

  /** `git add` refuses a pathspec that names an ignored path, even to exclude it; an ignored folder needs no excluding. */
  async #everything(worktreePath: string): Promise<string[]> {
    const ignored = (folder: string) => this.#git.run(worktreePath, ["check-ignore", "-q", folder]).then(() => true, () => false);
    return [".", ...((await ignored("node_modules")) ? [] : [dependencyPath]), ...((await ignored(mockupsFolder)) ? [] : [draftsPath])];
  }

  exists(worktreePath: string): boolean {
    return existsSync(join(worktreePath, ".git"));
  }

  integrate(options: RunCopy & { message: string }): Promise<Integration> {
    return this.#alone(options.worktreePath, () => this.#integrate(options));
  }

  /**
   * Brings the copy up to the tip of its target branch: the run's commits are moved onto it, or merged with it when moving them
   * is not possible. The caller tests again afterwards.
   * `forTurn`: Claude is about to work in the copy. A copy with nothing of its own goes to the tip too, and a conflict stays in the
   * files with git's markers for Claude to settle. Without it a conflict leaves the copy as it was.
   */
  catchUp(options: RunCopy & { message: string; forTurn?: boolean }): Promise<CaughtUp> {
    return this.#alone(options.worktreePath, async () => {
      const { repositoryPath, worktreePath, baseCommit, message, forTurn } = options;
      const git = async (...args: string[]) => (await this.#git.run(worktreePath, args)).stdout.trim();
      const unsettled = await this.#unsettled(worktreePath);
      if (unsettled.length > 0) return { moved: false, base: null, conflict: unsettled };
      const tip = (await this.#git.run(repositoryPath, ["rev-parse", await this.#existing(repositoryPath, options.target ?? null)])).stdout.trim();
      const same = { moved: false, base: null, conflict: [] };
      const current = async (head: string) => (await this.#isAncestor(worktreePath, tip, head)) && { ...same, base: tip === baseCommit || tip === head ? null : tip };
      if (!(await this.#merging(worktreePath))) {
        const upToDate = await current(await git("rev-parse", "HEAD"));
        if (upToDate) return upToDate;
      }
      const commit = await this.#commit(worktreePath, baseCommit, message);
      if (commit === null || (await this.#isAncestor(worktreePath, commit, tip))) {
        const own = (await git("symbolic-ref", "-q", "HEAD").catch(() => "")).startsWith("refs/heads/command-center/");
        const head = await git("rev-parse", "HEAD");
        // Also false when the owner moved the target back: nothing to take over then.
        if (!forTurn || !own || head === tip || !(await this.#isAncestor(worktreePath, head, tip))) return same;
        await git("merge", "-q", "--ff-only", tip);
        return { moved: true, base: tip, conflict: [] };
      }
      const settled = await current(commit);
      if (settled) return settled;
      // Someone else's commits in the copy: integrate() says so.
      if ((await git("rev-list", "--count", await this.#ownBase(worktreePath, baseCommit), `^${tip}`)) !== "0") return same;
      // A rebase drops merge commits, and with them what was settled in them; a branch already on GitHub would not take rebased commits.
      const merges = (await git("rev-list", "--count", "--min-parents=2", `${tip}..${commit}`)) !== "0";
      const published = (await git("for-each-ref", `refs/remotes/*/${options.branch}`)) !== "";
      if (!merges && !published && (await git("rebase", "-q", tip).then(() => true, () => git("rebase", "--abort").then(() => false)))) return { moved: true, base: tip, conflict: [] };
      try {
        await git("merge", "-q", "--no-edit", "-m", `${message}\n\nMerged with the target branch, which had moved on.`, tip);
        return { moved: true, base: tip, conflict: [] };
      } catch (error) {
        const conflict = (await git("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
        if (!forTurn || conflict.length === 0) await git("merge", "--abort").catch(() => {});
        if (conflict.length === 0) throw error;
        return { moved: false, base: null, conflict };
      }
    });
  }

  pull(copy: RunCopy): Promise<void> {
    return this.#alone(copy.repositoryPath, async () => {
      const { repositoryPath } = copy;
      const target = await this.currentBranch(repositoryPath, copy.target);
      const remote = await this.#remote(repositoryPath, target);
      const [local, theirs] = [`refs/heads/${target}`, `refs/remotes/${remote}/${target}`];
      await this.#git.run(repositoryPath, ["fetch", "-q", remote, `+${local}:${theirs}`], { timeoutMs: 90_000 });
      // They would travel to GitHub inside the run's pull request.
      if (!(await this.#isAncestor(repositoryPath, local, theirs))) throw new Error(tr(`Gałąź ${target} ma commity, których nie ma na GitHubie. Wypchnij je i spróbuj ponownie.`, `Branch ${target} has commits that are not on GitHub. Push them and try again.`));
      if (await this.#isAncestor(repositoryPath, theirs, local)) return;
      const folder = await this.#folderOf(repositoryPath, target);
      if (folder) await this.#git.run(folder, ["merge", "-q", "--ff-only", theirs]); // git itself refuses to write over the owner's changes
      else await this.#git.run(repositoryPath, ["fetch", "-q", ".", `${theirs}:${local}`]);
    });
  }

  /** Commits a merge under way once no file holds a conflict; does nothing when there is none. */
  settle(options: RunCopy & { message: string }): Promise<CaughtUp> {
    return this.#alone(options.worktreePath, async () => {
      const { worktreePath, baseCommit, message } = options;
      const conflict = await this.#unsettled(worktreePath);
      if (conflict.length > 0 || !(await this.#merging(worktreePath))) return { moved: false, base: null, conflict };
      const base = (await this.#git.run(worktreePath, ["rev-parse", "MERGE_HEAD"])).stdout.trim();
      await this.#commit(worktreePath, baseCommit, message);
      return { moved: true, base, conflict };
    });
  }

  /** Files of a merge under way that still hold git's conflict markers. */
  async #unsettled(worktreePath: string): Promise<string[]> {
    const git = async (...args: string[]) => (await this.#git.run(worktreePath, args)).stdout;
    if (!(await this.#merging(worktreePath))) return [];
    const [ours, theirs] = await Promise.all(["HEAD", "MERGE_HEAD"].map(async (side) => (await git("diff", "--name-only", "-z", side)).split("\0").filter(Boolean)));
    // Only a file that differs from both sides can hold a conflict; a fixture with markers of its own comes from one of them.
    return ours!.filter((file) => theirs!.includes(file) && existsSync(join(worktreePath, file)) && lstatSync(join(worktreePath, file)).isFile()
      && /^<{7} [^]*^>{7} /m.test(readFileSync(join(worktreePath, file), "utf8")));
  }

  /** True when `ancestor` is part of `of`. */
  #isAncestor(cwd: string, ancestor: string, of: string): Promise<boolean> {
    return this.#git.run(cwd, ["merge-base", "--is-ancestor", ancestor, of]).then(() => true, () => false);
  }

  /** Durable proof next to the commit itself (`git log --notes=command-center`): it survives the run's next turn and the app's database. */
  async annotate(repositoryPath: string, commit: string, text: string): Promise<void> {
    await this.#git.run(repositoryPath, ["notes", "--ref=command-center", "add", "-f", "-m", text, commit]);
  }

  /** What the agent left in the copy becomes one commit on the run's branch; null when the run changed nothing. */
  commit(worktreePath: string, baseCommit: string, message: string): Promise<string | null> {
    return this.#alone(worktreePath, () => this.#commit(worktreePath, baseCommit, message));
  }

  async #commit(worktreePath: string, baseCommit: string, message: string): Promise<string | null> {
    const unsettled = await this.#unsettled(worktreePath);
    if (unsettled.length > 0) throw new Error(tr(`W plikach zostały nierozstrzygnięte konflikty: ${unsettled.join(", ")}`, `Unresolved conflicts remain in the files: ${unsettled.join(", ")}`));
    // Hooks are off for every git call of the app, see GitRunner.
    await this.#git.run(worktreePath, ["add", "-A", "--", ...(await this.#everything(worktreePath))]);
    if ((await this.#git.run(worktreePath, ["diff", "--cached", "--name-only"])).stdout.trim() !== "" || (await this.#merging(worktreePath))) await this.#git.run(worktreePath, ["commit", "-q", "-m", message]);
    const commit = (await this.#git.run(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
    return commit === baseCommit ? null : commit;
  }

  /** A merge settled entirely in favour of the run changes no file, and still has to be committed. */
  #merging(worktreePath: string): Promise<boolean> {
    return this.#git.run(worktreePath, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(() => true, () => false);
  }

  async #integrate(options: RunCopy & { message: string }): Promise<Integration> {
    const { repositoryPath, worktreePath, baseCommit, message } = options;
    const git = (cwd: string, ...args: string[]) => this.#git.run(cwd, args);

    // 1. What the agent left in the worktree becomes one commit.
    const commit = await this.#commit(worktreePath, baseCommit, message);
    if (commit === null) return { commit: null, merged: false, target: null, reason: tr("Nie ma zmian do zatwierdzenia.", "There are no changes to commit.") };
    // The agent may have switched the copy to a branch of its own: the work is where the copy is, not on the branch it started on.
    const branch = await git(worktreePath, "symbolic-ref", "-q", "--short", "HEAD").then((r) => tr(`gałęzi ${r.stdout.trim()}`, `branch ${r.stdout.trim()}`), () => tr(`commicie ${commit.slice(0, 8)}`, `commit ${commit.slice(0, 8)}`));

    // 2. The target branch may only be moved forward, and only when that cannot lose anything.
    const ref = await this.#existing(repositoryPath, options.target ?? null);
    const target = await this.currentBranch(repositoryPath, options.target);
    const refused = (reason: string): Integration => ({ commit, merged: false, target, reason });
    if (target === "HEAD") return { ...refused(tr(`Twój katalog nie jest na żadnej gałęzi (odłączona głowica). Zmiany są na ${branch}.`, `Your folder is not on any branch (detached HEAD). The changes are on ${branch}.`)), target: null };
    if (await this.#isAncestor(repositoryPath, commit, ref)) return { commit, merged: true, target, reason: tr(`Te zmiany są już w gałęzi ${target}.`, `These changes are already in branch ${target}.`) };
    const folder = await this.#folderOf(repositoryPath, target);
    if (folder && this.#isCopy(folder)) return refused(tr(`Gałąź ${target} jest otwarta w kopii innej pracy, więc nie scalam. Zmiany są na ${branch}.`, `Branch ${target} is open in the working copy of another task, so nothing was merged. The changes are on ${branch}.`));
    // The agent may have moved the copy onto someone's branch: a fast-forward would then hand their commits to the owner's branch too.
    const foreign = (await git(repositoryPath, "rev-list", "--count", await this.#ownBase(worktreePath, baseCommit), `^${ref}`)).stdout.trim();
    if (foreign !== "0") {
      return refused(tr(`Kopia przeszła w trakcie pracy na inną gałąź i ma cudze commity (${foreign}), których nie ma w gałęzi ${target}, więc nie scalam. Praca jest na ${branch}; scal ją ręcznie tam, gdzie ma trafić.`, `The working copy switched to another branch during the task and has someone else's commits (${foreign}) that branch ${target} does not have, so nothing was merged. The work is on ${branch}; merge it by hand where it belongs.`));
    }
    if (!(await this.#isAncestor(repositoryPath, ref, commit))) {
      return refused(tr(`Gałąź ${target} poszła dalej od startu tej pracy, więc scalenie nie jest przewinięciem. Zmiany są na ${branch}.`, `Branch ${target} moved on since this task started, so the merge is not a fast-forward. The changes are on ${branch}.`));
    }
    if (folder) {
      // Only the owner's changes to files this merge writes are in its way; git keeps the rest. Without rename detection, a renamed file counts under both names.
      const [changed, merging] = await Promise.all([["HEAD"], ["HEAD", commit]].map(async (range) => (await git(folder, "diff", "--name-only", "--no-renames", "-z", ...range)).stdout.split("\0").filter(Boolean)));
      const inWay = changed!.filter((file) => merging!.includes(file)).join(", ");
      if (inWay !== "") return refused(tr(`Katalog z gałęzią ${target} (${folder}) ma niezatwierdzone zmiany w plikach, które zmienia też ta praca (${inWay}), więc nie scalam. Zatwierdź je albo schowaj i spróbuj ponownie. Zmiany są na ${branch}.`, `The folder with branch ${target} (${folder}) has uncommitted changes in files this task changes too (${inWay}), so nothing was merged. Commit or stash them and try again. The changes are on ${branch}.`));
    }
    // Without "+", fetch only fast-forwards, and it refuses a branch that is checked out in any folder.
    if (folder) await git(folder, "merge", "--ff-only", commit);
    else await git(repositoryPath, "fetch", "-q", ".", `${commit}:refs/heads/${target}`);
    if (!(await this.#isAncestor(repositoryPath, commit, `refs/heads/${target}`))) return refused(tr(`Git nie zgłosił błędu, ale gałąź ${target} nie ma tych zmian. Są na ${branch}.`, `Git reported no error, but branch ${target} does not have these changes. They are on ${branch}.`));
    return { commit, merged: true, target, reason: null };
  }

  /** The folder a branch is checked out in, the owner's own or a linked one; null when it is open nowhere. */
  async #folderOf(repositoryPath: string, branch: string): Promise<string | null> {
    const out = (await this.#git.run(repositoryPath, ["worktree", "list", "--porcelain", "-z"])).stdout;
    const entry = out.split("\0\0").find((lines) => lines.split("\0").includes(`branch refs/heads/${branch}`));
    return entry?.split("\0").find((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? null;
  }

  #isCopy(folder: string): boolean {
    return existsSync(this.#root) && folder.startsWith(`${realpathSync(this.#root)}/`);
  }

  /** Local branches work can go to, newest first. */
  async branches(repositoryPath: string): Promise<string[]> {
    const out = await this.#git.run(repositoryPath, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)", "refs/heads"]);
    return out.stdout.split("\n").filter((name) => name !== "" && !name.startsWith("command-center/"));
  }

  /** Why removing this worktree would lose work; null when everything in it is already in the owner's branch. */
  async removalBlocker(options: RunCopy): Promise<string | null> {
    const { repositoryPath, worktreePath, baseCommit } = options;
    const changed = (await this.#git.run(worktreePath, ["status", "--porcelain", "--untracked-files=all", "--", ".", dependencyPath, draftsPath])).stdout.trim();
    if (changed !== "") return tr("niezatwierdzone zmiany", "uncommitted changes");
    const tip = (await this.#git.run(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
    if (tip === baseCommit) return null;
    return (await this.#isAncestor(repositoryPath, tip, this.#targetRef(repositoryPath, options.target))) ? null : tr("niescalone commity", "unmerged commits");
  }

  /** Only after `removalBlocker` said null. Git's own safe commands: no `--force`, no `-D`. */
  async remove(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void> {
    const { repositoryPath, worktreePath, branch } = options;
    // Not synchronous: gigabytes take longer than the host waits for a sign of life, and it would restart the runtime under the tasks at work.
    // Older copies hold a link to the owner's folder; removing never follows a link.
    for (const folder of ["", ...(await this.#packages(worktreePath))]) await rm(join(worktreePath, folder, "node_modules"), { recursive: true, force: true });
    removeDrafts(worktreePath, this.#root);
    await this.#git.run(repositoryPath, ["worktree", "remove", worktreePath]);
    await this.#git.run(repositoryPath, ["branch", "-d", branch]).catch(() => {});
    // The folder of a whole-project run goes with its last repository; it stays if anything else is in it.
    if (dirname(worktreePath) !== this.#root) {
      rmSync(join(dirname(worktreePath), rulesCopy), { force: true });
      try { rmdirSync(dirname(worktreePath)); } catch { /* not empty */ }
    }
  }

  /** The owner threw the run away: the copy goes with its uncommitted files and its branch with its commits. */
  async discard(options: { repositoryPath: string; worktreePath: string; branch: string }): Promise<void> {
    const { repositoryPath, worktreePath, branch } = options;
    if (!worktreePath.startsWith(`${this.#root}/`) || !branch.startsWith("command-center/")) throw new Error(`Not a copy made by this app: ${worktreePath}`);
    for (const folder of ["", ...(await this.#packages(worktreePath))]) await rm(join(worktreePath, folder, "node_modules"), { recursive: true, force: true });
    removeDrafts(worktreePath, this.#root);
    await this.#git.run(repositoryPath, ["worktree", "remove", "--force", worktreePath]);
    await this.#git.run(repositoryPath, ["branch", "-D", branch]).catch(() => {});
    // The folder of a whole-project run goes with its last copy, and so does what the run wrote beside the copies.
    const folder = dirname(worktreePath);
    if (folder !== this.#root && !readdirSync(folder).some((name) => existsSync(join(folder, name, ".git")))) await rm(folder, { recursive: true, force: true });
  }

  /** What of the run's work the owner already has: its last commit when merged, and whether the remote has it too. */
  async delivery(copy: RunCopy): Promise<{ commit: string; pushed: boolean } | null> {
    if (!(await this.isMerged(copy))) return null;
    const { repositoryPath } = copy;
    const commit = await this.#tipOf(copy);
    // The same remote `push` uses, so this also works for a branch without an upstream.
    const target = await this.currentBranch(repositoryPath, copy.target);
    return { commit, pushed: await this.#isAncestor(repositoryPath, commit, `refs/remotes/${await this.#remote(repositoryPath, target)}/${target}`) };
  }

  /** True when the run has commits of its own and all of them are in its target branch. */
  async isMerged(copy: RunCopy): Promise<boolean> {
    const tip = await this.#tipOf(copy);
    if (tip === "" || tip === copy.baseCommit) return false; // nothing was committed, so there is nothing to push
    return this.#isAncestor(copy.repositoryPath, tip, this.#targetRef(copy.repositoryPath, copy.target));
  }

  /** The last commit of the run: where its copy stands, or its branch when the copy is gone. */
  async #tipOf({ repositoryPath, worktreePath, branch }: RunCopy): Promise<string> {
    const [cwd, ref] = this.exists(worktreePath) ? [worktreePath, "HEAD"] : [repositoryPath, `refs/heads/${branch}`];
    return this.#git.run(cwd, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]).then((r) => r.stdout.trim(), () => "");
  }

  #targetRef(repositoryPath: string, target?: string | null): string {
    const goal = target ?? this.#stage(repositoryPath);
    return goal ? `refs/heads/${goal}` : "HEAD";
  }

  /** A target branch deleted meanwhile must stop the work, never send it to another branch. */
  async #existing(repositoryPath: string, target: string | null): Promise<string> {
    const ref = this.#targetRef(repositoryPath, target);
    await this.#git.run(repositoryPath, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]).catch(() => {
      throw new Error(tr(`Nie ma już gałęzi docelowej ${ref.replace("refs/heads/", "")}. Wybierz inną.`, `The target branch ${ref.replace("refs/heads/", "")} no longer exists. Choose another one.`));
    });
    return ref;
  }

  /** The branch finished work goes to: the run's own target, else the stage branch, else the one the owner is on. */
  async currentBranch(repositoryPath: string, target?: string | null): Promise<string> {
    const goal = target ?? this.#stage(repositoryPath);
    if (goal) return goal;
    return (await this.#git.run(repositoryPath, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  }

  /** Unpushed commits of `branch` that are not the run's own: pushing the branch would send them too. */
  async unpushedOthers(copy: RunCopy): Promise<string[]> {
    const { repositoryPath, baseCommit } = copy;
    const branch = await this.currentBranch(repositoryPath, copy.target);
    const git = async (...args: string[]) => (await this.#git.run(repositoryPath, args)).stdout.split("\n").filter(Boolean);
    const own = new Set(await git("rev-list", `${baseCommit}..${await this.#tipOf(copy)}`));
    const unpushed = await git("log", "--format=%H %s", branch, "--not", `--remotes=${await this.#remote(repositoryPath, branch)}`);
    return unpushed.filter((line) => !own.has(line.slice(0, 40))).map((line) => `${line.slice(0, 8)} ${line.slice(41)}`);
  }

  async #remote(repositoryPath: string, branch: string): Promise<string> {
    const configured = await this.#git.run(repositoryPath, ["config", "--get", `branch.${branch}.remote`]).then((r) => r.stdout.trim(), () => "");
    return configured || "origin";
  }

  /** `commit` is pushed as `branch` when the work is not on the local branch of that name. */
  async push(repositoryPath: string, branch: string, commit?: string): Promise<PushResult> {
    const remote = await this.#remote(repositoryPath, branch);
    try {
      await this.#git.run(repositoryPath, ["push", remote, commit ? `${commit}:refs/heads/${branch}` : branch], { timeoutMs: 90_000 });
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

  /**
   * Where the run's own work starts: the newest commit of the copy that another branch has too. Usually the commit the copy
   * was made from; later when the agent moved the copy onto someone's branch, whose commits are not its work.
   * shortcut: a commit the agent itself pushed under another branch name counts as someone's, track the run's commits if that happens.
   */
  async #ownBase(worktreePath: string, baseCommit: string): Promise<string> {
    const git = async (...args: string[]) => (await this.#git.run(worktreePath, args)).stdout.trim();
    if ((await git("rev-parse", "HEAD")) === baseCommit) return baseCommit;
    const current = await git("symbolic-ref", "-q", "HEAD").catch(() => "");
    const own = current.replace("refs/heads/", "/");
    // The branch the copy was made with is the run's own too, also after the agent switched to another one.
    const made = `refs/heads/command-center/${worktreePath.slice(this.#root.length + 1).split("/")[0]!.slice(-8)}`;
    const others = (await git("for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes")).split("\n")
      .filter((ref) => ref !== "" && ref !== current && ref !== made && !(own !== "" && ref.endsWith(own)));
    return git("merge-base", "HEAD", baseCommit, ...others).catch(() => baseCommit);
  }

  async #diff(worktreePath: string, startCommit: string, folder: string | null): Promise<RunDiff> {
    const baseCommit = await this.#ownBase(worktreePath, startCommit);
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

