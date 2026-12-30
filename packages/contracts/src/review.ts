import { z } from "zod";

/** Starts a message the app itself sends back to Claude. It reads as an order, but never as the owner's words or consent. */
export const reviewMark = "[Kontrola wyniku]";
/** Starts the message that sends a run back over a conflict with its target branch. */
export const conflictMark = `${reviewMark} Konflikt:`;
/** Starts the message that hands over what the second reader of an audit found. */
export const readingMark = `${reviewMark} Drugie czytanie:`;

/** Starts the message that hands a task the reports of the tasks it started. Under `reviewMark`, so it never counts as the owner's words. */
export const taskReportMark = `${reviewMark} Wynik zadania:`;

/** Starts what the app tells a task about the others at work (ADR-109). Under `reviewMark` for the same reason. */
export const otherTaskMark = `${reviewMark} Inne zadania:`;

/** How the independent check of a turn ended (ADR-084). `error`: it did not happen, which is never the same as passing. */
export const reviewSchema = z.object({
  state: z.enum(["running", "passed", "gaps", "error"]),
  gaps: z.array(z.string().max(700)).max(12),
  /** What only the owner can do, such as a look at their own phone. */
  owner: z.array(z.string().max(700)).max(12),
});
export type Review = z.infer<typeof reviewSchema>;

/** What the checking Claude answers with. */
export const reviewAnswerSchema = z.object({
  requirements: z.array(z.object({ text: z.string(), met: z.enum(["yes", "no", "owner"]), evidence: z.string() })),
  problems: z.array(z.object({ what: z.string(), evidence: z.string() })),
});

/** What the second reader of an audit answers with; `covered` says what it read, so that an empty list is not mistaken for no reading. */
export const readingAnswerSchema = z.object({
  covered: z.array(z.string()),
  findings: z.array(z.object({ what: z.string(), evidence: z.string() })),
});
