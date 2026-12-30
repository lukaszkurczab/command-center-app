import { tr } from "@command-center/contracts";
import type { Project, ProjectGithub, ProjectTask } from "@command-center/contracts";

export interface Signal {
  tone: "bad" | "wait"; text: string;
  /** Only a number, which the indicators already show; the others also say where. */
  counted?: true;
}

/** What the evidence says about a project, by fixed rules (no model judges it). `github` is null until it is read. */
export function healthSignals(project: Pick<Project, "plan" | "repos"> & Partial<Pick<Project, "waiting">>, github: ProjectGithub | null): Signal[] {
  const bad: string[] = [];
  const wait: string[] = [];
  const counted: string[] = [];
  for (const repo of github ?? []) {
    if (repo.problem !== null && repo.fetchedAt !== null) wait.push(tr(`GitHub nieaktualny: ${repo.name}`, `GitHub data is out of date: ${repo.name}`));
    for (const ci of repo.ci) if (ci.status === "failed") bad.push(tr(`CI czerwone: ${repo.name}, ${ci.workflow}`, `CI is red: ${repo.name}, ${ci.workflow}`));
    for (const pr of repo.prs) {
      const name = tr(`PR ${pr.number} w ${repo.name}`, `PR ${pr.number} in ${repo.name}`);
      if (pr.checks === "failed") bad.push(tr(`${name}: testy nie przechodzą`, `${name}: tests are failing`));
      else if (pr.review === "changes_requested") wait.push(tr(`${name}: poprosili o zmiany`, `${name}: changes requested`));
      else if (!pr.draft) wait.push(pr.review === "approved" ? tr(`${name}: zatwierdzony, czeka na scalenie`, `${name}: approved, waiting to be merged`) : tr(`${name}: czeka na przegląd`, `${name}: waiting for review`));
    }
  }
  const decisions = (project.plan?.decisions.length ?? 0) + (project.waiting?.length ?? 0);
  if (decisions > 0) counted.push(tr(`Decyzje do podjęcia: ${decisions}`, `Decisions to make: ${decisions}`));
  const blockers = project.plan?.blockers.length ?? 0;
  if (blockers > 0) counted.push(tr(`Blokery: ${blockers}`, `Blockers: ${blockers}`));
  for (const repo of project.repos) {
    if (repo.uncommitted > 0) wait.push(tr(`Niezapisane pliki w ${repo.name}: ${repo.uncommitted}`, `Uncommitted files in ${repo.name}: ${repo.uncommitted}`));
    if (repo.unpushed) wait.push(tr(`Niewypchnięte commity w ${repo.name}: ${repo.unpushed}`, `Unpushed commits in ${repo.name}: ${repo.unpushed}`));
  }
  return [...bad.map((text) => ({ tone: "bad" as const, text })), ...wait.map((text) => ({ tone: "wait" as const, text })), ...counted.map((text) => ({ tone: "wait" as const, text, counted: true as const }))];
}

export interface Gauge { label: string; value: string; tone: "bad" | "wait" | "good" | undefined }

/** The same evidence as numbers, one per kind, so a glance tells which kind of thing waits. `github` null: not read, shown as unknown. */
export function healthGauges(project: Pick<Project, "plan" | "repos"> & Partial<Pick<Project, "waiting">>, github: ProjectGithub | null): Gauge[] {
  const ci = (github ?? []).flatMap((r) => r.ci);
  const red = ci.filter((c) => c.status === "failed").length;
  const prs = (github ?? []).flatMap((r) => r.prs).filter((p) => !p.draft || p.checks === "failed");
  const count = (label: string, n: number): Gauge => ({ label, value: String(n), tone: n > 0 ? "wait" : undefined });
  const sum = (of: (repo: Project["repos"][number]) => number) => project.repos.reduce((total, repo) => total + of(repo), 0);
  return [
    // Every number counts what waits, so zero is calm everywhere; a green zero says that CI was read and passes.
    { label: tr("Czerwone CI", "Red CI"), value: github === null ? "?" : ci.length === 0 ? "—" : String(red), tone: red > 0 ? "bad" : ci.length > 0 ? "good" : undefined },
    { label: tr("Otwarte PR", "Open PRs"), value: github === null ? "?" : String(prs.length), tone: prs.some((p) => p.checks === "failed") ? "bad" : prs.length > 0 ? "wait" : undefined },
    count(tr("Decyzje", "Decisions"), (project.plan?.decisions.length ?? 0) + (project.waiting?.length ?? 0)),
    count(tr("Blokery", "Blockers"), project.plan?.blockers.length ?? 0),
    count(tr("Niezapisane", "Uncommitted"), sum((r) => r.uncommitted)),
    count(tr("Niewypchnięte", "Unpushed"), sum((r) => r.unpushed ?? 0)),
  ];
}

/** At most `limit` projects without asking for more; one with something waiting is never hidden. */
export function visibleProjects<T extends Pick<Project, "plan" | "repos">>(projects: T[], limit = 8): T[] {
  const waiting = projects.filter((p) => healthSignals(p, null).length > 0);
  const quiet = projects.filter((p) => !waiting.includes(p));
  return [...waiting, ...quiet.slice(0, Math.max(0, limit - waiting.length))];
}

/** Something only the owner can move. `raw` is the whole entry, as an order quotes it. */
export interface Matter { kind: "decision" | "blocker"; id: string | null; text: string; recommendation: string; blocks: string; who: string; raw: string }

export function mattersOf(project: Pick<Project, "plan" | "waiting">): Matter[] {
  return [
    ...(project.plan?.decisions ?? []).map((d): Matter => ({
      kind: "decision", id: d.id, text: d.question, recommendation: d.recommendation, blocks: d.blocks, who: "",
      raw: [`${d.id} ${d.question}`, d.recommendation && `Rekomendacja: ${d.recommendation}`, d.blocks && `Blokuje: ${d.blocks}`].filter(Boolean).join("\n"),
    })),
    ...(project.plan?.blockers ?? []).filter((b) => b.who !== "wykonawca").map((b): Matter => ({ kind: "blocker", id: b.id, text: b.text, recommendation: "", blocks: "", who: b.who, raw: `${b.id} ${b.text}` })),
    ...project.waiting.map((w): Matter => ({ kind: "decision", id: null, text: w, recommendation: "", blocks: "", who: "", raw: w })),
  ];
}

export type Lead =
  | { kind: "matter"; matter: Matter }
  | { kind: "ci"; repo: string; ci: ProjectGithub[number]["ci"][number] }
  | { kind: "active" | "next"; task: ProjectTask }
  | { kind: "calm" };

/** The one thing to put in front: what only the owner can move, then what is broken, then the work itself. */
export function leadOf(project: Pick<Project, "plan" | "waiting">, github: ProjectGithub | null): Lead {
  const matter = mattersOf(project)[0];
  if (matter) return { kind: "matter", matter };
  // A stale reading may already be green again, so it does not lead.
  for (const repo of github ?? []) {
    const ci = repo.problem === null ? repo.ci.find((c) => c.status === "failed") : undefined;
    if (ci) return { kind: "ci", repo: repo.name, ci };
  }
  const active = project.plan?.active[0];
  if (active) return { kind: "active", task: active };
  const next = project.plan?.next[0];
  return next ? { kind: "next", task: next } : { kind: "calm" };
}
