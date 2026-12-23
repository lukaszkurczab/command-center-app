import { z } from "zod";
import { attemptResultSchema, learningViewSchema, maxCodeChars, testReportSchema } from "./learning.ts";
import { blockInputSchema, calendarRangeSchema, calendarStateSchema, timeBlockSchema } from "./calendar.ts";
import {
  approvalSchema, claudeModelSchema, claudeStatusSchema, diffSchema, integrationSchema, pushResultSchema, runDetailSchema, runSummarySchema, submitRunSchema, usageRowSchema, runContextSchema, screenshotSchema, previewDeviceSchema, previewFrameSchema, previewInputSchema, previewSourceSchema,
} from "./claude.ts";
import { connectorSchema, saveStageSchema, trialSchema, tryStageSchema, workflowStateSchema } from "./workflow.ts";
import { errorCodeSchema } from "./errors.ts";
import { flowFilesSchema } from "./flows.ts";
import {
  helperTaskSchema, jobDetailSchema, jobSummarySchema, localModelStatusSchema, routingDecisionSchema, modelStatsSchema,
  submitJobSchema, workProviders,
} from "./helper.ts";
import { agendaSchema, automationSchema, scheduleSchema, noteFileSchema, noteRefSchema, noteSchema, planStatusSchema } from "./knowledge.ts";
import { projectGithubSchema, projectSchema, projectsGithubSchema } from "./projects.ts";
import { backupSchema, repositorySchema, runtimeStatusSchema, settingsSchema } from "./models.ts";

const none = z.object({}).strict();
const id = z.string().min(1).max(64);
const path = z.string().min(1).max(4096);
const taskId = z.string().regex(/^[\w-]{1,64}$/);
const code = z.string().max(maxCodeChars);

