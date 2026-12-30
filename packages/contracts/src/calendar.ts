import { z } from "zod";

/** The planner (ADR-041): the owner's time blocks belong to Command Center, events to the system calendar. Times are Unix ms. */
export const blockCategories = ["private", "work"] as const;
export const blockCategorySchema = z.enum(blockCategories);
export type BlockCategory = z.infer<typeof blockCategorySchema>;

export const timeBlockSchema = z.object({
  id: z.string(), title: z.string(), category: blockCategorySchema, startAt: z.number().int(), endAt: z.number().int(), tz: z.string(),
  /** Set once the block was written to a calendar; `etag` is what that event looked like. */
  published: z.object({ calendarId: z.string(), eventId: z.string(), etag: z.string() }).nullable(),
  /** The event in the calendar no longer matches the block; the owner chooses which side wins. */
  conflict: z.object({ title: z.string(), startAt: z.number().int(), endAt: z.number().int(), deleted: z.boolean() }).nullable(),
  /** Set when the block is a reminder: its start is when the owner is told, and it stays open until they tick it off. */
  reminder: z.object({ doneAt: z.number().int().nullable(), notifiedAt: z.number().int().nullable() }).nullable(),
});
export type TimeBlock = z.infer<typeof timeBlockSchema>;

export const blockInputSchema = z.strictObject({
  id: z.string().max(64).optional(),
  title: z.string().trim().min(1).max(200),
  category: blockCategorySchema,
  startAt: z.number().int(), endAt: z.number().int(),
  tz: z.string().min(1).max(64),
  /** Read only when the block is created; a reminder stays one. */
  reminder: z.boolean().optional(),
}).refine((b) => b.endAt > b.startAt && b.endAt - b.startAt <= 24 * 3_600_000, "A block ends after it starts and lasts at most a day");
export type BlockInput = z.input<typeof blockInputSchema>;

export const calendarEventSchema = z.object({
  calendarId: z.string(), eventId: z.string(), title: z.string(), category: blockCategorySchema,
  startAt: z.number().int(), endAt: z.number().int(),
  /** All-day events are dates, not instants; `endDate` is the first day after. */
  startDate: z.string().nullable(), endDate: z.string().nullable(),
});
export type CalendarEvent = z.infer<typeof calendarEventSchema>;

export const calendarSourceSchema = z.object({
  id: z.string(), account: z.string(), name: z.string(), category: blockCategorySchema,
  selected: z.boolean(), writable: z.boolean(), syncedAt: z.number().int().nullable(),
});
export type CalendarSource = z.infer<typeof calendarSourceSchema>;

export const calendarStateSchema = z.object({
  /** Whether macOS lets the app see the calendar; `unknown` until it is asked for the first time after a start. */
  access: z.enum(["unknown", "granted", "denied", "notDetermined", "unavailable"]),
  calendars: z.array(calendarSourceSchema),
  error: z.string().nullable(),
});
export type CalendarState = z.infer<typeof calendarStateSchema>;

export const calendarRangeSchema = z.object({ blocks: z.array(timeBlockSchema), events: z.array(calendarEventSchema), state: calendarStateSchema });
export type CalendarRange = z.infer<typeof calendarRangeSchema>;
