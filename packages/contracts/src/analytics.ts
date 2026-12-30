import { z } from "zod";

/** The address of a project's own visit counter: an HTTPS origin, nothing after the host. The key's token is sent only there. */
export const analyticsOriginSchema = z.string().max(200).regex(/^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/);
/**
 * Where a project's visits are counted, and the service account its key belongs to, so the screen can say whom to let in.
 * The key is not here: it lives in the Keychain, which only the host reads (ADR-102).
 */
export const analyticsSourceSchema = z.strictObject({ origin: analyticsOriginSchema, account: z.string().max(200) });
export type AnalyticsSource = z.infer<typeof analyticsSourceSchema>;
/** The name under which the Keychain holds the key that reads a counter. */
export const analyticsSecret = (origin: string): string => `analytics:${origin}`;

export const analyticsDaysSchema = z.union([z.literal(7), z.literal(28), z.literal(90)]);
export type AnalyticsDays = z.infer<typeof analyticsDaysSchema>;

/** `demoAnswers`: how often a practice question on the site was checked. Only a site that has one counts it. */
const countsSchema = z.object({ visits: z.number(), views: z.number(), demoAnswers: z.number().optional() });
/** Names come from the measured site: text from outside, shown as text. */
const name = z.string().transform((text) => text.slice(0, 300));
const rankedSchema = z.array(z.object({ name, value: z.number() }));

const appFiguresSchema = z.object({ activeDevices: z.number(), firstSessions: z.number(), returns: z.number(), sessionsStarted: z.number(), sessionsCompleted: z.number(), premiumOpens: z.number() });
/**
 * Totals from the phones of people who agreed to them. `activeDevices` adds up days: a phone used on three days counts three times.
 * Track and mode names are text from outside.
 */
export const appActivitySchema = z.object({
  now: appFiguresSchema,
  before: appFiguresSchema,
  days: z.array(appFiguresSchema.extend({ date: z.string() })),
  sessions: z.array(z.object({ trackId: name, modeId: name, started: z.number(), completed: z.number() })),
});
export type AppActivity = z.infer<typeof appActivitySchema>;

/** What a counter answers and the screen shows. It keeps no identifiers, so there is nothing here about people. */
export const analyticsReportSchema = z.object({
  /** The chosen days, ending today in UTC, so the last one is not over yet, and the same number of days before them. */
  now: countsSchema,
  before: countsSchema,
  /** One entry per chosen day, oldest first, a day without visits included. `date` is YYYY-MM-DD. */
  days: z.array(countsSchema.extend({ date: z.string() })),
  /** Visits by where they came from, most first. */
  channels: rankedSchema,
  /** Views by page, most first. */
  pages: rankedSchema,
  /** Missing when the project counts no activity in its mobile app. */
  app: appActivitySchema.optional(),
});
export type AnalyticsReport = z.infer<typeof analyticsReportSchema>;
