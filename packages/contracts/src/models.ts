import { z } from "zod";
import { analyticsSourceSchema } from "./analytics.ts";
import { languages } from "./lang.ts";
import { mailboxSchema } from "./mail.ts";

const timestamp = z.number().int().nonnegative();

export const repositorySchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  provider: z.enum(["github", "local_git"]),
  name: z.string(),
  localPath: z.string().nullable(),
  remoteUrl: z.string().nullable(),
  externalId: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  lastIndexedAt: timestamp.nullable(),
  lastCommitAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  disconnectedAt: timestamp.nullable(),
  version: z.number().int().positive(),
});
export type Repository = z.infer<typeof repositorySchema>;

/** Every setting has a schema and a default, so a missing row is never an error. */
/** `careful` asks about shell commands that are not plain reads or plain file changes; `trusted` asks only about a short list of risky ones (ADR-029); `auto` leaves what is not plainly safe to Claude Code's own classifier (ADR-073). */
export const approvalModes = ["careful", "trusted", "auto"] as const;
export type ApprovalMode = (typeof approvalModes)[number];

// No `.default()` here: `settings.update` takes a partial of this, and a default would fill in every field the
// caller left out, wiping what is stored. A missing value is filled from `defaultSettings` when the store reads.
export const settingsSchema = z.object({
  /** What the app itself speaks. Not the language of the prompts to Claude or of its answers. */
  language: z.enum(languages),
  claudePath: z.string().nullable(),
  approvalMode: z.enum(approvalModes),
  /** A completed run is committed and fast-forwarded into the owner's branch without a click. Never pushed. */
  autoMerge: z.boolean(),
  /** What the owner answered "always" to; the agent is not asked about it again. */
  allowRules: z.array(z.object({ key: z.string().max(300), label: z.string().max(300) })).max(200),
  /** The owner's folders outside Git that a run of their project may write to (never remove from): absolute paths. */
  writeFolders: z.array(z.string().trim().regex(/^(\/|~\/).+/).max(500)).max(50),
  /**
   * How a repository takes finished work, by its folder; without an entry it is merged into the branch the owner is on.
   * `branch` is where runs start and what they are merged into (a stage branch); `pr` pushes the run's branch and opens a pull request instead of merging;
   * `pr_merge` also merges that pull request on GitHub once its checks pass.
   */
  delivery: z.record(z.string().max(500), z.object({ mode: z.enum(["merge", "pr", "pr_merge"]), branch: z.string().trim().min(1).max(200).nullable() })),
  /** A project's mailbox, by project name. Never the password (ADR-101). */
  mailboxes: z.record(z.string().max(200), mailboxSchema),
  /** A project's own visit counter, by project name. Never the key (ADR-102). */
  analytics: z.record(z.string().max(200), analyticsSourceSchema),
  /** Past this many hours of meetings and blocks a day is called full. */
  dayLimitHours: z.number().int().min(1).max(24),
});
export type Settings = z.infer<typeof settingsSchema>;
export const defaultSettings: Settings = { language: "pl", claudePath: null, approvalMode: "careful", autoMerge: false, allowRules: [], writeFolders: [], delivery: {}, mailboxes: {}, analytics: {}, dayLimitHours: 8 };

export const evidenceSchema = z.object({
  id: z.string(),
  entityType: z.enum(["project", "repository", "task", "mission", "mission_task", "agent_run", "decision"]),
  entityId: z.string(),
  sourceType: z.enum(["git", "github", "test", "ci", "agent", "calendar", "document", "user"]),
  sourceId: z.string().nullable(),
  sourceUri: z.string().nullable(),
  claim: z.string().min(1),
  observedAt: timestamp,
  confidence: z.enum(["verified", "corroborated", "reported", "inferred"]),
  producedByType: z.enum(["agent_run", "consumer", "user", "integration"]),
  producedById: z.string(),
  contentHash: z.string().nullable(),
  supersedesEvidenceId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const backupKinds = ["daily", "manual", "pre-migration"] as const;
export const backupSchema = z.object({
  fileName: z.string(),
  kind: z.enum(backupKinds),
  createdAt: timestamp,
  sizeBytes: z.number().int().nonnegative(),
});
export type Backup = z.infer<typeof backupSchema>;
export type BackupKind = Backup["kind"];

export const consumerStatusSchema = z.object({
  name: z.string(),
  lastSeq: z.number().int().nonnegative(),
  status: z.enum(["ok", "retrying", "stuck"]),
  lastError: z.string().nullable(),
});
export type ConsumerStatus = z.infer<typeof consumerStatusSchema>;

export const recoveryReasons = ["database_corrupt", "database_missing"] as const;
export const runtimeStatusSchema = z.object({
  state: z.enum(["ready", "recovery_required"]),
  recovery: z.object({ reason: z.enum(recoveryReasons), detail: z.string() }).nullable(),
  version: z.string(),
  nodeVersion: z.string(),
  pid: z.number().int(),
  instanceId: z.string(),
  startedAt: timestamp,
  /** How the previous runtime instance ended. Null while the database cannot be read. */
  previousShutdown: z.enum(["first_start", "clean", "unclean"]).nullable(),
  /** Survivors of a previous instance killed during this start. */
  reapedProcesses: z.number().int().nonnegative(),
  database: z
    .object({ path: z.string(), schemaVersion: z.number().int(), lastSeq: z.number().int() })
    .nullable(),
  consumers: z.array(consumerStatusSchema),
  lastBackupAt: timestamp.nullable(),
  /** The commit the installed app was built from, and how many commits `main` has since; null when run from source. */
  installed: z.object({ commit: z.string(), behind: z.number().int().nullable() }).nullable(),
});
export type RuntimeStatus = z.infer<typeof runtimeStatusSchema>;
