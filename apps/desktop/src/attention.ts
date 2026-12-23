import type { ClaudeStatus, ProjectsGithub, RunSummary } from "@command-center/contracts";

export type Target = { kind: "run"; id: string } | { kind: "project"; name: string } | { kind: "plan" };
export interface AttentionItem { id: string; label: string; title: string; detail: string; tone: "bad" | "wait" | "info"; action: string; target: Target }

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
  events: readonly { id: string; title: string; startAt: number }[]; now: number;
}): { items: AttentionItem[]; more: number } {
  const { runs, github, now } = input;
  const run = (r: RunSummary, label: string, detail: string, tone: AttentionItem["tone"], action: string): AttentionItem =>
    ({ id: `${label}-${r.id}`, label, title: r.title, detail, tone, action, target: { kind: "run", id: r.id } });
  const fresh = (r: RunSummary) => r.finishedAt !== null && now - r.finishedAt < recentMs;
  const repos = github.flatMap((p) => p.repos.map((repo) => ({ project: p.name, repo })));
  const project = (name: string, id: string, label: string, title: string, detail: string, tone: AttentionItem["tone"]): AttentionItem =>
    ({ id, label, title, detail, tone, action: "Otwórz projekt", target: { kind: "project", name } });

  /** The fix is on GitHub and the workflow has not run since: nothing to do but wait. A newer failure counts again. */
  const fixed = (workflow: string, repo: string, failedAt: number) => runs.some((r) =>
    r.plan?.delivery === "pushed" && r.finishedAt !== null && r.finishedAt > failedAt && r.title.startsWith(ciFixOrder(workflow, repo)));

  const all: AttentionItem[] = [
    ...runs.filter((r) => r.status === "awaiting_approval").map((r) => run(r, "Zgoda", "Claude czeka i trzyma kolejkę", "bad", "Odpowiedz")),
    ...runs.filter((r) => r.status === "interrupted" && r.plan?.ask).map((r) => run(r, "Pytanie", r.plan!.ask!.question ?? "Wybierz model", "wait", "Odpowiedz")),
    ...runs.filter((r) => r.status === "failed" && fresh(r)).map((r) => run(r, "Błąd", "Praca się nie udała", "bad", "Zobacz")),
    ...runs.filter((r) => r.plan?.verification === "failed" && !r.plan.delivery).map((r) => run(r, "Testy", "Sprawdzenie nie przeszło", "bad", "Zobacz")),
    ...runs.filter((r) => r.status === "completed" && r.plan?.review?.state === "gaps" && !r.plan.delivery).map((r) => run(r, "Braki", r.plan!.review!.gaps[0] ?? "Praca nie jest kompletna", "bad", "Zobacz")),
    ...runs.filter((r) => r.status === "completed" && r.plan?.review?.state === "error" && !r.plan.delivery).map((r) => run(r, "Kontrola", "Nie sprawdzono, czy praca jest kompletna", "wait", "Zobacz")),
    ...repos.flatMap(({ project: name, repo }) => repo.ci.filter((c) => c.status === "failed" && repo.problem === null && !fixed(c.workflow, repo.name, c.createdAt))
      .map((c) => project(name, `ci-${repo.name}-${c.workflow}`, "CI", `${repo.name}: ${c.workflow}`, "CI czerwone", "bad"))),
    ...runs.filter((r) => r.status === "completed" && r.plan?.changed && !r.plan.delivery && r.plan.verification !== "failed" && (r.plan.review?.state ?? "passed") === "passed" && r.worktreePath)
      .map((r) => run(r, "Odbiór", "Zmiany czekają na scalenie", "wait", "Przejrzyj")),
    ...runs.filter((r) => r.plan?.delivery === "merged" && fresh(r)).map((r) => run(r, "Wypchnij", "Scalone, jeszcze niewypchnięte", "wait", "Otwórz")),
    ...runs.filter((r) => r.status === "completed" && r.plan?.review?.state === "passed" && r.plan.review.owner.length > 0 && r.plan.delivery && fresh(r))
      .map((r) => run(r, "Do sprawdzenia", r.plan!.review!.owner[0]!, "wait", "Zobacz")),
    ...repos.flatMap(({ project: name, repo }) => repo.prs.filter((p) => !p.draft && repo.problem === null)
      .map((p) => project(name, `pr-${repo.name}-${p.number}`, "PR", `${repo.name} #${p.number}: ${p.title}`, p.review === "approved" ? "Zatwierdzony, czeka na scalenie" : "Czeka na przegląd", "wait"))),
    ...(input.limit?.pausedUntil ? [{ id: "limit", label: "Limit", title: "Kolejka Claude czeka na reset", detail: "Ruszy sama", tone: "info" as const, action: "Otwórz", target: { kind: "plan" as const } }] : []),
    ...input.events.filter((e) => e.startAt > now && e.startAt - now <= 3_600_000)
      .map((e) => ({ id: `event-${e.id}`, label: "Za chwilę", title: e.title, detail: `za ${Math.max(1, Math.round((e.startAt - now) / 60_000))} min`, tone: "info" as const, action: "Plan", target: { kind: "plan" as const } })),
  ];
  return { items: all.slice(0, attentionLimit), more: Math.max(0, all.length - attentionLimit) };
}
