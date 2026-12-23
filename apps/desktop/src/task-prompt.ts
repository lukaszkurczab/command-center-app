import type { Project, ProjectTask } from "@command-center/contracts";

/** What the agent is asked for. A plan note often records what happened, so it must not read as the order. */
export function taskPrompt(project: Project, task: ProjectTask): string {
  return [
    `Zadanie ${task.id}: ${task.title}`,
    task.note.trim() ? `Notatka z planu (historia i kontekst, nie polecenie):\n${task.note.trim()}` : "",
    task.details ? `Opis zadania z sejfu:\n${task.details}` : "Plan nie podaje opisu: znajdź go w sejfie po tytule lub identyfikatorze i wykonaj zadanie, które opisuje.",
    "Jeśli z notatki albo planu wynika, że zadanie pominięto, zablokowano albo czeka na decyzję właściciela, niczego nie zmieniaj: napisz dlaczego i zapytaj, czy wykonać je mimo to.",
    `Sejf projektu: ${project.vaultPath}. Zanim zaczniesz, przeczytaj AGENTS.md projektu.`,
  ].filter(Boolean).join("\n\n");
}

/** A run that failed or was cancelled leaves its task open. */
export const taken = (runs: readonly { title: string; status: string; plan?: { task?: string | undefined } | null }[], id: string): boolean =>
  runs.some((r) => r.status !== "failed" && r.status !== "cancelled" && (r.plan?.task === id || r.title.startsWith(`Zadanie ${id}:`)));
