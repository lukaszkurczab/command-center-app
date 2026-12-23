import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TaskCandidate } from "@command-center/core";
import { withDeadline } from "./reader.ts";

const closed = /zamkni|zrobion|odroczon|anulowan|zablokowan|czeka_decyzja/i;
const frontStatus = /^status:\s*(.+)$/m;
const cardText = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n/, "").trim().slice(0, 6_000);

/**
 * The open tasks of a project, to match a short order against. The cards in `docs/task-details`
 * come first (the owner writes the work there), then `program.json` items that have no card. Nothing here is a plan
 * of its own: when both disagree, a task is still found once, and a missing source gives fewer candidates, not an error.
 * `taken` tells which ids another run already works on.
 */
export async function taskCandidates(vaultPath: string, taken: (id: string) => boolean): Promise<TaskCandidate[]> {
  const general = existsSync(join(vaultPath, "Ogólne")) ? join(vaultPath, "Ogólne") : vaultPath;
  const found = new Map<string, TaskCandidate>();
  const prompt = (id: string, title: string, details: string) => [
    `Zadanie ${id}: ${title}`,
    details ? `Opis zadania z sejfu:\n${details}` : "Plan nie podaje opisu: znajdź go w sejfie po tytule lub identyfikatorze i wykonaj zadanie, które opisuje.",
    "Jeśli z karty albo planu wynika, że zadanie pominięto, zablokowano albo czeka na decyzję właściciela, niczego nie zmieniaj: napisz dlaczego i zapytaj, czy wykonać je mimo to.",
    `Sejf projektu: ${vaultPath}. Zanim zaczniesz, przeczytaj AGENTS.md projektu.`,
  ].filter(Boolean).join("\n\n");

  const dir = join(general, "docs", "task-details");
  for (const file of existsSync(dir) ? await withDeadline(dir, readdir(dir)) : []) {
    if (!file.endsWith(".md")) continue;
    const id = file.slice(0, -3);
    const text = await withDeadline(join(dir, file), readFile(join(dir, file), "utf8"));
    const status = frontStatus.exec(text)?.[1]?.trim() ?? "";
    // A card without a status is not known to be open: it is left out rather than guessed.
    if (status === "" || closed.test(status) || taken(id)) continue;
    const heading = /^#\s+(.+)$/m.exec(text)?.[1] ?? id;
    const title = heading.replace(new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[—–:-]\\s*`), "").trim();
    found.set(id, { id, title, status, prompt: prompt(id, title, cardText(text)) });
  }

  const program = existsSync(join(general, "Stan prac", "program.json")) ? await withDeadline(join(general, "Stan prac", "program.json"), readFile(join(general, "Stan prac", "program.json"), "utf8")) : null;
  try {
    for (const item of program ? (JSON.parse(program) as { items?: { id: string; title: string; status: string }[] }).items ?? [] : []) {
      if (found.has(item.id) || taken(item.id) || !["gotowe", "w_toku", "zaplanowane"].includes(item.status)) continue;
      found.set(item.id, { id: item.id, title: item.title, status: item.status === "gotowe" ? "gotowe do startu" : item.status.replace("_", " "), prompt: prompt(item.id, item.title, "") });
    }
  } catch {
    // an unreadable program.json leaves the cards alone
  }
  // Free tasks first, then planned ones, then those already in progress: "the next task" lands on the first line.
  const rank = (c: TaskCandidate) => (c.status === "w toku" ? 2 : c.status === "gotowe do startu" ? 0 : 1);
  return [...found.values()].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id, "pl", { numeric: true }));
}
