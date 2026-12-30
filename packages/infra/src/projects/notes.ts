import { tr } from "@command-center/contracts";
import type { Project } from "@command-center/contracts";

/** Pure readers of the vault's formats. A file that does not match gives nothing, never a guess. */
export const plain = (text: string) => text.replace(/!?\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1");

/** The day written in a heading, `2026-12-07` or the Polish `07.12.2026`, as an ISO day; "" when it has none. */
function dayIn(text: string): string {
  const iso = /(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  const polish = /\b(\d{2})\.(\d{2})\.(\d{4})\b/.exec(text);
  return iso ?? (polish ? `${polish[3]}-${polish[2]}-${polish[1]}` : "");
}

/** The code moved on for more than three days after the day the state was written. */
export const stateBehind = (date: string, latestCommit: number): boolean => latestCommit - Date.parse(date) > 4 * 86_400_000;

/** What the start page lists under "Czeka na właściciela", one entry per list item; a settled item (struck through `~~…~~` or ticked `[x]`) and one that only says nothing waits ("Nic.", "Brak spraw…") are left out; null when the section is missing. */
export function waitingSection(markdown: string): string[] | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((l) => /^#{2,3}\s+Czeka na właściciela/.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, n) => n > start && /^#{1,6}\s/.test(l));
  const item = /^(?:[-*]|\d+\.)\s+(?!~~|\[x\]|Nic(?:\s*[.:;,—–]|\s*$|\s+nie\s+czeka)|Brak\s+(?:zapisanych\s+)?spraw(?!\p{L}))(\S.*)$/iu;
  return lines.slice(start + 1, end < 0 ? lines.length : end).flatMap((l) => { const found = item.exec(l); return found ? [plain(found[1]!).trim()] : []; });
}

/** The section about the current state: the newest dated "Stan…" heading, otherwise the first one. `date` is the day in its heading. */
export function stateSection(markdown: string): { heading: string; text: string; date: string } | null {
  const lines = markdown.split("\n");
  const found: { heading: string; text: string; date: string }[] = [];
  lines.forEach((line, i) => {
    const match = /^(#{2,3})\s+(Stan\b.*)$/.exec(line);
    if (!match || /^Stan tej notatki/.test(match[2]!)) return;
    const end = lines.findIndex((next, n) => n > i && /^#{1,6}\s/.test(next) && next.indexOf(" ") <= match[1]!.length);
    const text = plain(lines.slice(i + 1, end < 0 ? lines.length : end).join("\n")).trim();
    if (text !== "") found.push({ heading: plain(match[2]!), text: text.length > 2_000 ? `${text.slice(0, 2_000)}…` : text, date: dayIn(match[2]!) });
  });
  return found.reduce<(typeof found)[number] | null>((a, b) => (!a || b.date > a.date ? b : a), null);
}

interface Item { id: string; title: string; stage: string; status: string; note?: string; depends_on?: string[] }
interface Program {
  updated?: string;
  stages: { id: string; name: string; order: number }[];
  items: Item[];
  decisions?: { id: string; question: string; rec?: string; blocks?: string; status: string }[];
  blockers?: { id: string; text: string; who?: string; status: string }[];
}

export function programPlan(json: string, details: (id: string) => string | null): NonNullable<Project["plan"]> {
  const program = JSON.parse(json) as Program;
  if (!Array.isArray(program.items) || !Array.isArray(program.stages)) throw new Error(tr("program.json: brak `items` albo `stages`", "program.json: `items` or `stages` is missing"));
  const stages = [...program.stages].sort((a, b) => a.order - b.order);
  const order = new Map(stages.map((s, i) => [s.id, i]));
  const done = new Set(program.items.filter((i) => i.status === "zamkniete").map((i) => i.id));
  const task = (i: Item) => ({ id: i.id, title: i.title, stage: stages[order.get(i.stage) ?? -1]?.name ?? i.stage, note: i.note ?? "", details: details(i.id) });
  const byStage = (a: Item, b: Item) => (order.get(a.stage) ?? 99) - (order.get(b.stage) ?? 99);
  const ready = program.items.filter((i) => i.status === "gotowe").sort(byStage);
  const planned = program.items.filter((i) => i.status === "zaplanowane" && (i.depends_on ?? []).every((d) => done.has(d))).sort(byStage);
  return {
    updated: program.updated ?? "",
    stages: stages.map((s) => {
      const items = program.items.filter((i) => i.stage === s.id && i.status !== "odroczone");
      return { id: s.id, name: s.name, total: items.length, done: items.filter((i) => i.status === "zamkniete").length, active: items.filter((i) => i.status === "w_toku").length };
    }).filter((s) => s.total > 0),
    decisions: [
      ...(program.decisions ?? []).filter((d) => d.status === "otwarta").map((d) => ({ id: d.id, question: d.question, recommendation: d.rec ?? "", blocks: d.blocks ?? "" })),
      ...program.items.filter((i) => i.status === "czeka_decyzja").map((i) => ({ id: i.id, question: i.title, recommendation: "", blocks: i.note ?? "" })),
    ],
    blockers: (program.blockers ?? []).filter((b) => b.status === "otwarty").map((b) => ({ id: b.id, text: b.text, who: b.who ?? "" })),
    active: program.items.filter((i) => i.status === "w_toku").sort(byStage).map(task),
    next: [...ready, ...planned].slice(0, 8).map(task),
  };
}

/** Rows of the device-check table whose "Urządzenie" column is not a full PASS yet. */
export function pendingDeviceChecks(markdown: string): string[] {
  const rows = markdown.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  const column = rows[0]?.indexOf("Urządzenie") ?? -1;
  if (column < 0) return [];
  return rows.slice(2).filter((r) => r[column] !== undefined && !/^\*\*PASS(?! częściowy)/.test(r[column]!)).map((r) => plain(r[0]!.replaceAll("**", "")));
}
