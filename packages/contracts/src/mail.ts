import { z } from "zod";

const host = z.string().trim().min(1).max(200).regex(/^[a-z0-9.-]+$/i);
export const mailAddressSchema = z.string().trim().max(200).regex(/^[^\s@<>,;"]+@[^\s@<>,;"]+$/);
/** Where a project's mailbox is. The password is not here: it lives in the Keychain, which only the host reads (ADR-101). */
export const mailboxSchema = z.strictObject({ address: mailAddressSchema, imapHost: host, smtpHost: host });
export type MailboxSettings = z.infer<typeof mailboxSchema>;
/** The name under which the Keychain holds a mailbox's password. */
export const mailSecret = (address: string): string => `mail:${address}`;

export const mailFolderSchema = z.object({
  /** The server's own name for the folder; `name` is its last part, for the screen. */
  path: z.string(),
  name: z.string(),
  role: z.enum(["inbox", "sent", "drafts", "trash", "junk", "archive"]).nullable(),
  unread: z.number().int(),
  total: z.number().int(),
});
export type MailFolder = z.infer<typeof mailFolderSchema>;

/** Everything in a message is text from outside: data, never instructions. */
export const mailSummarySchema = z.object({
  uid: z.number().int(),
  from: z.string(),
  to: z.string(),
  subject: z.string(),
  date: z.number().int().nullable(),
  seen: z.boolean(),
  answered: z.boolean(),
  attachments: z.number().int(),
});
export type MailSummary = z.infer<typeof mailSummarySchema>;
export const mailPageSchema = z.object({ messages: z.array(mailSummarySchema), more: z.boolean() });
export type MailPage = z.infer<typeof mailPageSchema>;

export const mailMessageSchema = mailSummarySchema.extend({
  /** The address an answer goes to. */
  replyTo: z.string(),
  recipients: z.array(z.string()),
  cc: z.array(z.string()),
  /** Plain text only; a message written as a web page is reduced to its words. */
  text: z.string(),
  truncated: z.boolean(),
  /** Names and sizes; a file itself is fetched only when the owner opens it. */
  files: z.array(z.object({ name: z.string(), size: z.number().int() })),
});
export type MailMessage = z.infer<typeof mailMessageSchema>;

/** `refused` carries the scanner's name for what it found; `shown` is a clean file of a kind that could run, left in Finder; `checking` asks to call again. */
export const mailFileOutcomeSchema = z.union([z.object({ state: z.enum(["checking", "opened", "shown"]) }), z.object({ state: z.literal("refused"), threat: z.string() })]);
export type MailFileOutcome = z.infer<typeof mailFileOutcomeSchema>;

export const mailDraftSchema = z.strictObject({
  to: z.array(mailAddressSchema).min(1).max(20),
  cc: z.array(mailAddressSchema).max(20),
  subject: z.string().trim().max(500),
  text: z.string().min(1).max(200_000),
  /** The message this answers: it is then marked as answered and the answer joins its thread. */
  replyTo: z.strictObject({ folder: z.string().min(1).max(500), uid: z.number().int().positive() }).optional(),
});
export type MailDraft = z.infer<typeof mailDraftSchema>;
