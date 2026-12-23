import type { Project, ProjectGithub } from "@command-center/contracts";

export interface Signal { tone: "bad" | "wait"; text: string }

/** What the evidence says about a project, by fixed rules (no model judges it). `github` is null until it is read. */
export function healthSignals(project: Pick<Project, "plan" | "repos"> & Partial<Pick<Project, "waiting">>, github: ProjectGithub | null): Signal[] {
  const bad: string[] = [];
  const wait: string[] = [];
  for (const repo of github ?? []) {
    if (repo.problem !== null && repo.fetchedAt !== null) wait.push(`GitHub nieaktualny: ${repo.name}`);
    for (const ci of repo.ci) if (ci.status === "failed") bad.push(`CI czerwone: ${repo.name}, ${ci.workflow}`);
    for (const pr of repo.prs) {
      const name = `PR ${pr.number} w ${repo.name}`;
      if (pr.checks === "failed") bad.push(`${name}: testy nie przechodzą`);
      else if (pr.review === "changes_requested") wait.push(`${name}: poprosili o zmiany`);
      else if (!pr.draft) wait.push(pr.review === "approved" ? `${name}: zatwierdzony, czeka na scalenie` : `${name}: czeka na przegląd`);
    }
  }
  const decisions = (project.plan?.decisions.length ?? 0) + (project.waiting?.length ?? 0);
  if (decisions > 0) wait.push(`Decyzje do podjęcia: ${decisions}`);
  const blockers = project.plan?.blockers.length ?? 0;
  if (blockers > 0) wait.push(`Blokery: ${blockers}`);
  for (const repo of project.repos) {
    if (repo.uncommitted > 0) wait.push(`Niezapisane pliki w ${repo.name}: ${repo.uncommitted}`);
    if (repo.unpushed) wait.push(`Niewypchnięte commity w ${repo.name}: ${repo.unpushed}`);
  }
  return [...bad.map((text) => ({ tone: "bad" as const, text })), ...wait.map((text) => ({ tone: "wait" as const, text }))];
}

/** At most `limit` projects without asking for more; one with something waiting is never hidden. */
export function visibleProjects<T extends Pick<Project, "plan" | "repos">>(projects: T[], limit = 8): T[] {
  const waiting = projects.filter((p) => healthSignals(p, null).length > 0);
  const quiet = projects.filter((p) => !waiting.includes(p));
  return [...waiting, ...quiet.slice(0, Math.max(0, limit - waiting.length))];
}
