import { locale, tr } from "@command-center/contracts";
import type { ClaudeStatus, Project, ProjectsGithub, RunSummary } from "@command-center/contracts";

export type Target = { kind: "run"; id: string } | { kind: "project"; name: string } | { kind: "plan" } | { kind: "reminder"; id: string };
export interface AttentionItem {
  id: string; label: string; title: string; detail: string; tone: "bad" | "wait" | "info"; action: string; target: Target;
  /** How many matters this one line stands for; one when absent. */
  count?: number;
}
export interface AttentionCount { label: string; tone: AttentionItem["tone"]; count: number }

const recentMs = 3 * 86_400_000;
export const attentionLimit = 7;

/** First line of the order behind "Napraw z Claude"; it becomes the run's title, which tells whose fix it is. */
export const ciFixOrder = (workflow: string, repo: string) => `Napraw czerwone CI: ${workflow} w ${repo}.`;

/**
 * What needs the owner now, most urgent first, from state the app already has (ADR-063): fixed rules, no model,
 * nothing stored. At most seven are shown; the rest is a number.
 */
export function attention(input: {
  runs: readonly RunSummary[]; github: ProjectsGithub; limit: ClaudeStatus["queue"] | null;
  /** Not ticked off yet, from any day; those of a later day are left out. */
  reminders?: readonly { id: string; title: string; startAt: number }[];
  events: readonly { id: string; title: string; startAt: number }[]; now: number;
  /** What each vault's start page lists under "Czeka na właściciela". */
  projects?: readonly Pick<Project, "name" | "waiting">[];
}): { items: AttentionItem[]; more: number; counts: AttentionCount[] } {
  const { runs, github, now } = input;
  const run = (r: RunSummary, label: string, detail: string, tone: AttentionItem["tone"], action: string): AttentionItem =>
    ({ id: `${label}-${r.id}`, label, title: r.title, detail, tone, action, target: { kind: "run", id: r.id } });
  const fresh = (r: RunSummary) => r.finishedAt !== null && now - r.finishedAt < recentMs;
  /** Not delivered, and not thrown away either: a discarded run keeps its verdict but has no copy. An audit changes nothing, so it stays. */
  const open = (r: RunSummary) => !r.plan?.delivery && !(r.plan?.changed && !r.worktreePath);
  const repos = github.flatMap((p) => p.repos.map((repo) => ({ project: p.name, repo })));
  const project = (name: string, id: string, label: string, title: string, detail: string, tone: AttentionItem["tone"]): AttentionItem =>
    ({ id, label, title, detail, tone, action: tr("Otwórz projekt", "Open project"), target: { kind: "project", name } });

  /** The fix is on GitHub and the workflow has not run since: nothing to do but wait. A newer failure counts again. */
  const fixed = (workflow: string, repo: string, failedAt: number) => runs.some((r) =>
    r.plan?.delivery === "pushed" && r.finishedAt !== null && r.finishedAt > failedAt && r.title.startsWith(ciFixOrder(workflow, repo)));

  const all: AttentionItem[] = [
    ...runs.filter((r) => r.status === "awaiting_approval").map((r) => run(r, tr("Zgoda", "Approval"), tr("Claude czeka na Ciebie", "Claude is waiting for you"), "bad", tr("Odpowiedz", "Reply"))),
    ...(input.reminders ?? []).filter((r) => r.startAt < new Date(now).setHours(24, 0, 0, 0)).map((r) => ({
      id: `reminder-${r.id}`, label: tr("Przypomnienie", "Reminder"), title: r.title, tone: r.startAt <= now ? "wait" as const : "info" as const, action: tr("Zrobione", "Done"), target: { kind: "reminder" as const, id: r.id },
      detail: new Date(r.startAt).toLocaleString(locale(), r.startAt < new Date(now).setHours(0, 0, 0, 0) ? { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" }),
    })),
    ...runs.filter((r) => r.status === "interrupted" && r.plan?.ask).map((r) => run(r, tr("Pytanie", "Question"), r.plan!.ask!.question ?? tr("Wybierz model", "Choose a model"), "wait", tr("Odpowiedz", "Reply"))),
    ...runs.filter((r) => r.status === "failed" && fresh(r)).map((r) => run(r, tr("Błąd", "Error"), tr("Praca się nie udała", "The task failed"), "bad", tr("Zobacz", "View"))),
    ...runs.filter((r) => r.plan?.verification === "failed" && open(r)).map((r) => run(r, tr("Testy", "Tests"), tr("Sprawdzenie nie przeszło", "The check failed"), "bad", tr("Zobacz", "View"))),
    ...runs.filter((r) => r.status === "completed" && r.plan?.review?.state === "gaps" && open(r)).map((r) => run(r, tr("Braki", "Gaps"), r.plan!.review!.gaps[0] ?? tr("Praca nie jest kompletna", "The work is not complete"), "bad", tr("Zobacz", "View"))),
    ...runs.filter((r) => r.status === "completed" && r.plan?.review?.state === "error" && open(r)).map((r) => run(r, tr("Kontrola", "Check"), tr("Nie sprawdzono, czy praca jest kompletna", "Not checked whether the work is complete"), "wait", tr("Zobacz", "View"))),
    ...repos.flatMap(({ project: name, repo }) => repo.ci.filter((c) => c.status === "failed" && repo.problem === null && !fixed(c.workflow, repo.name, c.createdAt))
      .map((c) => project(name, `ci-${repo.name}-${c.workflow}`, "CI", `${repo.name}: ${c.workflow}`, tr("CI czerwone", "CI is red"), "bad"))),
    ...runs.filter((r) => r.status === "completed" && r.plan?.changed && open(r) && r.plan.verification !== "failed" && (r.plan.review?.state ?? "passed") === "passed")
      .map((r) => run(r, tr("Odbiór", "Sign-off"), tr("Zostanie tu, aż scalisz albo odrzucisz zmiany", "It stays here until you merge or discard the changes"), "wait", tr("Scal lub odrzuć", "Merge or discard"))),
    ...runs.filter((r) => r.plan?.delivery === "merged" && fresh(r)).map((r) => run(r, tr("Wypchnij", "Push"), tr("Scalone, jeszcze niewypchnięte", "Merged, not pushed yet"), "wait", tr("Otwórz", "Open"))),
    ...repos.flatMap(({ project: name, repo }) => repo.prs.filter((p) => !p.draft && repo.problem === null)
      .map((p) => project(name, `pr-${repo.name}-${p.number}`, "PR", `${repo.name} #${p.number}: ${p.title}`, p.review === "approved" ? tr("Zatwierdzony, czeka na scalenie", "Approved, waiting to be merged") : tr("Czeka na przegląd", "Waiting for review"), "wait"))),
    // One line per project, so a long list in one vault does not push the others out of the seven.
    ...(input.projects ?? []).filter((p) => p.waiting.length > 0)
      .map((p) => ({ ...project(p.name, `waiting-${p.name}`, tr("Decyzja", "Decision"), p.waiting[0]!, p.waiting.length > 1 ? tr(`${p.name} · i jeszcze ${p.waiting.length - 1}`, `${p.name} · and ${p.waiting.length - 1} more`) : p.name, "wait"), count: p.waiting.length })),
    ...(input.limit?.pausedUntil ? [{ id: "limit", label: tr("Limit", "Limit"), title: tr("Kolejka Claude czeka na reset", "The Claude queue is waiting for the reset"), detail: tr("Ruszy sama", "It will start by itself"), tone: "info" as const, action: tr("Otwórz", "Open"), target: { kind: "plan" as const } }] : []),
    ...input.events.filter((e) => e.startAt > now && e.startAt - now <= 3_600_000)
      .map((e) => ({ id: `event-${e.id}`, label: tr("Za chwilę", "Soon"), title: e.title, detail: tr(`za ${Math.max(1, Math.round((e.startAt - now) / 60_000))} min`, `in ${Math.max(1, Math.round((e.startAt - now) / 60_000))} min`), tone: "info" as const, action: tr("Plan", "Plan"), target: { kind: "plan" as const } })),
  ];
  // Counted before the cut to seven, so the tiles tell the whole of it even when the list ends with "and more".
  const counts: AttentionCount[] = [];
  for (const item of all) {
    const kind = counts.find((c) => c.label === item.label);
    if (kind) kind.count += item.count ?? 1;
    else counts.push({ label: item.label, tone: item.tone, count: item.count ?? 1 });
  }
  return { items: all.slice(0, attentionLimit), more: Math.max(0, all.length - attentionLimit), counts };
}

export interface ToCheck { project: string; runs: { id: string; title: string; items: string[] }[]; vault: string[] }

/** What only the owner can check by hand, all of it at once: one sitting with the device instead of one point at a time. */
export function toCheck(runs: readonly RunSummary[], projects: readonly Pick<Project, "name" | "deviceChecks">[]): ToCheck[] {
  const delivered = runs.filter((r) => r.status === "completed" && r.plan?.delivery && r.plan.review?.state === "passed" && r.plan.review.owner.length > 0);
  const names = [...new Set([...delivered.map((r) => r.repositoryName), ...projects.filter((p) => p.deviceChecks.length > 0).map((p) => p.name)])];
  return names.map((project) => ({
    project, vault: projects.find((p) => p.name === project)?.deviceChecks ?? [],
    runs: delivered.filter((r) => r.repositoryName === project).map((r) => ({ id: r.id, title: r.title, items: r.plan!.review!.owner })),
  }));
}
