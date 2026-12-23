import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Automation, Schedule } from "@command-center/contracts";
import { AppError, errorMessage, lastDue } from "@command-center/core";

const name = /^[a-z0-9][a-z0-9-]*$/;
/** The header the Claude app reads, and the instruction below it. */
const parts = (text: string): [string, string] => {
  const found = /^(---\n[\s\S]*?\n---\n)([\s\S]*)$/.exec(text);
  return found ? [found[1]!, found[2]!] : ["", text];
};

export type AutomationFile = Pick<Automation, "id" | "description" | "prompt" | "changedAt">;

/** The owner's scheduled Claude tasks: a folder each, with the instruction in SKILL.md. */
export function listAutomations(dir: string): AutomationFile[] {
  let ids: string[];
  try { ids = readdirSync(dir); } catch { return []; }
  return ids.filter((id) => name.test(id)).sort().flatMap((id) => {
    try {
      const path = join(dir, id, "SKILL.md");
      const [head, prompt] = parts(readFileSync(path, "utf8"));
      return [{ id, description: /^description:[ \t]*(.*)$/m.exec(head)?.[1]?.trim() ?? "", prompt: prompt.trim(), changedAt: statSync(path).mtime.toISOString() }];
    } catch { return []; } // a folder without an instruction is not a task
  });
}

/** Replaces the instruction of a task that exists; the header stays as it was. */
export function saveAutomation(dir: string, id: string, prompt: string): void {
  if (!name.test(id)) throw new AppError("VALIDATION", "This is not a name of a scheduled task");
  const path = join(dir, id, "SKILL.md");
  let before: string;
  try { before = readFileSync(path, "utf8"); } catch { throw new AppError("NOT_FOUND", "There is no scheduled task with this name"); }
  const [head] = parts(before);
  // Written beside and renamed, so a task that starts now reads the old or the new instruction, never half of one.
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${head}${head ? "\n" : ""}${prompt.trim()}\n`, { mode: statSync(path).mode });
  renameSync(temporary, path);
}

/** A schedule as kept on disk. `mark` is the moment up to which its times are settled: the last save or the last start. */
export interface StoredSchedule extends Schedule { mark: number; startedAt: number | null; failure: string | null }

export function readSchedules(file: string): Record<string, StoredSchedule> {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { return {}; } // nothing scheduled yet
  return JSON.parse(text) as Record<string, StoredSchedule>;
}

function change(file: string, id: string, next: (before: StoredSchedule | undefined) => StoredSchedule | undefined): void {
  const all = readSchedules(file);
  const after = next(all[id]);
  if (!after) return;
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ ...all, [id]: after }, null, 2), { mode: 0o600 });
  renameSync(temporary, file);
}

/** A time that passed before the save is not made up for: the schedule counts from now. */
export const saveSchedule = (file: string, id: string, schedule: Schedule, now: number): void =>
  change(file, id, (before) => ({ ...schedule, mark: now, startedAt: before?.startedAt ?? null, failure: null }));

/** Starts each task whose time has come since its mark. Called every minute while the app is open. */
export async function startDue(file: string, tasks: readonly AutomationFile[], now: number, start: (task: AutomationFile, schedule: Schedule) => Promise<unknown>): Promise<void> {
  for (const [id, schedule] of Object.entries(readSchedules(file))) {
    const due = schedule.enabled ? lastDue(schedule, now) : null;
    if (due === null || due <= schedule.mark) continue;
    // Marked before the start, so a start that fails or takes long is not tried again a minute later.
    change(file, id, (before) => before && { ...before, mark: now });
    let failure: string | null = null;
    try {
      const task = tasks.find((t) => t.id === id);
      if (!task) throw new AppError("NOT_FOUND", "There is no scheduled task with this name");
      await start(task, schedule);
    } catch (error) { failure = errorMessage(error); }
    change(file, id, (before) => before && { ...before, failure, startedAt: failure === null ? now : before.startedAt });
  }
}
