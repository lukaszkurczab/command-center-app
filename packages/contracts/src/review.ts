import { z } from "zod";

/** Starts a message the app itself sends back to Claude. It reads as an order, but never as the owner's words or consent. */
export const reviewMark = "[Kontrola wyniku]";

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
