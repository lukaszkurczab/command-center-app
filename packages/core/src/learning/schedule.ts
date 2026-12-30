import type { Grade, LearningProgress } from "@command-center/contracts";

export interface TaskMeta { id: string; topic: string; difficulty: "easy" | "medium" | "hard"; prerequisites: string[] }
export interface PastAttempt { task: string; at: number; grade: Grade }

/** Days until the next look, by how it went. The first values are a heuristic to tune (direction document 5.2). */
const failedDays: Record<Exclude<Grade, "solo">, number> = { failed: 1, much_help: 2, little_help: 3 };
const soloDays = [7, 14, 30, 60];
const rank = { easy: 0, medium: 1, hard: 2 } as const;

export function gradeOf(passed: boolean, helpLevel: number): Grade {
  if (!passed) return "failed";
  return helpLevel === 0 ? "solo" : helpLevel <= 2 ? "little_help" : "much_help";
}

/** The local day, as `YYYY-MM-DD`, `days` after `at`. */
export function dayAfter(at: number, days: number): string {
  const date = new Date(at);
  date.setDate(date.getDate() + days);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** When a task comes back, from all its attempts, oldest first. */
export function reviewOn(attempts: readonly PastAttempt[]): string | null {
  const last = attempts.at(-1);
  if (!last) return null;
  if (last.grade !== "solo") return dayAfter(last.at, failedDays[last.grade]);
  let streak = 0;
  for (let i = attempts.length - 1; i >= 0 && attempts[i]!.grade === "solo"; i--) streak++;
  return dayAfter(last.at, soloDays[Math.min(streak, soloDays.length) - 1]!);
}

/** One task, or none: due reviews first, then a new one of the current topic whose prerequisites are done, easiest first. */
export function nextTask<T extends TaskMeta>(tasks: readonly T[], history: readonly PastAttempt[], now: number, skip: readonly string[] = []): { task: T | null; upcoming: string | null } {
  const attempts = [...history].sort((a, b) => a.at - b.at);
  const of = (id: string) => attempts.filter((a) => a.task === id);
  const today = dayAfter(now, 0);
  const open = tasks.filter((t) => !skip.includes(t.id));
  const due = open.flatMap((t) => { const on = reviewOn(of(t.id)); return on && on <= today ? [{ t, on }] : []; })
    .sort((a, b) => a.on.localeCompare(b.on) || a.t.id.localeCompare(b.t.id));
  if (due[0]) return { task: due[0].t, upcoming: null };

  const solved = new Set(attempts.filter((a) => a.grade === "solo" || a.grade === "little_help").map((a) => a.task));
  const known = new Set([...solved, ...tasks.filter((t) => solved.has(t.id)).map((t) => t.topic)]);
  const current = tasks.find((t) => t.id === attempts.at(-1)?.task)?.topic;
  const fresh = open.filter((t) => of(t.id).length === 0 && t.prerequisites.every((p) => known.has(p)))
    .sort((a, b) => Number(a.topic !== current) - Number(b.topic !== current) || rank[a.difficulty] - rank[b.difficulty] || a.id.localeCompare(b.id));
  if (fresh[0]) return { task: fresh[0], upcoming: null };
  const coming = open.map((t) => reviewOn(of(t.id))).filter((on): on is string => on !== null).sort();
  return { task: null, upcoming: coming[0] ?? null };
}

/** A task counts as solved by how its last attempt went; a review past its day is still listed, on that day. */
export function progress(tasks: readonly TaskMeta[], history: readonly PastAttempt[]): LearningProgress {
  const attempts = [...history].sort((a, b) => a.at - b.at);
  const topics = new Map<string, LearningProgress["topics"][number]["tasks"]>();
  const reviews: string[] = [];
  for (const task of tasks) {
    const own = attempts.filter((a) => a.task === task.id);
    const last = own.at(-1)?.grade;
    topics.set(task.topic, [...(topics.get(task.topic) ?? []), !last ? "new" : last === "solo" || last === "little_help" ? "solved" : "tried"]);
    const on = reviewOn(own);
    if (on) reviews.push(on);
  }
  return { topics: [...topics].map(([topic, marks]) => ({ topic, tasks: marks })), reviews: reviews.sort() };
}
