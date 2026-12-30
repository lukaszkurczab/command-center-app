import { z } from "zod";

export const grades = ["failed", "much_help", "little_help", "solo"] as const;
export const gradeSchema = z.enum(grades);
export type Grade = z.infer<typeof gradeSchema>;
export const difficulties = ["easy", "medium", "hard"] as const;
export const maxCodeChars = 100_000;

/** What running the tests showed. A hidden case never carries its input, its expected value or a message. */
export const testReportSchema = z.object({
  outcome: z.enum(["passed", "failed", "timeout", "memory", "error"]),
  cases: z.array(z.object({ name: z.string(), hidden: z.boolean(), passed: z.boolean(), message: z.string().nullable() })),
  output: z.string(),
});
export type TestReport = z.infer<typeof testReportSchema>;

export const learningViewSchema = z.object({
  task: z.object({ id: z.string(), title: z.string(), topic: z.string(), difficulty: z.enum(difficulties), statement: z.string(), estimatedMinutes: z.number().int() }).nullable(),
  /** The hints asked for so far, lowest level first, and how many there are. */
  hints: z.array(z.string()),
  hintCount: z.number().int(),
  code: z.string(),
  /** How each earlier attempt at this task went, oldest first. */
  attempts: z.array(gradeSchema),
  /** The day of the earliest coming review, when nothing is due now. */
  upcoming: z.string().nullable(),
  problems: z.array(z.string()),
});
export type LearningView = z.infer<typeof learningViewSchema>;
/** Where the owner stands: every topic with one mark for each of its tasks, and the days on which reviews come due, earliest first. */
export const learningProgressSchema = z.object({
  topics: z.array(z.object({ topic: z.string(), tasks: z.array(z.enum(["solved", "tried", "new"])) })),
  reviews: z.array(z.string()),
});
export type LearningProgress = z.infer<typeof learningProgressSchema>;
export const attemptResultSchema = z.object({ grade: gradeSchema, nextReviewOn: z.string(), report: testReportSchema });
export type AttemptResult = z.infer<typeof attemptResultSchema>;
