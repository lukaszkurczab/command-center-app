import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { difficulties, type Grade, grades, tr } from "@command-center/contracts";
import type { PastAttempt, TaskMeta } from "@command-center/core";
import type { Suite } from "./sandbox.ts";

export interface Task extends TaskMeta { title: string; statement: string; starter: string; estimatedMinutes: number }
export interface Session { startedAt: number; help: number; code: string | null }

const head = /^---\n([\s\S]*?)\n---\n/;
/** `key: value` lines of the frontmatter; a value in brackets is a list. */
export function frontmatter(text: string): Record<string, string> {
  return Object.fromEntries((head.exec(text)?.[1] ?? "").split("\n").flatMap((line) => {
    const found = /^(\w+):\s*(.*)$/.exec(line);
    return found ? [[found[1]!, found[2]!.trim()]] : [];
  }));
}
const list = (value: string | undefined) => (value ?? "").replace(/^\[|\]$/g, "").split(",").map((v) => v.trim()).filter(Boolean);
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const folders = (path: string) => (existsSync(path) ? readdirSync(path).filter((name) => !name.startsWith(".")) : []);

/**
 * The Learn material (ADR-067). The vault holds the problems, hints and attempts; the tests and reference solutions
 * stay in the app's data folder, out of the vault and out of sight. History comes from the attempt notes alone.
 */
export class LearningStore {
  readonly #vault: string;
  readonly #data: string;

  constructor(roots: { vault: string; data: string }) {
    this.#vault = roots.vault;
    this.#data = roots.data;
  }

  /** Tasks marked ready that also have tests; anything broken is named instead of guessed. */
  tasks(): { tasks: Task[]; problems: string[] } {
    const tasks: Task[] = [];
    const problems: string[] = [];
    for (const id of folders(join(this.#vault, "Tasks"))) {
      const text = read(join(this.#vault, "Tasks", id, "Problem.md"));
      if (text === null) continue;
      const meta = frontmatter(text);
      if (meta["status"] !== "ready") continue;
      const difficulty = difficulties.find((d) => d === meta["difficulty"]);
      const body = text.replace(head, "").trim();
      const starter = /```js starter\n([\s\S]*?)```/.exec(body);
      if (meta["id"] !== id || !meta["topic"] || !difficulty || !starter || !this.suite(id)) {
        problems.push(tr(`Zadanie ${id}: brakuje id, tematu, trudności, kodu startowego albo testów.`, `Exercise ${id}: the id, topic, difficulty, starter code or tests are missing.`));
        continue;
      }
      const title = /^#\s+(.*)$/m.exec(body)?.[1] ?? id;
      tasks.push({ id, title, topic: meta["topic"], difficulty, prerequisites: list(meta["prerequisites"]), estimatedMinutes: Number(meta["estimated_minutes"]) || 20,
        statement: body.replace(starter[0], "").replace(/^#\s+.*\n/, "").trim(), starter: starter[1]! });
    }
    return { tasks, problems };
  }

  suite(id: string): Suite | null {
    const text = read(join(this.#data, "tasks", safe(id), "tests.json"));
    try {
      const suite = text === null ? null : (JSON.parse(text) as Suite);
      return suite && suite.cases.length > 0 ? suite : null;
    } catch {
      return null;
    }
  }

  hints(id: string): string[] {
    const text = read(join(this.#vault, "Tasks", safe(id), "Hints.md")) ?? "";
    return text.split(/^## Poziom \d+.*$/m).slice(1).map((hint) => hint.trim()).filter(Boolean).slice(0, 5);
  }

  attempts(): PastAttempt[] {
    const root = join(this.#vault, "Attempts");
    return folders(root).flatMap((year) => folders(join(root, year)).flatMap((file) => {
      const meta = frontmatter(read(join(root, year, file)) ?? "");
      const at = Date.parse(meta["date"] ?? "");
      const grade = grades.find((g) => g === meta["grade"]);
      return meta["task"] && at && grade ? [{ task: meta["task"], at, grade }] : [];
    }));
  }

  /** A new note for every attempt; nothing that exists is ever written over. */
  saveAttempt(a: { task: string; at: number; grade: Grade; help: number; minutes: number; code: string; passed: number; total: number; mistake: string; lesson: string }): void {
    const date = new Date(a.at).toISOString();
    const folder = join(this.#vault, "Attempts", date.slice(0, 4));
    mkdirSync(folder, { recursive: true });
    const fence = "`".repeat(Math.max(3, ...[...a.code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    writeFileSync(join(folder, `${date.slice(0, 19).replaceAll(":", "-")}-${safe(a.task)}.md`), `---
task: ${a.task}
date: ${date}
grade: ${a.grade}
help_level: ${a.help}
minutes: ${a.minutes}
tests: ${a.passed}/${a.total}
---

## Kod

${fence}js
${a.code}
${fence}

## Najważniejszy błąd

${a.mistake || "—"}

## Wniosek

${a.lesson || "—"}
`, { flag: "wx" });
  }

  /** What is in progress: kept across restarts, outside the vault. */
  session(id: string): Session | null {
    const text = read(join(this.#data, "sessions", `${safe(id)}.json`));
    return text === null ? null : (JSON.parse(text) as Session);
  }

  saveSession(id: string, session: Session | null): void {
    mkdirSync(join(this.#data, "sessions"), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#data, "sessions", `${safe(id)}.json`), JSON.stringify(session), { mode: 0o600 });
  }
}

const safe = (id: string) => {
  if (!/^[\w-]{1,64}$/.test(id)) throw new Error(`Not a task id: ${id}`);
  return id;
};