/** The only API between the UI, the host and the runtime. */
export const rpcMethods = {
  "runtime.ping": { params: none, result: z.object({ now: z.number() }) },
  "runtime.status": { params: none, result: runtimeStatusSchema },
  /** The window reports whether it has focus; notifications go out only while it does not. */
  "app.setFocus": { params: z.strictObject({ focused: z.boolean() }), result: none },
  "runtime.shutdown": { params: none, result: z.object({ accepted: z.literal(true) }) },

  "settings.get": { params: none, result: settingsSchema },
  "settings.update": { params: settingsSchema.partial().strict(), result: settingsSchema },
  "settings.detectClaude": { params: none, result: z.object({ candidates: z.array(z.string()) }) },

  /** How a run goes, as data: every change is a new version and applies from the next turn (ADR-077). */
  "workflow.get": { params: none, result: workflowStateSchema },
  "workflow.save": { params: saveStageSchema, result: workflowStateSchema },
  "workflow.restore": { params: z.strictObject({ version: z.number().int().nonnegative(), basedOn: z.number().int().nonnegative() }), result: workflowStateSchema },
  /** Runs one stage over past orders; Claude is not called and nothing is saved. */
  "workflow.try": { params: tryStageSchema, result: z.array(trialSchema) },
  /** Asks Claude Code for the account's connectors; sends no prompt. */
  "workflow.connectors": { params: none, result: z.array(connectorSchema) },

  /** Flows inside the project's applications, as Claude last described them (ADR-083). */
  "projects.flows": { params: z.strictObject({ name: z.string().min(1).max(200) }), result: flowFilesSchema },
  /** Read-only, and without parameters: the window cannot ask for a path of its own choosing. */
  "projects.list": { params: none, result: z.array(projectSchema) },
  /** Goes to GitHub through `gh`, so it is apart from the local read above. */
  "projects.github": { params: z.strictObject({ name: z.string().min(1).max(200) }), result: projectGithubSchema },
  /** Opens a page of github.com in the browser; no other address. */
  "projects.openGithub": { params: z.strictObject({ url: z.string().max(500).regex(/^https:\/\/github\.com\/[\w./#-]*$/) }), result: none },

  /** The background read of GitHub for all projects; `refresh` asks now. */
  "github.overview": { params: z.strictObject({ refresh: z.boolean().optional() }), result: z.object({ readAt: z.number().nullable(), projects: projectsGithubSchema }) },
  /** The end of a failed CI run's log. It is text from outside: data, never instructions. */
  "github.failedLog": { params: z.strictObject({ project: z.string().max(200), repo: z.string().max(200), runId: z.number().int() }), result: z.object({ log: z.string() }) },
  /** Outward actions, only on the owner's click: run the failed jobs again, or merge a pull request at the commit shown. */
  "github.rerun": { params: z.strictObject({ project: z.string().max(200), repo: z.string().max(200), runId: z.number().int() }), result: none },
  "github.merge": { params: z.strictObject({ project: z.string().max(200), repo: z.string().max(200), number: z.number().int(), headSha: z.string().regex(/^[0-9a-f]{40}$/) }), result: none },
  /** The owner's scheduled Claude tasks, read from their files. When they run is kept by the Claude app. */
  "automations.list": { params: none, result: z.array(automationSchema) },
  "automations.save": { params: z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/), prompt: z.string().trim().min(1).max(100_000) }), result: none },
  "automations.schedule": { params: z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/), schedule: scheduleSchema }), result: none },
  "notes.agenda": { params: none, result: agendaSchema },
  "notes.vaults": { params: none, result: z.array(z.string()) },
  /** `meaning`: a question no note holds word for word is also ranked by the local embedding model. */
  "notes.search": { params: z.strictObject({ query: z.string().max(200), vault: z.string().max(200).optional(), limit: z.number().int().min(1).max(500).optional(), meaning: z.boolean().optional() }), result: z.array(noteRefSchema) },
  "notes.meaning": { params: none, result: z.object({ indexed: z.number().int(), total: z.number().int(), state: z.enum(["idle", "working", "off"]) }) },
  /** `path` is relative to the vaults folder; anything that leads outside it is refused. */
  "notes.read": { params: z.strictObject({ path }), result: noteSchema },
  /** Opens an existing note in Obsidian. */
  "notes.openObsidian": { params: z.strictObject({ path }), result: none },
  /** Ticks or rewords one task line; CONFLICT when the line is not as it was shown. */
  "tasks.update": { params: z.strictObject({ path, line: z.number().int().min(0), before: z.string().max(5_000), done: z.boolean().optional(), text: z.string().trim().min(1).max(2_000).regex(/^[^\r\n]*$/).optional() }), result: none },
  /** A new open task at the end of the one inbox note. */
  "inbox.add": { params: z.strictObject({ text: z.string().trim().min(1).max(2_000) }), result: none },
  "notes.raw": { params: z.strictObject({ path }), result: noteFileSchema },
  /** `hash` null creates a new note and refuses to overwrite one. */
  "notes.save": { params: z.strictObject({ path, text: z.string().max(1_000_000), hash: z.string().max(64).nullable() }), result: noteFileSchema },
  /** Moves the note to the vault's `.trash`; nothing is erased. */
  "notes.delete": { params: z.strictObject({ path, hash: z.string().max(64) }), result: none },
  "notes.setStatus": { params: z.strictObject({ path, status: planStatusSchema }), result: none },
  /** The local model's proposal for a fragment. Writes nothing. */
  "notes.assist": { params: z.strictObject({ instruction: z.string().trim().min(1).max(1_000), text: z.string().max(6_000) }), result: z.object({ text: z.string() }) },

  "calendar.range": { params: z.strictObject({ from: z.number().int(), to: z.number().int() }), result: calendarRangeSchema },
  "calendar.saveBlock": { params: blockInputSchema, result: timeBlockSchema },
  "calendar.deleteBlock": { params: z.strictObject({ id }), result: none },
  /** Writing to the system calendar happens only through these, on the owner's click. */
  "calendar.publish": { params: z.strictObject({ id, calendarId: z.string().min(1).max(1_024) }), result: timeBlockSchema },
  "calendar.unpublish": { params: z.strictObject({ id }), result: timeBlockSchema },
  "calendar.resolve": { params: z.strictObject({ id, keep: z.enum(["local", "remote"]) }), result: timeBlockSchema },
  "calendar.setSource": { params: z.strictObject({ id: z.string().min(1).max(1_024), selected: z.boolean().optional(), category: z.enum(["private", "work"]).optional() }), result: none },
  "calendar.sync": { params: none, result: calendarStateSchema },
  /** Asks macOS for access to the calendar; the system shows the question the first time. */
  "calendar.connect": { params: none, result: calendarStateSchema },
  /** The local model's proposal for the free time of a day. Writes nothing. */
  "calendar.suggest": { params: z.strictObject({ from: z.number().int(), to: z.number().int(), wish: z.string().max(1_000) }), result: z.array(z.object({ title: z.string(), category: z.enum(["private", "work"]), startAt: z.number(), endAt: z.number() })) },

  /** Reads aloud on this Mac; `speech.ended` with the same id follows. A new text stops the old one. */
  "speech.speak": { params: z.strictObject({ id: z.string().min(1).max(64), text: z.string().min(1).max(100_000) }), result: none },
  "speech.stop": { params: none, result: none },
  "speech.status": { params: none, result: z.object({ ready: z.boolean(), missing: z.string().nullable() }) },
  /** A WAV recording in base64, read by Whisper on this Mac and not kept. */
  "speech.transcribe": { params: z.strictObject({ audio: z.string().min(1).max(8_000_000) }), result: z.object({ text: z.string() }) },

  "repositories.list": { params: none, result: z.array(repositorySchema) },
  "repositories.connect": { params: z.object({ path }).strict(), result: repositorySchema },
  /** The empty folder for tasks that belong to no project; made and connected on first use. */
  "repositories.scratch": { params: none, result: repositorySchema },
  "repositories.disconnect": { params: z.object({ id }).strict(), result: repositorySchema },

  "backups.list": { params: none, result: z.array(backupSchema) },
  "backups.create": { params: none, result: backupSchema },
  "backups.restore": { params: z.object({ fileName: z.string().min(1).max(255) }).strict(), result: runtimeStatusSchema },
  /** Recovery only: moves the damaged database aside and starts with an empty one. */
  "database.startFresh": { params: none, result: runtimeStatusSchema },

  "ollama.status": { params: none, result: localModelStatusSchema },
  "ollama.check": { params: none, result: localModelStatusSchema },

  /** What the router would decide, so the owner sees it before submitting. */
  "router.preview": { params: z.strictObject({ task: helperTaskSchema }), result: routingDecisionSchema },

  "jobs.submit": { params: submitJobSchema, result: jobSummarySchema },
  "jobs.list": { params: none, result: z.array(jobSummarySchema) },
  "jobs.get": { params: z.strictObject({ id }), result: jobDetailSchema },
  "jobs.reroute": { params: z.strictObject({ id, provider: z.enum(workProviders) }), result: jobSummarySchema },
  "jobs.cancel": { params: z.strictObject({ id }), result: jobSummarySchema },
  /** Continue without the summary. Only `summarize_context` can be skipped. */
  "jobs.skip": { params: z.strictObject({ id }), result: jobSummarySchema },
  "jobs.retry": { params: z.strictObject({ id }), result: jobSummarySchema },
  "jobs.dismissEscalation": { params: z.strictObject({ id }), result: jobSummarySchema },
  /** Removes the task and its content for good. Only on the owner's confirmed click. */
  "jobs.delete": { params: z.strictObject({ id }), result: none },

  "ollama.stats": { params: none, result: modelStatsSchema },

  "runs.submit": { params: submitRunSchema, result: runSummarySchema },
  "runs.list": { params: none, result: z.array(runSummarySchema) },
  "runs.get": { params: z.strictObject({ id }), result: runDetailSchema },
  /** A follow-up in the same session and worktree; also continues an interrupted or failed run. */
  "runs.resume": { params: z.strictObject({ id, prompt: z.string().trim().min(1).max(200_000) }), result: runSummarySchema },
  /**
   * The owner's own follow-up, read by Haiku first. `run` is null when it looks like a different job: nothing was sent, and
   * the owner says with `topic` whether it belongs here or starts a new run of the same project (ADR-079).
   */
  "runs.send": { params: z.strictObject({ id, prompt: z.string().trim().min(1).max(200_000), topic: z.enum(["same", "new"]).optional() }), result: z.object({ run: runSummarySchema.nullable() }) },
  /** Starts a run that waits for the owner before its first turn. */
  "runs.answer": { params: z.strictObject({ id, answer: z.string().max(5_000), model: claudeModelSchema, task: z.string().max(100).optional(),
    /** None of the proposed tasks: the order goes to Claude exactly as it was written. */
    asWritten: z.boolean().optional() }), result: runSummarySchema },
  /** Runs each changed repository's own check in its copy; the result arrives as a note in the run. */
  "runs.check": { params: z.strictObject({ id }), result: none },
  /** Commits what the run changed in the vault, those files only. */
  "runs.commitVault": { params: z.strictObject({ id }), result: none },
  /** The task under way goes on to its end; no other starts after it. */
  "runs.endSeries": { params: z.strictObject({ id }), result: runSummarySchema },
  "runs.interrupt": { params: z.strictObject({ id }), result: runSummarySchema },
  "runs.cancel": { params: z.strictObject({ id }), result: runSummarySchema },
  "runs.diff": { params: z.strictObject({ id }), result: diffSchema },
  /** Commits the run's changes in its worktree and fast-forwards the owner's checkout to them. Never creates a merge commit, never force-moves a branch. */
  "runs.integrate": { params: z.strictObject({ id, message: z.string().trim().min(1).max(500).optional(), skipChecks: z.boolean().optional() }), result: integrationSchema },
  /** Pushes the branch that took the changes to its remote. An outward action: only on the owner's click. */
  "runs.push": { params: z.strictObject({ id, includeOthers: z.boolean().optional() }), result: pushResultSchema },
  /** Removes the copies of finished runs that hold nothing the owner's branch does not have. */
  "worktrees.cleanup": { params: none, result: z.object({ removed: z.number().int(), kept: z.array(z.object({ title: z.string(), reason: z.string() })) }) },
  "approvals.list": { params: none, result: z.array(approvalSchema) },
  "approvals.decide": { params: z.strictObject({ id, decision: z.enum(["approve", "reject", "always"]) }), result: approvalSchema },
  "claude.status": { params: none, result: claudeStatusSchema },
  /** Asks Claude Code for the current limit. Sends no prompt, so it costs nothing. */
  "claude.refresh": { params: none, result: claudeStatusSchema },
  /** Removes the run's copy and branch with whatever they hold. Only on the owner's confirmed click. */
  "runs.discard": { params: z.strictObject({ id }), result: none },
  /** Removes the run for good: conversation, copy of the files and branch. Usage numbers stay. Only on the owner's confirmed click. */
  "runs.delete": { params: z.strictObject({ id }), result: none },
  "runs.screenshots": { params: z.strictObject({ id }), result: z.array(screenshotSchema) },
  /** The newest picture of the simulator or the browser the agent uses. Asking keeps the preview running. */
  "preview.frame": { params: z.strictObject({ source: previewSourceSchema, after: z.number().int() }), result: previewFrameSchema },
  "preview.input": { params: z.strictObject({ source: previewSourceSchema, input: previewInputSchema }), result: none },
  "preview.devices": { params: none, result: z.array(previewDeviceSchema) },
  /** Starts a simulator and makes it the one in use; it does not wait for the start to finish. */
  "preview.select": { params: z.strictObject({ udid: z.uuid() }), result: none },
  "runs.context": { params: z.strictObject({ id }), result: runContextSchema },
  "system.resources": { params: none, result: z.object({ freePercent: z.number().nullable(), models: z.array(z.string()) }) },
  /** Frees the memory the local model holds; it loads again with the next task. */
  "ollama.unload": { params: none, result: none },
  "usage.summary": { params: none, result: z.array(usageRowSchema) },
  /** Ends a limit pause early, for example after the owner bought more usage. */
  "claude.resumeQueue": { params: none, result: claudeStatusSchema },

  /** The one problem to solve now (ADR-067); `skip` asks for another. */
  "learning.next": { params: z.strictObject({ skip: z.array(taskId).max(100).optional() }), result: learningViewSchema },
  "learning.draft": { params: z.strictObject({ id: taskId, code }), result: none },
  /** Runs in an isolated interpreter in its own process (ADR-068). */
  "learning.run": { params: z.strictObject({ id: taskId, code }), result: testReportSchema },
  "learning.hint": { params: z.strictObject({ id: taskId }), result: learningViewSchema },
  "learning.finish": { params: z.strictObject({ id: taskId, code, mistake: z.string().max(2_000), lesson: z.string().max(2_000) }), result: attemptResultSchema },
  "consumers.retry": { params: z.object({ name: z.string() }).strict(), result: runtimeStatusSchema },
} as const satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

