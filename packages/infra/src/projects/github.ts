import { tr } from "@command-center/contracts";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { ProjectGithub } from "@command-center/contracts";
import type { ChildProcesses } from "../process/child-processes.ts";

type Repo = ProjectGithub[number];
interface Check { status?: string; conclusion?: string; state?: string }

const failed = new Set(["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]);

/** `gh` mixes check runs (`status` + `conclusion`) and commit statuses (`state`). */
export function checkState(checks: Check[]): Repo["prs"][number]["checks"] {
  if (checks.length === 0) return "none";
  const results = checks.map((c) => (c.conclusion || c.state || c.status || "").toUpperCase());
  if (results.some((r) => failed.has(r))) return "failed";
  return results.every((r) => r === "SUCCESS" || r === "SKIPPED" || r === "NEUTRAL") ? "ok" : "running";
}

interface PullRequest { number: number; title: string; url: string; isDraft: boolean; reviewDecision: string; statusCheckRollup: Check[] | null; headRefOid?: string }
interface WorkflowRun { workflowName: string; url: string; status: string; conclusion: string; headSha?: string; databaseId?: number; createdAt: string }

export const pullRequests = (list: PullRequest[]): Repo["prs"] =>
  list.map((p) => ({
    number: p.number, title: p.title, url: p.url, draft: p.isDraft,
    review: p.reviewDecision === "APPROVED" ? "approved" : p.reviewDecision === "CHANGES_REQUESTED" ? "changes_requested" : "waiting",
    checks: checkState(p.statusCheckRollup ?? []), headSha: p.headRefOid ?? "",
  }));

/** Why a pull request must not be merged from here; null when it may. */
export function mergeBlocker(pr: { headRefOid?: string | undefined; isDraft: boolean; statusCheckRollup: Check[] | null }, seenSha: string): string | null {
  if (pr.headRefOid !== seenSha) return tr("Gałąź PR zmieniła się od ostatniego odczytu. Odśwież i sprawdź jeszcze raz.", "The PR branch has changed since the last reading. Refresh and check again.");
  if (pr.isDraft) return tr("PR jest szkicem.", "The PR is a draft.");
  const checks = checkState(pr.statusCheckRollup ?? []);
  return checks === "failed" || checks === "running" ? tr("Sprawdzenia PR nie przeszły albo jeszcze trwają.", "The PR checks failed or are still running.") : null;
}

/** The list is newest first, so the first run of every workflow is its latest. Cancelled and skipped runs say nothing. */
export function latestRuns(list: WorkflowRun[]): Repo["ci"] {
  const latest = new Map<string, Repo["ci"][number]>();
  for (const run of list) {
    if (latest.has(run.workflowName) || run.conclusion === "cancelled" || run.conclusion === "skipped") continue;
    const status = run.status !== "completed" ? "running" : run.conclusion === "success" || run.conclusion === "neutral" ? "ok" : "failed";
    latest.set(run.workflowName, { workflow: run.workflowName, url: run.url, status, sha: run.headSha ?? "", runId: run.databaseId ?? 0, createdAt: Date.parse(run.createdAt) });
  }
  return [...latest.values()];
}

/** Reads GitHub with the owner's `gh` login; the app keeps no token. */
export class GithubReader {
  readonly #children: ChildProcesses;
  /** The last good answer per repository, so a failed read can still show it, marked as old. */
  readonly #last = new Map<string, Pick<Repo, "prs" | "ci" | "fetchedAt">>();
  readonly #paths: readonly string[];
  constructor(children: ChildProcesses, paths: readonly string[] = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]) {
    this.#children = children;
    this.#paths = paths;
  }

  #command(): string | undefined {
    return this.#paths.find((path) => existsSync(path));
  }

  async read(repos: readonly { name: string; path: string }[]): Promise<ProjectGithub> {
    const command = this.#command();
    return Promise.all(repos.map(async (repo): Promise<Repo> => {
      const failed = (problem: string): Repo => ({ name: repo.name, prs: [], ci: [], fetchedAt: null, ...this.#last.get(repo.path), problem });
      if (!command) return failed(tr("Nie znalazłem programu gh.", "The gh program was not found."));
      try {
        const gh = async <T>(...args: string[]) => JSON.parse(await this.#run(command, repo.path, args)) as T;
        const { defaultBranchRef } = await gh<{ defaultBranchRef: { name: string } }>("repo", "view", "--json", "defaultBranchRef");
        const [prs, runs] = await Promise.all([
          gh<PullRequest[]>("pr", "list", "--limit", "20", "--json", "number,title,url,isDraft,reviewDecision,statusCheckRollup,headRefOid"),
          gh<WorkflowRun[]>("run", "list", "--branch", defaultBranchRef.name, "--limit", "30", "--json", "workflowName,url,status,conclusion,headSha,databaseId,createdAt"),
        ]);
        const read = { prs: pullRequests(prs), ci: latestRuns(runs), fetchedAt: Date.now() };
        this.#last.set(repo.path, read);
        return { name: repo.name, problem: null, ...read };
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    }));
  }

  /** The last 4000 characters of what the failed jobs printed. */
  async failedLog(path: string, runId: number): Promise<string> {
    return (await this.#run(this.#gh(), path, ["run", "view", String(runId), "--log-failed"])).trim().slice(-4_000);
  }

  async rerun(path: string, runId: number): Promise<void> {
    await this.#run(this.#gh(), path, ["run", "rerun", String(runId), "--failed"]);
  }

  /** Refused when a check failed or the branch moved since the owner looked. */
  async merge(path: string, pullRequest: number | string, headSha: string): Promise<void> {
    const gh = this.#gh();
    const pr = JSON.parse(await this.#run(gh, path, ["pr", "view", String(pullRequest), "--json", "headRefOid,statusCheckRollup,isDraft"])) as PullRequest;
    const blocker = mergeBlocker(pr, headSha);
    if (blocker) throw new Error(blocker);
    await this.#run(gh, path, ["pr", "merge", String(pullRequest), "--merge", "--match-head-commit", headSha]);
  }

  async checks(path: string, url: string): Promise<Repo["prs"][number]["checks"]> {
    const { statusCheckRollup } = JSON.parse(await this.#run(this.#gh(), path, ["pr", "view", url, "--json", "statusCheckRollup"])) as PullRequest;
    return checkState(statusCheckRollup ?? []);
  }

  /** Opens the pull request of a pushed branch, or returns the one already open. Never merges it. Without a title, GitHub takes it from the commits. */
  async openPr(path: string, head: string, base: string | null, title?: string): Promise<string> {
    const gh = this.#gh();
    const open = await this.#run(gh, path, ["pr", "view", head, "--json", "url,state"]).then((out) => JSON.parse(out) as { url: string; state: string }, () => null);
    if (open?.state === "OPEN") return open.url;
    return (await this.#run(gh, path, ["pr", "create", "--head", head, ...(base ? ["--base", base] : []), ...(title ? ["--title", title, "--body", ""] : ["--fill"])])).trim();
  }

  #gh(): string {
    const command = this.#command();
    if (!command) throw new Error(tr("Nie znalazłem programu gh.", "The gh program was not found."));
    return command;
  }

  /** Null while something still runs or nothing has started; else the workflows that failed. */
  async commitRuns(path: string, commit: string): Promise<{ failed: string[] } | null> {
    const command = this.#command();
    if (!command) return null;
    const out = await this.#run(command, path, ["run", "list", "--commit", commit, "--json", "workflowName,url,status,conclusion"]);
    const runs = latestRuns(JSON.parse(out) as WorkflowRun[]);
    if (runs.length === 0 || runs.some((r) => r.status === "running")) return null;
    return { failed: runs.filter((r) => r.status === "failed").map((r) => `${r.workflow}: ${r.url}`) };
  }

  #run(command: string, cwd: string, args: string[]): Promise<string> {
    const env = { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", HOME: homedir(), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const out: Buffer[] = [];
        const errors: Buffer[] = [];
        const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
        child.stdin?.end();
        child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
        child.stderr?.on("data", (chunk: Buffer) => errors.length < 20 && errors.push(chunk));
        child.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
          else reject(new Error(Buffer.concat(errors).toString("utf8").trim().slice(0, 200) || tr("gh nie odpowiedział.", "gh did not answer.")));
        });
      };
      this.#children.spawn({ label: "gh", command, args, cwd, env, onStarted }).catch(reject);
    });
  }
}
