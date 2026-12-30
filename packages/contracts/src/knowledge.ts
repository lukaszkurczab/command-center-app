import { z } from "zod";

/** The owner's notes (ADR-039, ADR-040). Paths are relative to the vaults folder. */
export const planStatuses = ["aktywny", "odroczony", "zakonczony"] as const;
export const planStatusSchema = z.enum(planStatuses);
export type PlanStatus = z.infer<typeof planStatusSchema>;
/** The file as it is on disk, with a fingerprint: a save is refused when the file changed in the meantime. */
export const noteFileSchema = z.object({ path: z.string(), text: z.string(), hash: z.string() });
export type NoteFile = z.infer<typeof noteFileSchema>;
export const noteRefSchema = z.object({ path: z.string(), title: z.string(), vault: z.string(), snippet: z.string() });
/** `answer` is null when the notes do not say; `sources` are the notes it comes from. */
export const noteAnswerSchema = z.object({ answer: z.string().nullable(), sources: z.array(noteRefSchema.omit({ snippet: true })) });
export type NoteAnswer = z.infer<typeof noteAnswerSchema>;
export const noteSchema = z.object({ path: z.string(), title: z.string(), text: z.string(), truncated: z.boolean() });
export const agendaSchema = z.object({
  /** Open items of the owner's task list, by its headings. */
  sections: z.array(z.object({ title: z.string(), status: planStatusSchema, tasks: z.array(z.object({
    text: z.string(), due: z.string().nullable(),
    /** Where the task is written, and the line as it stands: a change is refused when it no longer does. */
    path: z.string(), line: z.number().int(), raw: z.string(),
  })) })),
  plans: z.array(z.object({ path: z.string(), title: z.string(), updated: z.string(), status: planStatusSchema })),
});
export type NoteRef = z.infer<typeof noteRefSchema>;
/** A scheduled Claude task of the owner: its folder name, what it is for, and the instruction it runs. */
/** When Command Center starts a scheduled task by itself, in the Mac's local time. */
export const scheduleSchema = z.strictObject({
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  repeat: z.enum(["daily", "week", "month"]),
  /** Week: 1 Monday to 7 Sunday. Month: the day of the month. Not read for a daily task. */
  days: z.array(z.number().int().min(1).max(31)).max(31),
  /** The repository the work runs in. */
  repositoryId: z.string().min(1).max(64),
}).refine((s) => s.repeat === "daily" || (s.days.length > 0 && (s.repeat === "month" || s.days.every((d) => d <= 7))), "The schedule names no day");
export type Schedule = z.infer<typeof scheduleSchema>;
export const automationSchema = z.object({
  id: z.string(), description: z.string(), prompt: z.string(), changedAt: z.string(),
  /** Null until the owner sets one here. */
  schedule: scheduleSchema.nullable(),
  nextAt: z.string().nullable(),
  /** The last start by the schedule, and why the last attempt did not start. */
  lastAt: z.string().nullable(),
  failure: z.string().nullable(),
});
export type Automation = z.infer<typeof automationSchema>;
/** A Claude session started outside this app. */
export const claudeSessionRefSchema = z.object({ id: z.string(), title: z.string().nullable(), cwd: z.string().nullable(), changedAt: z.number() });
export type ClaudeSessionRef = z.infer<typeof claudeSessionRefSchema>;
/** `earlier` says that the session has more than the messages given here. */
export const claudeSessionDetailSchema = z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })), earlier: z.boolean() });
export type ClaudeSessionDetail = z.infer<typeof claudeSessionDetailSchema>;
export type Note = z.infer<typeof noteSchema>;
export type Agenda = z.infer<typeof agendaSchema>;