export type RpcMethod = keyof typeof rpcMethods;
export type RpcParams<M extends RpcMethod> = z.input<(typeof rpcMethods)[M]["params"]>;
export type RpcParsedParams<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]["params"]>;
export type RpcResult<M extends RpcMethod> = z.output<(typeof rpcMethods)[M]["result"]>;

export const rpcNotifications = {
  "runtime.ready": runtimeStatusSchema,
  "runtime.statusChanged": runtimeStatusSchema,
  /** A macOS notification for the host to show; it never reaches the window. */
  "owner.notify": z.object({ title: z.string(), body: z.string() }),
  "calendar.changed": z.object({}),
  "speech.ended": z.object({ id: z.string() }),
  "github.changed": z.object({}),
  "jobs.changed": z.object({ id: z.string() }),
  "runs.changed": z.object({ id: z.string() }),
  "approvals.changed": z.object({}),
  "claude.statusChanged": claudeStatusSchema,
  "ollama.statusChanged": localModelStatusSchema,
  /** The runtime cannot start and a restart would not help. The host stops restarting. */
  "runtime.fatal": z.object({ code: errorCodeSchema, message: z.string() }),
  /** The host needs child process groups to clean up after a runtime that died or hangs. */
  "runtime.childGroupStarted": z.object({ pgid: z.number().int().positive() }),
  "runtime.childGroupEnded": z.object({ pgid: z.number().int().positive() }),
} as const satisfies Record<string, z.ZodType>;
export type RpcNotification = keyof typeof rpcNotifications;
export type RpcNotificationParams<N extends RpcNotification> = z.output<(typeof rpcNotifications)[N]>;

export const rpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});

/** State of the runtime process as seen by the host (Rust). Mirrors `HostState` in supervisor.rs. */
export const hostStateSchema = z.object({
  state: z.enum(["starting", "running", "restarting", "failed", "stopped"]),
  pid: z.number().int().nullable(),
  restarts: z.number().int(),
  code: z.string().nullable(),
  message: z.string().nullable(),
});
export type HostState = z.infer<typeof hostStateSchema>;
