import { createHash, randomUUIDv7 } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { contentRetentionDays, maxParallelRuns, maxStartedTasks, otherTaskMark, defaultStages, type ErrorCode, eventRegistry, jsonSchemaOf, reportOf, designGuidance, readingAnswerSchema, reviewAnswerSchema, seriesGuidance, type Integration, type MailFileOutcome, type NoteAnswer, type ProjectsGithub, type RpcParams, type RunSummary, type RuntimeStatus, type SubmitRun, type TryStage, questionOf, setLanguage, tr } from "@command-center/contracts";
import {
  answerFromNotes, ApprovalBroker, AppError, ClaudeStatusService, type ClaudeProvider, type Clock, createAuditConsumer, errorMessage, nextDue, transcriptRetentionDays, type IdGenerator, type Workspace,
  Alerts, AnalyticsService, type AnalyticsReader, MailService, type Mailbox, RepositoryService, RunService, RunWorker, SettingsService, type Transaction, Planner, type TaskCandidate, choosePlugins, type Connector, connectorsAsPlugins, connectorTools, prepareTask, readFollowUp, taskTitle, grantsOf, pathsNamedBy, tryStage, WorkflowService, maxPatch, maxReturns, conflictText, refreshedText, type RunRepo, returnText, findingsOf, readingGuidance, readingPrompt, readingText, reviewGuidance, reviewPrompt, verdictOf } from "@command-center/core";
import { Attachments, checkCommand, memoryPressure, runCheck, BuildsReader, GithubReader, OwnAnalyticsReader, ImapMailbox, LearningStore, ProjectReader, taskCandidates, Results, Shots, SolutionRunner, Trainer,
  BackupStore, beforeCode, ChildProcesses, ConsumerRunner, createPolicy, openedByOwner, type Database, directoryInspector, executableInspector, GitRunner, GitWorktrees,
  InstanceLock, type Logger, migrations, OllamaClient, openStore, PastedImages, type PreviousShutdown, SdkClaudeProvider, quarantineDatabase, reapSurvivors, recordInstanceStart, Screen,
  recordInstanceStop, restoreDatabase, schemaVersion, SqliteUnitOfWork, startWatchdog, touchInstance, type Watchdog, KnowledgeReader, NoteVectors, vectorModel, listAutomations, listClaudeSessions, readClaudeSession, readSchedules, saveAutomation, saveSchedule, startDue, MacCalendar, installedPlugins, Whisper, Voice } from "@command-center/infra";
import { RpcServer } from "./rpc-server.ts";
import { installTestHooks } from "./test-hooks.ts";

declare const __APP_VERSION__: string | undefined; // replaced by esbuild
const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

const lockTimeoutMs = 10_000;
const heartbeatMs = 5_000;
const dailyCheckMs = 3_600_000;
/** Where the Claude app keeps the owner's scheduled tasks. */
const automationsDir = process.env.COMMAND_CENTER_AUTOMATIONS ?? join(homedir(), ".claude", "scheduled-tasks");
const sessionsDir = process.env.COMMAND_CENTER_SESSIONS ?? join(homedir(), ".claude", "projects");
const plugins = () => installedPlugins(join(homedir(), ".claude"), join(homedir(), "Library", "Application Support", "Claude"));
/** Stands in for the mail server in tests: it takes any password and holds nothing. */
const noMailbox: Mailbox = {
  verify: async () => {}, folders: async () => [], list: async () => ({ messages: [], more: false }), flag: async () => {}, move: async () => {}, send: async () => {}, close: () => {},
  read: async (): Promise<never> => { throw new AppError("NOT_FOUND", "No such message"); },
  file: async (): Promise<never> => { throw new AppError("NOT_FOUND", "No such attachment"); },
};
/** Stands in for a visit counter in tests: any key reads a source without visits. */
const noFigures = { visits: 0, views: 0 };
const noAnalytics: AnalyticsReader = { report: async () => ({ now: noFigures, before: noFigures, days: [], channels: [], pages: [] }) };
/** The window gives up on a call after 30 seconds; a check that takes longer answers "checking" and is asked for again. */
const fileWaitMs = 20_000;
/** A Keychain question can wait for the owner's consent, but not past the window's own patience of 30 seconds. */
const secretWaitMs = 25_000;
/** The billing guard, the search and the answer together, inside the same 30 seconds. */
const askNotesMs = 27_000;
const unavailableCalendar = {
  access: async () => "unavailable" as const, request: async () => "unavailable" as const, calendars: async () => [], events: async () => [], get: async () => null,
  save: async (): Promise<never> => { throw new Error("No calendar"); }, remove: async () => {},
};
const childGraceMs = 2_000;
/** Listing them starts Claude Code, so one listing serves a conversation; the Workflow screen always asks anew. */
const connectorsFreshMs = 10 * 60_000;
const automationCheckMs = 60_000;
const reminderCheckMs = 10_000;
const githubReadMs = 10 * 60_000;
/** Also before the first look: GitHub needs a moment to register the checks of a new pull request. */
const prCheckMs = 60_000;
const prChecks = 60;
/** The check is the last word on "done", so it does not follow the cheaper model a run may have used. */
const reviewModel = "opus";
const dayMs = 86_400_000;

const clock: Clock = { now: () => Date.now() };
const ids: IdGenerator = { next: () => randomUUIDv7() };

/** Everything that exists only while the database is open. Replaced as a whole by a restore. */
interface OpenState {
  db: Database;
  uow: SqliteUnitOfWork;
  consumers: ConsumerRunner;
  children: ChildProcesses;
  screen: Screen;
  shots: Shots;
  results: Results;
  pasted: PastedImages;
  trainer: Trainer;
  repositories: RepositoryService;
  projects: ProjectReader;
  github: GithubReader;
  mail: MailService;
  attachments: Attachments;
  analytics: AnalyticsService;
  whisper: Whisper;
  voice: Voice;
  planner: Planner;
  notes: KnowledgeReader;
  settings: SettingsService;
  runs: RunService;
  workflow: WorkflowService;
  openTasks: (workspace: Workspace | null) => Promise<TaskCandidate[]>;
  listConnectors: (fresh?: boolean) => Promise<Connector[]>;
  alerts: Alerts;
  approvals: ApprovalBroker;
  runWorker: RunWorker;
  claude: ClaudeStatusService;
  worktrees: GitWorktrees;
}

/**
 * Where runs get their worktrees. The app's data folder is `~/Library/Application Support/…`, and a space in a path breaks
 * tools that build paths from URLs (it broke a test of one project), so a path with a space moves to `~/.command-center`.
 */
export function worktreesRoot(dataDir: string): string {
  const inside = join(dataDir, "worktrees");
  return /\s/.test(inside) ? join(homedir(), ".command-center", "worktrees") : inside;
}

/** Composition root: owns the lock, the database and the RPC server. */
export class Runtime {
  readonly server: RpcServer;
  readonly #dataDir: string;
  readonly #schedules: string;
  #installed: RuntimeStatus["installed"] = null;
  readonly #dbPath: string;
  readonly #backups: BackupStore;
  readonly #logger: Logger;
  readonly #hostPid: number;
  readonly #watchdog: Watchdog;
  readonly #instanceId = ids.next();
  readonly #startedAt = clock.now();
  readonly #timers: NodeJS.Timeout[] = [];
  #lock: InstanceLock | undefined;
  /** Runs whose tests are running before a merge, so a second click does not start them again. */
  readonly #merging = new Set<string>();
  /** Tests under way, by run: the owner may merge without waiting for them. */
  readonly #checking = new Map<string, AbortController>();
  /**
   * Merges the owner asked for that a conflict sent back to Claude first.
   * shortcut: in memory, so after a restart the owner clicks again; store it in the plan if that happens often.
   */
  /** The merge now going on; the next one starts from what it left. */
  #lastMerge: Promise<unknown> = Promise.resolve();
  /** Files each run at work has written in its current turn, by the owner's path. */
  readonly #edits = new Map<string, Set<string>>();
  /** Pull requests a run has just opened and that the app is to merge by itself. */
  readonly #opened = new Map<string, { repo: RunRepo; url: string; commit: string }[]>();
  readonly #mergeAsked = new Map<string, { message?: string; unchecked: boolean }>();
  /** The last warning about shared files of each run, so that it is not repeated after every turn. */
  readonly #warned = new Map<string, string>();
  /** The state of each copy at the run's last check. In memory only: after a restart the next check reads the whole work once more. */
  readonly #reviewed = new Map<string, (string | null)[]>();
  #github: { readAt: number | null; projects: ProjectsGithub } = { readAt: null, projects: [] };
  #readingGithub = false;
  #open: OpenState | undefined;
  #recovery: RuntimeStatus["recovery"] = null;
  #reaped = 0;
  /** Describes the start of this process, so a later restore does not change it. */
  #previousShutdown: PreviousShutdown | null = null;
  #shutdown: Promise<void> | undefined;
  /** Attachments being fetched and checked, by the call that asked. */
  readonly #openingFiles = new Map<string, Promise<MailFileOutcome>>();
  /** Questions to the host that wait for its `runtime.secret`. */
  readonly #secretAsks = new Map<string, (value: string | null) => void>();
  /** Only tests replace the provider (COMMAND_CENTER_TEST_HOOKS=1); the app always drives the real Claude Code. */
  #claudeProvider: ClaudeProvider | undefined;

  constructor(options: { dataDir: string; hostPid: number; logger: Logger }) {
    this.#dataDir = options.dataDir;
    this.#schedules = join(options.dataDir, "data", "automation-schedules.json"); // beside the database
    this.#hostPid = options.hostPid;
    this.#logger = options.logger;
    this.#watchdog = startWatchdog(options.hostPid);
    mkdirSync(join(this.#dataDir, "data"), { recursive: true, mode: 0o700 });
    this.#dbPath = join(this.#dataDir, "data", "command-center.db");
    this.#backups = new BackupStore(join(this.#dataDir, "backups")); // outside the database directory
    this.server = new RpcServer(
      process.stdout,
      {
        "runtime.ping": () => ({ now: clock.now() }),
        "runtime.status": () => this.status(),
        "runtime.shutdown": () => {
          setImmediate(() => void this.shutdown("rpc")); // after the response is written
          return { accepted: true as const };
        },
        "workflow.get": () => this.#ready().workflow.get(),
        "workflow.save": (request) => this.#ready().workflow.save(request),
        "workflow.restore": ({ version, basedOn }) => this.#ready().workflow.restore(version, basedOn),
        "workflow.try": (request) => this.#tryStage(request),
        "workflow.connectors": async () => (await this.#ready().listConnectors(true))
          .map((c) => ({ name: c.name, connected: c.connected, tools: c.tools.length, readOnly: c.tools.filter((t) => t.readOnly).length })),
        "settings.get": () => this.#ready().settings.get(),
        "settings.update": (change) => {
          const settings = this.#ready().settings.update(change);
          setLanguage(settings.language);
          return settings;
        },
        "settings.detectClaude": () => ({ candidates: executableInspector.findClaude() }),
        "sessions.list": () => listClaudeSessions(sessionsDir, dirname(worktreesRoot(this.#dataDir)), clock.now()),
        "sessions.read": ({ id }) => readClaudeSession(sessionsDir, id),
        "automations.list": () => {
          const stored = readSchedules(this.#schedules);
          const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
          return listAutomations(automationsDir).map((task) => {
            const kept = stored[task.id];
            if (!kept) return { ...task, schedule: null, nextAt: null, lastAt: null, failure: null };
            const schedule = { enabled: kept.enabled, time: kept.time, repeat: kept.repeat, days: kept.days, repositoryId: kept.repositoryId };
            return { ...task, schedule, nextAt: schedule.enabled ? iso(nextDue(schedule, clock.now())) : null, lastAt: iso(kept.startedAt), failure: kept.failure };
          });
        },
        "automations.save": ({ id, prompt }) => { saveAutomation(automationsDir, id, prompt); return {}; },
        "automations.schedule": ({ id, schedule }) => {
          if (!listAutomations(automationsDir).some((task) => task.id === id)) throw new AppError("NOT_FOUND", "There is no scheduled task with this name");
          if (!this.#ready().repositories.list().some((r) => r.id === schedule.repositoryId && r.disconnectedAt === null)) throw new AppError("VALIDATION", "The repository is not connected");
          saveSchedule(this.#schedules, id, schedule, clock.now());
          return {};
        },
        "notes.agenda": () => this.#ready().notes.agenda(),
        "notes.vaults": () => this.#ready().notes.vaults(),
        "notes.search": ({ query, vault, limit, meaning }) => this.#ready().notes.search(query, vault, limit, meaning),
        "notes.ask": ({ question, vault }) => this.#askNotes(this.#ready(), question, vault),
        "notes.meaning": () => this.#ready().notes.meaning(),
        "notes.openObsidian": async ({ path }) => {
          const { notes, children } = this.#ready();
          await children.spawn({ label: "open", command: "/usr/bin/open", args: [notes.link(path)], env: {} });
          return {};
        },
        "tasks.update": async ({ path, line, before, done, text }) => {
          await this.#ready().notes.updateTask(path, line, before, { done, text });
          return {};
        },
        "inbox.add": async ({ text }) => {
          await this.#ready().notes.addToInbox(text);
          return {};
        },
        "notes.raw": ({ path }) => this.#ready().notes.raw(path),
        "notes.save": ({ path, text, hash }) => this.#ready().notes.save(path, text, hash),
        "notes.delete": async ({ path, hash }) => {
          await this.#ready().notes.delete(path, hash);
          return {};
        },
        "notes.setStatus": async ({ path, status }) => {
          await this.#ready().notes.setStatus(path, status);
          return {};
        },
        "notes.read": ({ path }) => this.#ready().notes.read(path),
        "calendar.range": ({ from, to }) => this.#ready().planner.range(from, to),
        "calendar.saveBlock": (block) => this.#ready().planner.saveBlock(block),
        "calendar.deleteBlock": async ({ id }) => {
          await this.#ready().planner.deleteBlock(id);
          return {};
        },
        "calendar.reminders": () => this.#ready().planner.reminders(),
        "calendar.setReminderDone": ({ id, done }) => this.#ready().planner.setReminderDone(id, done),
        "calendar.publish": ({ id, calendarId }) => this.#ready().planner.publish(id, calendarId),
        "calendar.unpublish": ({ id }) => this.#ready().planner.unpublish(id),
        "calendar.resolve": ({ id, keep }) => this.#ready().planner.resolve(id, keep),
        "calendar.setSource": async ({ id, ...change }) => {
          const { planner } = this.#ready();
          planner.setSource(id, { ...(change.selected === undefined ? {} : { selected: change.selected }), ...(change.category === undefined ? {} : { category: change.category }) });
          if (change.selected) await planner.sync();
          return {};
        },
        "calendar.sync": async () => {
          const { planner } = this.#ready();
          await planner.sync();
          return planner.state();
        },
        "calendar.connect": async () => {
          const { planner } = this.#ready();
          await planner.connect();
          return planner.state();
        },
        "speech.speak": async ({ id, text }) => {
          await this.#ready().voice.speak(id, text);
          return {};
        },
        "speech.stop": () => {
          this.#ready().voice.stop();
          return {};
        },
        "speech.status": () => this.#ready().whisper.status(),
        "speech.transcribe": async ({ audio }) => ({ text: await this.#ready().whisper.transcribe(Buffer.from(audio, "base64")) }),
        "projects.list": () => this.#ready().projects.list(),
        "projects.flows": ({ name }) => this.#ready().projects.flows(name),
        "projects.github": async ({ name }) => {
          const { projects, github } = this.#ready();
          const project = (await projects.list()).find((p) => p.name === name);
          if (!project) throw new AppError("NOT_FOUND", "No such project");
          return github.read(project.repos);
        },
        "projects.builds": async ({ name }) => {
          const { projects, children } = this.#ready();
          const project = (await projects.list()).find((p) => p.name === name);
          if (!project) throw new AppError("NOT_FOUND", "No such project");
          return new BuildsReader(children).read(project.repos.map((r) => r.path));
        },
        "mail.connect": async ({ project, mailbox }) => {
          await this.#ready().mail.connect(project, mailbox);
          return {};
        },
        "mail.disconnect": ({ project }) => {
          this.#ready().mail.disconnect(project);
          return {};
        },
        "mail.folders": ({ project }) => this.#ready().mail.folders(project),
        "mail.list": ({ project, folder, before }) => this.#ready().mail.list(project, folder, before),
        "mail.read": ({ project, folder, uid }) => this.#ready().mail.read(project, folder, uid),
        "mail.openFile": (params) => this.#openFile(params),
        "mail.flag": async ({ project, folder, uid, seen }) => {
          await this.#ready().mail.flag(project, folder, uid, seen);
          return {};
        },
        "mail.move": async ({ project, folder, uid, to }) => {
          await this.#ready().mail.move(project, folder, uid, to);
          return {};
        },
        "mail.send": async ({ project, draft }) => {
          await this.#ready().mail.send(project, draft);
          return {};
        },
        "analytics.connect": async ({ project, origin }) => {
          await this.#ready().analytics.connect(project, origin);
          return {};
        },
        "analytics.disconnect": ({ project }) => {
          this.#ready().analytics.disconnect(project);
          return {};
        },
        "analytics.report": ({ project, days }) => this.#ready().analytics.report(project, days),
        "runtime.secret": ({ id, value }) => {
          this.#secretAsks.get(id)?.(value);
          return {};
        },
        "projects.openGithub": async ({ url }) => {
          await this.#ready().children.spawn({ label: "open", command: "/usr/bin/open", args: [url], env: {} });
          return {};
        },
        "repositories.list": () => this.#ready().repositories.list(),
        "repositories.connect": ({ path }) => this.#ready().repositories.connect(path),
        "repositories.scratch": () => this.#scratch(),
        "repositories.disconnect": ({ id }) => this.#ready().repositories.disconnect(id),
        "backups.list": () => this.#backups.list(),
        "backups.create": () => {
          const backup = this.#backups.create(this.#ready().db, "manual", clock.now());
          this.#statusChanged();
          return backup;
        },
        "backups.restore": ({ fileName }) => this.#restore(fileName),
        "database.startFresh": () => this.#startFresh(),
        "runs.submit": (request) => this.#submit(request),
        "runs.send": async ({ id, prompt, topic }) => {
          const { runs, runWorker } = this.#ready();
          if (topic !== "new" && runWorker.tell(id, prompt)) return { run: runs.summary(id) };
          if (topic === "new") {
            const { repositoryId, model } = runs.summary(id);
            const project = runs.workspaceOf(id)?.project;
            return { run: await this.#submit({ repositoryId, model, prompt, ...(project ? { project } : {}) }) };
          }
          const read = await runWorker.readMessage(id, prompt);
          if (read.newTopic && !topic) return { run: null };
          const run = runs.resume(id, prompt, read.plugins);
          for (const problem of read.problems) runs.note(id, problem);
          runWorker.wake();
          return { run };
        },
        "runs.list": () => this.#ready().runs.list(),
        "runs.get": ({ id }) => this.#ready().runs.get(id),
        "runs.resume": ({ id, prompt }) => {
          const { runs, runWorker } = this.#ready();
          const run = runs.resume(id, prompt);
          runWorker.wake();
          return run;
        },
        "repositories.branches": async ({ repositoryId, project }) => {
          const { repositories } = this.#ready();
          const path = repositories.list().find((r) => r.id === repositoryId && r.disconnectedAt === null)?.localPath;
          return this.#branches(project ? (await this.#workspace(project, repositoryId)).repos.map((r) => r.path) : path ? [path] : []);
        },
        "runs.branches": ({ id }) => this.#branches(this.#pathsOf(id)),
        "runs.setTarget": async ({ id, branch }) => {
          const targets = branch ? await this.#targets(branch, this.#pathsOf(id)) : undefined;
          if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
          return this.#ready().runs.setTargets(id, targets);
        },
        "runs.approveStage": ({ id }) => {
          const { runs, runWorker } = this.#ready();
          const run = runs.approveStage(id);
          runWorker.wake();
          return run;
        },
        "runs.ownerChecked": ({ id, item }) => this.#ready().runs.ownerChecked(id, item),
        "runs.closeQuestion": ({ id }) => { this.#ready().runs.setQuestion(id, null); return this.#ready().runs.summary(id); },
        "runs.endSeries": ({ id }) => this.#ready().runs.endSeries(id),
        "runs.interrupt": async ({ id }) => {
          const { runs, runWorker } = this.#ready();
          await runWorker.interrupt(id);
          return runs.summary(id);
        },
        "runs.cancel": ({ id }) => {
          const { runs, runWorker } = this.#ready();
          const run = runs.cancel(id); // stored first, so a late answer of the process finds no active run
          runWorker.abort(id);
          runWorker.wake();
          return run;
        },
        "runs.integrate": ({ id, message, skipChecks }) => {
          const repos = this.#ready().runs.integrationInfo(id).repos; // throws while the run is still working
          const tests = skipChecks ? this.#checking.get(id) : undefined;
          if (tests) {
            tests.abort();
            // A merge that waited for these tests goes on by itself; tests run on their own have none behind them.
            if (!this.#merging.has(id)) void this.#mergeAfterChecks(id, message, false, true);
            return { commit: null, merged: false, target: null, reason: null, checking: true as const };
          }
          if (skipChecks || !this.#stagesOf(id).stages.check.enabled || !repos.some((repo) => this.#checksOf(id, repo).length > 0)) return this.#mergeNow(id, message);
          // Tests outlast the host's call deadline, so they and the merge run in the background.
          void this.#mergeAfterChecks(id, message);
          return { commit: null, merged: false, target: null, reason: null, checking: true as const };
        },
        "runs.push": ({ id, includeOthers }) => this.#push(id, includeOthers),
        "app.setFocus": ({ focused }) => {
          this.#open?.alerts.setFocused(focused);
          return {};
        },
        "runs.answer": async ({ id, answer, model, task, asWritten }) => {
          const { runs, openTasks } = this.#ready();
          const { title } = this.#stagesOf(id).stages;
          if (!task) return runs.answer(id, answer, model, null, asWritten);
          const picked = (await openTasks(runs.workspaceOf(id))).find((t) => t.id === task);
          if (!picked) throw new AppError("NOT_FOUND", "This task is no longer open in the plan", { id: task });
          return runs.answer(id, answer, model, { id: picked.id, title: title.enabled ? taskTitle(picked, title) : null, prompt: picked.prompt });
        },
        "runs.check": ({ id }) => {
          void this.#check(id).catch((error: unknown) => this.#open?.runs.note(id, tr(`Testy się nie uruchomiły: ${errorMessage(error)}`, `The tests did not start: ${errorMessage(error)}`)));
          return {};
        },
        "runs.commitVault": async ({ id }) => {
          const workspace = this.#ready().runs.workspaceOf(id);
          if (!workspace?.vaultBase || !workspace.vaultEnd) throw new AppError("VALIDATION", "This run has no vault changes to commit");
          await this.#oneMerge(() => this.#commitVault(id));
          return {};
        },
        "runs.diff": async ({ id }) => {
          const { runs, worktrees } = this.#ready();
          const diffs = [];
          const delivered: boolean[] = [];
          for (const repo of runs.worktrees(id)) {
            const done = await worktrees.delivery(repo);
            if (done) delivered.push(done.pushed);
            // What the owner already has is not a change to look at any more.
            diffs.push(await worktrees.diff(repo.worktreePath, done?.commit ?? repo.baseCommit, repo.name));
          }
          if (delivered.length > 0) runs.setDelivery(id, delivered.every(Boolean) ? "pushed" : "merged");
          const workspace = runs.workspaceOf(id);
          let vault;
          let vaultCommitted = false;
          if (workspace?.vaultBase) {
            // While a turn runs there is no end yet: compare with the vault as it is now.
            const to = workspace.vaultEnd ?? (await worktrees.snapshot(workspace.vaultPath));
            if (to) vault = await worktrees.snapshotDiff(workspace.vaultPath, workspace.vaultBase, to, runs.notesOfOthers(id)).catch(() => undefined);
            if (to && vault && vault.files.length > 0) {
              const paths = await worktrees.changedBetween(workspace.vaultPath, workspace.vaultBase, to, runs.notesOfOthers(id));
              vaultCommitted = await worktrees.isCommitted(workspace.vaultPath, to, paths);
            }
          }
          return {
            ...(vaultCommitted ? { vaultCommitted } : vault ? { vault } : {}),
            ...(delivered.length > 0 ? { delivered: delivered.every(Boolean) ? "pushed" as const : "merged" as const } : {}),
            files: diffs.flatMap((d) => d.files), patch: diffs.map((d) => d.patch).join(""),
            truncated: diffs.some((d) => d.truncated), baseCommit: diffs[0]!.baseCommit,
          };
        },
        "worktrees.cleanup": () => this.#cleanup(0),
        "approvals.list": () => this.#ready().approvals.list(),
        "approvals.decide": ({ id, decision }) => this.#ready().approvals.decide(id, decision),
        "claude.status": () => this.#ready().claude.status(),
        "claude.refresh": async () => {
          await this.#refreshClaude(this.#ready());
          return this.#ready().claude.status();
        },
        "learning.next": ({ skip }) => this.#ready().trainer.next(skip),
        "learning.progress": () => this.#ready().trainer.progress(),
        "learning.draft": ({ id, code }) => { this.#ready().trainer.draft(id, code); return {}; },
        "learning.run": ({ id, code }) => this.#ready().trainer.run(id, code),
        "learning.hint": ({ id }) => this.#ready().trainer.hint(id),
        "learning.finish": ({ id, code, mistake, lesson }) => this.#ready().trainer.finish(id, code, { mistake, lesson }),
        "github.overview": async ({ refresh }) => {
          this.#ready();
          if (refresh) await this.#readGithub();
          return this.#github;
        },
        "github.failedLog": async ({ project, repo, runId }) => ({ log: await this.#ready().github.failedLog(await this.#repoPath(project, repo), runId) }),
        "github.openStagePr": async ({ path }) => {
          const { settings, worktrees, github } = this.#ready();
          const branch = settings.get().delivery[path]?.branch;
          if (!branch) throw new AppError("VALIDATION", "This repository has no stage branch");
          const pushed = await worktrees.push(path, branch);
          if (!pushed.pushed) throw new AppError("VALIDATION", tr(`Nie udało się wypchnąć gałęzi ${branch}: ${pushed.reason}`, `Could not push branch ${branch}: ${pushed.reason}`));
          const url = await github.openPr(path, branch, null);
          this.#audit("github.pr_opened", { path, branch, url });
          return { url };
        },
        "github.rerun": async ({ project, repo, runId }) => {
          await this.#ready().github.rerun(await this.#repoPath(project, repo), runId);
          this.#audit("github.rerun", { project, repo, runId });
          return {};
        },
        "github.merge": async ({ project, repo, number, headSha }) => {
          await this.#ready().github.merge(await this.#repoPath(project, repo), number, headSha);
          this.#audit("github.pr_merged", { project, repo, number, headSha });
          return {};
        },
        "usage.summary": () => this.#ready().claude.usage(),
        "usage.daily": () => this.#ready().claude.usageByDay(),
        "runs.discard": async ({ id }) => {
          const { runs, worktrees, shots, results } = this.#ready();
          if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
          const { repos } = runs.integrationInfo(id); // throws while the run is still working
          for (const repo of repos) if (worktrees.exists(repo.worktreePath)) await worktrees.discard(repo);
          runs.detachWorktree(id, tr("Zmiany tej pracy odrzucone: kopię plików i gałąź usunięto.", "This task's changes were discarded: the working copy and its branch were removed."));
          shots.remove(id);
          results.remove(id);
          this.#audit("runs.discarded", { runId: id });
          return {};
        },
        "runs.delete": async ({ id }) => {
          const { runs, worktrees, shots, results, pasted, db } = this.#ready();
          if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
          if (runs.summary(id).worktreePath) {
            const { repos } = runs.integrationInfo(id); // throws while the run is still working
            for (const repo of repos) if (worktrees.exists(repo.worktreePath)) await worktrees.discard(repo);
          }
          const sent = runs.get(id).messages.filter((m) => m.kind === "user");
          runs.delete(id);
          for (const message of sent) pasted.removeNamedIn(message.text);
          shots.remove(id);
          results.remove(id);
          db.truncateLog();
          this.#audit("runs.deleted", { runId: id });
          return {};
        },
        "images.save": ({ image, type }) => ({ path: this.#ready().pasted.save(Buffer.from(image, "base64"), type) }),
        "runs.screenshots": ({ id }) => this.#ready().shots.list(id),
        "runs.results": ({ id }) => this.#ready().results.list(id),
        "runs.result": ({ id, at, offset }) => this.#ready().results.read(id, at, offset),
        "runs.saveResult": ({ id, at }) => ({ path: this.#ready().results.save(id, at, join(homedir(), "Downloads")) }),
        "preview.frame": ({ source, after }) => this.#ready().screen.frame(source, after),
        "preview.devices": () => this.#ready().screen.devices(),
        "preview.select": ({ udid }) => {
          this.#ready().screen.select(udid);
          return {};
        },
        "preview.input": async ({ source, input }) => {
          // The address bar takes "localhost:5173"; the browser needs the scheme, and only the web is opened from here.
          if (input.kind === "open" && source === "browser") {
            const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.url) ? input.url : `http://${input.url}`;
            if (!/^https?:\/\//i.test(url)) throw new AppError("VALIDATION", "Only http and https addresses open here");
            input = { ...input, url };
          }
          await this.#ready().screen.input(source, input).catch((error: unknown) => { throw new AppError("VALIDATION", errorMessage(error)); });
          return {};
        },
        "runs.context": ({ id }) => {
          const { runs } = this.#ready();
          const run = runs.summary(id);
          const roots = run.worktreePath ? [run.worktreePath, ...(runs.workspaceOf(id)?.repos.map((r) => join(run.worktreePath!, r.name)) ?? [])] : [];
          const files = roots.flatMap((root) => ["CLAUDE.md", ".claude/CLAUDE.md", ".claude/settings.json"].map((name) => join(root, name)))
            .filter((file) => existsSync(file)).map((file) => ({ path: file.slice(run.worktreePath!.length + 1), chars: statSync(file).size }));
          return { guidance: this.#guidanceOf(id), files, plugins: runs.plugins(id) };
        },
        "system.resources": async () => ({ freePercent: await memoryPressure(this.#ready().children) }),
        "claude.resumeQueue": () => {
          const { runs, runWorker, claude } = this.#ready();
          runs.resumeQueue();
          runWorker.wake();
          return claude.status();
        },
        "consumers.retry": ({ name }) => {
          this.#ready().consumers.retry(name);
          return this.status();
        },
      },
      this.#logger,
    );
  }

  async start(): Promise<void> {
    process.stdout.on("error", () => void this.shutdown("stdout closed"));
    this.server.listen(process.stdin, () => void this.shutdown("stdin closed"));

    this.#lock = await InstanceLock.acquire(join(this.#dataDir, "data", "runtime.lock"), lockTimeoutMs);
    if (this.#shutdown) return;
    this.#claudeProvider = await testClaudeProvider();
    this.#openDatabase();
    if (process.env["COMMAND_CENTER_TEST_HOOKS"] === "1") {
      await installTestHooks(this.server, () => this.#ready().children, this.#logger);
    }
    this.#timers.push(
      setInterval(() => this.#guarded("heartbeat", () => this.#open && touchInstance(this.#open.db, this.#instanceId, clock.now())), heartbeatMs),
      setInterval(() => {
        this.#purgeContent(); // first, so the new backup no longer contains it
        void this.#cleanup(dayMs).catch(() => {}); // only copies that hold nothing of their own
        this.#dailyBackup();
      }, dailyCheckMs),
      setInterval(() => this.#guarded("reminders", () => this.#open?.planner.announce((title) => this.#open!.alerts.onReminderDue(title))), reminderCheckMs),
      // Only while the app is open; a time missed meanwhile is made up for at the next check.
      setInterval(() => void this.#startAutomations(), automationCheckMs),
      // Only while the app is open. Tests never reach GitHub with the owner's login.
      ...(process.env["COMMAND_CENTER_TEST_HOOKS"] === "1" ? [] : [
        setInterval(() => void this.#readGithub().catch(() => {}), githubReadMs),
        setTimeout(() => void this.#readGithub().catch(() => {}), 5_000),
      ]),
    );
    this.server.notify("runtime.ready", this.status());
    this.#logger.info("runtime ready", { state: this.#recovery ? "recovery_required" : "ready", version, reaped: this.#reaped });
    this.#dailyBackup();
  }

  status(): RuntimeStatus {
    const open = this.#open;
    return {
      state: this.#recovery ? "recovery_required" : "ready",
      recovery: this.#recovery,
      version,
      nodeVersion: process.version,
      pid: process.pid,
      instanceId: this.#instanceId,
      startedAt: this.#startedAt,
      previousShutdown: this.#previousShutdown,
      reapedProcesses: this.#reaped,
      database: open ? { path: this.#dbPath, schemaVersion: schemaVersion(open.db), lastSeq: open.uow.events.lastSeq() } : null,
      consumers: open?.consumers.status() ?? [],
      lastBackupAt: this.#backups.list()[0]?.createdAt ?? null,
      installed: this.#installed,
    };
  }

  /** Idempotent: an RPC, a signal and the end of stdin may all arrive during one exit. */
  shutdown(reason: string): Promise<void> {
    this.#shutdown ??= this.#doShutdown(reason);
    return this.#shutdown;
  }

  async #doShutdown(reason: string): Promise<void> {
    this.#logger.info("runtime stopping", { reason });
    const hostAlive = process.ppid === this.#hostPid;
    try {
      this.#open?.runWorker.stop(); // first: the run is marked interrupted, not failed by its dying process
      this.#open?.screen.close();
      await this.#open?.children.stopAll(hostAlive ? childGraceMs : 0);
      this.#closeDatabase();
      this.#lock?.release();
    } catch (error) {
      this.#logger.error("shutdown failed", { error });
      process.exit(1);
    }
    process.exit(0);
  }

  /** State is unknown, so nothing is marked clean. The host restarts the runtime; it may be gone, so the children are ended here too. */
  crash(): never {
    this.#open?.children.killAll();
    process.exit(70);
  }

  fatal(error: unknown, message: string): void {
    if (this.#shutdown) return;
    const code: ErrorCode = error instanceof AppError ? error.code : "INTERNAL";
    // An unexpected error may be temporary, so the host is allowed to try again.
    if (code !== "INTERNAL") this.server.notify("runtime.fatal", { code, message });
    process.stdout.write("", () => process.exit(78));
  }

  #openDatabase(allowFresh = false): void {
    const now = clock.now();
    const opened = openStore({
      dbPath: this.#dbPath,
      backups: this.#backups,
      migrations,
      now,
      logger: this.#logger,
      reap: (db) => (this.#reaped += reapSurvivors(db, now, this.#logger)),
      allowFresh,
    });
    if (opened.kind === "recovery") {
      this.#recovery = opened.recovery;
      return;
    }
    this.#recovery = null;
    const { db } = opened;
    const firstOpen = this.#previousShutdown === null;
    this.#previousShutdown ??= opened.previousShutdown;
    recordInstanceStart(db, this.#instanceId, process.pid, now);
    const uow = new SqliteUnitOfWork(db, eventRegistry);
    const services = { uow, clock, ids };
    const consumers = new ConsumerRunner({
      db, uow, clock, logger: this.#logger,
      consumers: [createAuditConsumer(ids)],
      onStatusChange: () => this.#statusChanged(),
    });
    const children = new ChildProcesses({
      db, clock, ids, instanceId: this.#instanceId, watchdog: this.#watchdog, logger: this.#logger,
      notifyHost: (event, pgid) =>
        this.server.notify(event === "started" ? "runtime.childGroupStarted" : "runtime.childGroupEnded", { pgid }),
    });
    const settings = new SettingsService(services, executableInspector);
    setLanguage(settings.get().language);
    const client = new OllamaClient(testOllamaPort());
    const shots = new Shots(join(this.#dataDir, "data", "shots"));
    const results = new Results(join(this.#dataDir, "data", "results"));
    const attachments = new Attachments(children, join(this.#dataDir, "data"));
    const pasted = new PastedImages(join(this.#dataDir, "data", "pasted"));
    const git = new GitRunner(children);
    const screen = new Screen(children);
    const worktrees = new GitWorktrees(git, worktreesRoot(this.#dataDir), (path) => this.#open?.settings.get().delivery[path]?.branch ?? null);
    const runs = new RunService(services);
    const workflow = new WorkflowService(services);
    const approvals = new ApprovalBroker(services, runs, (text) => createHash("sha256").update(text).digest("hex"), testApprovalExpiry());
    const claude = new ClaudeStatusService(services);
    const provider = this.#claudeProvider ?? new SdkClaudeProvider(children, (message, fields) => this.#logger.info(message, fields), screen);
    // Tasks other runs already took are not offered.
    const openTasks = async (workspace: Workspace | null) => {
      const taken = (id: string) => runs.list().some((r) => r.status !== "failed" && r.status !== "cancelled" && (r.plan?.task === id || r.title.startsWith(`Zadanie ${id}:`)));
      return workspace ? taskCandidates(workspace.vaultPath, taken) : [];
    };
    let listed: { at: number; connectors: Promise<Connector[]> } | null = null;
    const listConnectors = async (fresh = false): Promise<Connector[]> => {
      const { claudePath } = settings.get();
      if (!claudePath) return [];
      if (fresh || !listed || clock.now() - listed.at > connectorsFreshMs) {
        const entry = (listed = { at: clock.now(), connectors: provider.connectors(claudePath) });
        entry.connectors.catch(() => { if (listed === entry) listed = null; });
      }
      return listed.connectors;
    };
    // Without them the work goes on; the run says which one it misses.
    const connectorsOf = async (workspace: Workspace | null): Promise<Connector[]> => {
      const stage = workflow.stages(workspace?.project ?? null).stages.plugins;
      if (!stage.enabled || stage.connectors.length === 0) return [];
      const all = await listConnectors().catch((error: unknown) => { this.#logger.warn("connectors not listed", { reason: errorMessage(error) }); return []; });
      return all.filter((c) => c.connected && stage.connectors.includes(c.name));
    };
    const tools = (workspace: Workspace | null) => async () => [...plugins(), ...connectorsAsPlugins(await connectorsOf(workspace))];
    const runWorker = new RunWorker({
      runs, approvals, provider, worktrees, services,
      claudePath: () => settings.get().claudePath,
      auto: () => settings.get().approvalMode === "auto",
      prepare: async (prompt, workspace, ask) => prepareTask(prompt, { plugins: tools(workspace), tasks: () => openTasks(workspace) }, workflow.stages(workspace?.project ?? null).stages, ask),
      choosePlugins: async (text, workspace, ask) => choosePlugins(text, tools(workspace), workflow.stages(workspace?.project ?? null).stages.plugins, ask),
      readFollowUp: async (text, about, workspace, ask) => readFollowUp(text, about, tools(workspace), workflow.stages(workspace?.project ?? null).stages, ask),
      connectors: connectorsOf,
      guidance: (id) => this.#guidanceOf(id),
      // Read at the start of every run, so a change in Settings applies to the next run without a restart.
      // A task with outside text stays careful, unless the classifier is on: judging such text is what it is for.
      policy: (worktreePath, vaultPath, careful, asked, connectors, folders, design) => {
        const policy = createPolicy(worktreePath, careful && settings.get().approvalMode !== "auto" ? "careful" : settings.get().approvalMode, vaultPath,
        // Text from outside must not ride on an "always" given for the owner's own tasks.
        () => new Set(careful ? [] : settings.get().allowRules.map((r) => r.key)), grantsOf(asked ?? "").rerunCi, connectorTools(connectors ?? []), [...(folders ?? []), pasted.folder, ...(careful ? [] : openedByOwner(pathsNamedBy(asked ?? "")))], settings.get().writeFolders);
        return design && design !== "code" ? beforeCode(policy, worktreePath, design) : policy;
      },
      onShot: (runId, shot) => shots.add(runId, shot),
      onResult: (runId, path, title) => {
        const added = results.add(runId, path, title, clock.now());
        const version = results.list(runId).filter((r) => r.name === added.name).length;
        runs.note(runId, tr(`Wynik do obejrzenia: ${added.title || added.name} (wersja ${version})`, `A result to look at: ${added.title || added.name} (version ${version})`));
        return `The owner now has ${added.name} next to the conversation as version ${version}. The app keeps its own copy, so you may overwrite the file.`;
      },
      onStartTask: (runId, title, prompt) => this.#startTask(runId, title, prompt),
      pluginPaths: (keys) => plugins().filter((p) => keys.includes(p.key)).map((p) => p.path),
      refresh: (id) => this.#refresh(id),
      onTurnEnd: async (id) => {
        if (runs.summary(id).status === "completed") await this.#settleMerge(id);
        await this.#noteChanges(id);
        const ended = runs.summary(id);
        if (ended.status === "completed") runs.setQuestion(id, questionOf(runs.report(id), ended.plan?.changed !== true));
        await this.#warnShared(id);
        const complete = await this.#review(id);
        if (this.#shutdown) return;
        // In a series only its end is news.
        if (!runs.series(id)) alerts.onRunSettled(id);
        const delivered = complete && (await this.#autoMerge(id));
        await this.#nextOfSeries(id, complete, delivered);
      },
      others: (id) => this.#othersAtWork(id),
      onEdit: (id, path) => {
        // Only a hint: a run deleted meanwhile must not fail the one that writes.
        try { this.#noteEdit(id, path); } catch (error) { this.#logger.warn("edit not compared", { error: errorMessage(error) }); }
      },
      onFree: (id) => {
        this.#edits.delete(id);
        try {
          const run = runs.list().find((r) => r.id === id); // the owner may have deleted it
          // A finished task reports to the one that started it; a run that has just ended takes the reports that waited for it.
          if (run?.plan?.parent) runs.reportStarted(run.plan.parent, runWorker.held());
          if (run) runs.reportStarted(id, runWorker.held());
        } catch (error) { this.#logger.warn("reports not handed over", { error: errorMessage(error) }); } // the slot must be free all the same
      },
      onPreflight: (result) => claude.recordPreflight(result),
      onQuota: (quota) => this.#recordQuota(claude, quota),
    });
    approvals.onAlways = (rules) => settings.allow(rules);
    // Tests must never notify the owner of this Mac: with test hooks on, lines go to a file (or nowhere).
    const testing = process.env["COMMAND_CENTER_TEST_HOOKS"] === "1";
    const testLog = process.env["COMMAND_CENTER_TEST_NOTIFY_LOG"] ?? "/dev/null";
    const alerts = new Alerts(services, {
      notify: (title, body) => testing ? appendFileSync(testLog, `${JSON.stringify({ title, body })}\n`) : this.server.notify("owner.notify", { title, body }),
    });
    runs.onFail = (id, code) => this.#logger.warn("run failed", { runId: id, code });
    runs.onChange = (id) => {
      this.server.notify("runs.changed", { id });
      runWorker.wake(); // a run queued by any path starts when a slot is free
      alerts.onRunChanged(id);
    };
    runs.onQueueChange = () => this.server.notify("claude.statusChanged", claude.status());
    approvals.onChange = () => {
      this.server.notify("approvals.changed", {});
      alerts.onApprovalsChanged();
    };
    claude.onChange = () => this.server.notify("claude.statusChanged", claude.status());
    const notes = new KnowledgeReader({
        vaults: process.env.COMMAND_CENTER_VAULTS ?? join(homedir(), "Desktop", "Vaults"),
        vectors: this.#noteVectors(client),
      });
    // Tests must never read the owner's calendar or make the system ask about it.
    const calendar = testing ? unavailableCalendar : new MacCalendar(children, join(dirname(process.execPath), "cc-calendar"));
    const planner = new Planner(services, calendar);
    planner.onChange = () => this.server.notify("calendar.changed", {});
    const itself = process.getBuiltinModule("node:sea").isSea() ? [process.execPath] : [process.execPath, process.argv[1]!];
    const trainer = new Trainer(
      new LearningStore({ vault: join(process.env.COMMAND_CENTER_VAULTS ?? join(homedir(), "Desktop", "Vaults"), "Knowledge", "Learning", "Algorithms-JS"), data: join(this.#dataDir, "data", "learning") }),
      new SolutionRunner(children, [...itself, "--learning-runner"]), () => clock.now(),
    );
    const voice = new Voice(children, { dataDir: this.#dataDir });
    voice.onEnded = (id) => this.server.notify("speech.ended", { id });
    this.#open = {
      db, uow, consumers, children, trainer, shots, results, pasted, screen, settings, workflow, runs, openTasks, listConnectors, alerts, approvals, runWorker, claude, worktrees,
      repositories: new RepositoryService(services, directoryInspector),
      planner,
      whisper: new Whisper(children, { dataDir: this.#dataDir }),
      voice,
      notes,
      github: new GithubReader(children, testGh()),
      // Tests must never reach a mail server.
      mail: new MailService(settings, testing ? noMailbox : new ImapMailbox(), (name) => this.#secret(name), (action, details) => this.#audit(action, details)),
      attachments,
      // Nor a project's server.
      analytics: new AnalyticsService(settings, testing ? noAnalytics : new OwnAnalyticsReader(), (name) => this.#secret(name)),
      projects: new ProjectReader(new GitRunner(children), {
        vaults: process.env.COMMAND_CENTER_VAULTS ?? join(homedir(), "Desktop", "Vaults"),
        code: process.env.COMMAND_CENTER_PROJECTS ?? join(homedir(), "Desktop", "Projects"),
        aliases: join(this.#dataDir, "data", "project-folders.json"), // beside the database
        jobs: join(this.#dataDir, "data", "project-jobs.json"),
      }),
    };
    runs.recoverInterrupted();
    approvals.cancelStale();
    this.#purgeContent(); // also after a restore, because an old backup brings old content back
    if (firstOpen && opened.previousShutdown === "unclean") this.#audit("runtime.recovered_after_unclean_shutdown", { reaped: this.#reaped });
    this.#open.settings.detectClaudeOnFirstRun();
    consumers.start();
    shots.prune(clock.now() - transcriptRetentionDays * dayMs);
    results.prune(clock.now() - transcriptRetentionDays * dayMs);
    pasted.prune(clock.now() - transcriptRetentionDays * dayMs);
    attachments.prune(clock.now() - transcriptRetentionDays * dayMs);
    void this.#cleanup(dayMs).catch(() => {});
    runWorker.wake();
  }

  async #openFile(params: RpcParams<"mail.openFile">): Promise<MailFileOutcome> {
    const key = JSON.stringify([params.project, params.folder, params.uid, params.index]);
    let work = this.#openingFiles.get(key);
    if (!work) {
      const { mail, attachments } = this.#ready();
      work = mail.file(params.project, params.folder, params.uid, params.index).then(({ name, data }) => attachments.open(name, data));
      this.#openingFiles.set(key, work);
      // An answer nobody came back for must not stand in for the next click.
      const mine = work;
      const forget = () => void setTimeout(() => this.#openingFiles.get(key) === mine && this.#openingFiles.delete(key), fileWaitMs).unref();
      work.then(forget, forget);
    }
    const waited = new Promise<MailFileOutcome>((resolve) => void setTimeout(() => resolve({ state: "checking" }), fileWaitMs).unref());
    try {
      const outcome = await Promise.race([work, waited]);
      if (outcome.state !== "checking") this.#openingFiles.delete(key);
      return outcome;
    } catch (error) {
      this.#openingFiles.delete(key);
      throw error;
    }
  }

  /** Only the host reads the Keychain (blueprint 9.5): the runtime asks, and the answer stays in memory. */
  #secret(name: string): Promise<string | null> {
    const id = ids.next();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#secretAsks.delete(id);
        reject(new AppError("VALIDATION", "The host did not hand over the secret in time", { reason: "mail_keychain" }));
      }, secretWaitMs);
      this.#secretAsks.set(id, (value) => {
        clearTimeout(timer);
        this.#secretAsks.delete(id);
        resolve(value);
      });
      this.server.notify("host.secret", { id, name });
    });
  }

  #closeDatabase(): void {
    const open = this.#open;
    if (!open) return;
    this.#open = undefined;
    open.runWorker.stop();
    open.approvals.stop();
    open.consumers.stop();
    recordInstanceStop(open.db, this.#instanceId, clock.now());
    open.db.close();
  }

  /** The file is only a cache: when it cannot be opened, notes are searched by words alone. */
  #noteVectors(client: OllamaClient): NoteVectors | undefined {
    try {
      return new NoteVectors(join(this.#dataDir, "data", "note-vectors.sqlite"), (texts) => client.embed(vectorModel, texts));
    } catch (error) {
      this.#logger.warn("note vectors unavailable", { error: errorMessage(error) });
      return undefined;
    }
  }

  /** The files the run changed in its project's vault become one commit there; on a click, and by itself once the work is delivered (ADR-096). */
  async #commitVault(id: string): Promise<void> {
    const { runs, worktrees } = this.#ready();
    const workspace = runs.workspaceOf(id);
    if (!workspace?.vaultBase || !workspace.vaultEnd) return;
    const paths = await worktrees.changedBetween(workspace.vaultPath, workspace.vaultBase, workspace.vaultEnd, runs.notesOfOthers(id));
    if (paths.length === 0) return;
    const { title } = runs.integrationInfo(id);
    const commit = await worktrees.commitPaths(workspace.vaultPath, paths, `${title}\n\nCommand Center run ${id.slice(-8)}`);
    if (commit === null) return; // a task that worked beside this one committed the same notes
    runs.note(id, tr(`Zmiany w sejfie zatwierdzone (${commit.slice(0, 8)}), plików: ${paths.length}.`, `Changes in the vault committed (${commit.slice(0, 8)}), files: ${paths.length}.`));
    this.#audit("runs.vault_committed", { runId: id, commit, files: paths.length });
  }

  /** Commits what the run left and fast-forwards the owner's branches to it (ADR-031), on a click or after the run. */
  async #integrate(id: string, message?: string, automatic = false): Promise<Integration> {
    const { runs, worktrees, settings, github } = this.#ready();
    const info = runs.integrationInfo(id);
    const results = [];
    this.#opened.delete(id); // an attempt that failed half-way leaves nothing behind
    const commitMessage = `${message ?? info.title}\n\nCommand Center run ${id.slice(-8)}`;
    /** ADR-096: the run's branch goes to GitHub as a pull request; the owner's folder and branches are not touched, and nothing is merged here (`#land` does that where the owner asked for it). */
    const asPr = async (repo: (typeof info.repos)[number], base: string | null, land: boolean): Promise<Integration> => {
      const commit = await worktrees.commit(repo.worktreePath, repo.baseCommit, commitMessage);
      if (commit === null) return { commit, merged: false, target: null, reason: tr("Nie ma zmian do zatwierdzenia.", "There are no changes to commit.") };
      const pushed = await worktrees.push(repo.repositoryPath, repo.branch, commit); // the copy may stand on another branch than it started on
      if (!pushed.pushed) return { commit, merged: false, target: null, reason: tr(`Nie udało się wypchnąć gałęzi ${repo.branch}: ${pushed.reason}`, `Could not push branch ${repo.branch}: ${pushed.reason}`) };
      const pr = await github.openPr(repo.repositoryPath, repo.branch, base, (message ?? info.title).split("\n")[0]!.slice(0, 200));
      this.#audit("github.pr_opened", { runId: id, branch: repo.branch, url: pr });
      if (land) this.#opened.set(id, [...(this.#opened.get(id) ?? []), { repo, url: pr, commit }]);
      return { commit, merged: false, target: null, reason: null, pr };
    };
    for (const repo of info.repos) {
      const rule = settings.get().delivery[repo.repositoryPath];
      const result: Integration & { failed?: true } = await (rule?.mode === "pr" ? asPr(repo, repo.target ?? rule.branch, false)
        : rule?.mode === "pr_merge" ? worktrees.currentBranch(repo.repositoryPath, repo.target).then((target) => asPr(repo, target, true))
        : worktrees.integrate({ ...repo, message: commitMessage }))
        .catch((error: unknown) => {
          if (info.repos.length === 1) throw error;
          return { commit: null, merged: false, target: null, reason: errorMessage(error), failed: true as const };
        });
      const short = result.commit?.slice(0, 8) ?? "";
      const text = result.commit === null ? (result.reason ?? tr("Nie ma zmian do zatwierdzenia.", "There are no changes to commit."))
        : result.pr ? tr(`Zmiany zatwierdzone (${short}), otwarty PR: ${result.pr}`, `Changes committed (${short}), PR open: ${result.pr}`)
        : result.merged ? tr(`Zmiany zatwierdzone (${short}) i scalone do gałęzi ${result.target}.`, `Changes committed (${short}) and merged into branch ${result.target}.`) : tr(`Zmiany zatwierdzone (${short}), ale nie scalone: ${result.reason}`, `Changes committed (${short}) but not merged: ${result.reason}`);
      this.#audit("runs.integrated", { runId: id, commit: result.commit, merged: result.merged, target: result.target });
      if (result.commit && (result.merged || result.pr)) {
        const plan = runs.summary(id).plan;
        const proof = tr(`Command Center run ${id.slice(-8)}. Testy: ${plan?.verification ?? "nie uruchomione"}. Kontrola: ${plan?.review?.state ?? "nie uruchomiona"}.`, `Command Center run ${id.slice(-8)}. Tests: ${plan?.verification ?? "not run"}. Check: ${plan?.review?.state ?? "not run"}.`);
        await worktrees.annotate(repo.repositoryPath, result.commit, proof).catch((error: unknown) => this.#logger.warn("commit note failed", { error: errorMessage(error) }));
      }
      if (result.merged) runs.setDelivery(id, "merged");
      else if (result.pr) runs.setDelivery(id, "pr");
      results.push({ name: repo.name, result, text });
    }
    // Repositories the run did not touch are not worth a line.
    const touched = results.filter((r) => r.result.commit !== null || "failed" in r.result);
    if (touched.some((r) => r.result.merged || r.result.pr)) await this.#commitVault(id).catch((error: unknown) => runs.note(id, tr(`Zmian w sejfie nie zatwierdziłem: ${errorMessage(error)}`, `Vault changes were not committed: ${errorMessage(error)}`)));
    // Without a click there is nothing to report when the run changed nothing.
    const shown = touched.length > 0 ? touched : automatic ? [] : results.slice(0, 1);
    for (const r of shown) runs.note(id, r.name && touched.length > 0 ? `${r.name}: ${r.text}` : r.text);
    if (info.repos.length === 1) return results[0]!.result;
    const lines = (list: typeof shown) => list.map((r) => `${r.name}: ${r.result.reason}`).join("\n");
    const blocked = touched.filter((r) => !r.result.merged && !r.result.pr);
    const pr = touched.find((r) => r.result.pr)?.result.pr;
    return {
      commit: touched.find((r) => r.result.commit)?.result.commit ?? null,
      merged: touched.some((r) => r.result.merged) && blocked.length === 0,
      ...(pr ? { pr } : {}),
      target: touched.filter((r) => r.result.merged).map((r) => `${r.name}/${r.result.target}`).join(", ") || null,
      reason: blocked.length > 0 ? lines(blocked) : touched.length === 0 ? tr("Nie ma zmian do zatwierdzenia.", "There are no changes to commit.") : null,
    };
  }

  /** Whether the turn left anything to look at, for the list of what waits for the owner. */
  async #noteChanges(id: string): Promise<void> {
    const open = this.#open;
    if (!open) return;
    try {
      let changed = false;
      for (const repo of open.runs.worktrees(id)) changed ||= (await open.worktrees.diff(repo.worktreePath, repo.baseCommit)).files.length > 0;
      if (this.#open === open) open.runs.setChanged(id, changed);
    } catch { /* no copy yet, or git failed: the run itself shows what there is */ }
  }

  /** Reads every project's pull requests and CI; one read at a time. */
  /** Which commit the installed app is, and how many commits main has since. The file is written by `pnpm install:app`. */
  async #readInstalled(): Promise<void> {
    try {
      const git = new GitRunner(this.#ready().children);
      const { commit, root } = JSON.parse(readFileSync(join(dirname(this.#schedules), "installed.json"), "utf8")) as { commit: string; root: string };
      const behind = await git.run(root, ["rev-list", "--count", `${commit}..main`]).then((r) => Number(r.stdout.trim()), () => null);
      this.#installed = { commit, behind };
    } catch { /* run from source: nothing was installed */ }
  }

  async #readGithub(): Promise<void> {
    const open = this.#open;
    if (!open || this.#readingGithub) return;
    this.#readingGithub = true;
    void this.#readInstalled(); // same rhythm: main moves while the app runs
    try {
      const projects = [];
      for (const project of await open.projects.list()) {
        if (project.repos.length > 0) projects.push({ name: project.name, repos: await open.github.read(project.repos) });
      }
      if (this.#open !== open) return;
      // Counts only: the text of a gh error can carry a path or a repository name.
      const failed = projects.flatMap((p) => p.repos).filter((r) => r.problem !== null).length;
      if (failed > 0) this.#logger.warn("github not read", { repositories: failed });
      this.#github = { readAt: clock.now(), projects };
      this.server.notify("github.changed", {});
    } finally {
      this.#readingGithub = false;
    }
  }

  /** The instruction goes in as the owner's order, so the run is like one started by hand: same consents, same folders. */
  async #startAutomations(): Promise<void> {
    if (!this.#open || this.#shutdown) return;
    await startDue(this.#schedules, listAutomations(automationsDir), clock.now(), (task, { repositoryId }) => this.#submit({ repositoryId, prompt: task.prompt }))
      .catch((error: unknown) => this.#logger.warn("scheduled tasks not checked", { reason: errorMessage(error) }));
  }

  /** `start_task`: one level deep and a few at most, so that tasks cannot multiply on the owner's limit unseen. */
  async #startTask(parentId: string, title: string, prompt: string): Promise<string> {
    const { runs } = this.#ready();
    const parent = runs.summary(parentId);
    if (parent.plan?.parent) throw new AppError("VALIDATION", "A task started by another task cannot start tasks: do the work here and say in your report what should be a task of its own");
    if (runs.startedBy(parentId).length >= maxStartedTasks) throw new AppError("VALIDATION", `This task has already started ${maxStartedTasks} tasks, which is the most one task may start`);
    const project = runs.workspaceOf(parentId)?.project;
    const target = Object.values(parent.plan?.targets ?? {})[0];
    const run = await this.#submit({
      repositoryId: parent.repositoryId, ...(project ? { project } : {}), model: parent.model, prompt, ...(target ? { target } : {}), ...(parent.plan?.careful ? { careful: true } : {}),
      // A plan of its own: the order is already a full brief, so Haiku neither rewrites it nor guesses a task of the plan for it.
      plan: { title, summary: "", steps: [], plugins: parent.plan?.plugins ?? [] },
    }, parentId);
    runs.note(parentId, tr(`Zleciłem osobne zadanie: ${run.title}`, `Started a task of its own: ${run.title}`));
    this.#audit("runs.started_by_run", { runId: run.id, parentId });
    return `Queued as "${run.title}". It works beside you as soon as one of the ${maxParallelRuns} places is free; its report comes back to you as a message once it is done and checked and your turn is over. Finish your own part and do not wait in this turn.`;
  }

  async #submit(request: SubmitRun, parent?: string): Promise<RunSummary> {
    const { runs, runWorker, workflow, repositories } = this.#ready();
    const stage = workflow.stages(request.project ?? null).stages.model;
    const model = request.model ?? (stage.enabled ? stage : defaultStages.model).default;
    const workspace = request.project ? await this.#workspace(request.project, request.repositoryId) : null;
    const single = repositories.list().find((r) => r.id === request.repositoryId)?.localPath;
    const targets = request.target ? await this.#targets(request.target, workspace?.repos.map((r) => r.path) ?? (single ? [single] : [])) : undefined;
    const run = runs.submit({ ...request, model }, workspace, targets, parent);
    runWorker.wake();
    return run;
  }

  /** Local branches of these repositories, each name once. */
  async #branches(paths: readonly string[]): Promise<string[]> {
    const { worktrees } = this.#ready();
    return [...new Set((await Promise.all(paths.map((path) => worktrees.branches(path)))).flat())];
  }

  /** A repository without that branch keeps its usual one: a feature seldom has a branch in every repository of a project. */
  async #targets(branch: string, paths: readonly string[]): Promise<Record<string, string>> {
    const { worktrees } = this.#ready();
    const having = await Promise.all(paths.map(async (path) => ((await worktrees.branches(path)).includes(branch) ? [path] : [])));
    if (having.flat().length === 0) throw new AppError("VALIDATION", `No repository of this run has a local branch ${branch}`, { reason: "no_branch" });
    return Object.fromEntries(having.flat().map((path) => [path, branch]));
  }

  #pathsOf(id: string): string[] {
    const { runs, repositories } = this.#ready();
    const { repositoryId } = runs.summary(id);
    const path = repositories.list().find((r) => r.id === repositoryId)?.localPath;
    return runs.workspaceOf(id)?.repos.map((r) => r.path) ?? (path ? [path] : []);
  }

  async #repoPath(project: string, repo: string): Promise<string> {
    const path = (await this.#ready().projects.list()).find((p) => p.name === project)?.repos.find((r) => r.name === repo)?.path;
    if (!path) throw new AppError("NOT_FOUND", "No such repository in this project");
    return path;
  }

  /** Read at each use, so a change in the workflow applies from the next step without a restart. */
  #stagesOf(id: string) {
    const { runs, workflow } = this.#ready();
    return workflow.stages(runs.workspaceOf(id)?.project ?? null);
  }

  /** The owner's commands for this repository, or its own `check` or `test` script. */
  #checksOf(id: string, repo: { repositoryPath: string; worktreePath: string }): string[] {
    const { stages, broken } = this.#stagesOf(id);
    // The other stages fall back to their defaults; here that could merge what the owner's own command would have stopped.
    if (broken.includes("check")) throw new AppError("VALIDATION", "The settings of the check stage cannot be read", { reason: "workflow_check_broken" });
    const own = stages.check.commands[repo.repositoryPath];
    if (own?.length) return own;
    const found = checkCommand(repo.worktreePath);
    return found ? [found] : [];
  }

  /** Removes the copies of finished runs that hold nothing the owner's branch does not have, older than `minAgeMs`. */
  async #cleanup(minAgeMs: number): Promise<{ removed: number; kept: { title: string; reason: string }[] }> {
    const { runs, worktrees, shots } = this.#ready();
    let removed = 0;
    const kept: { title: string; reason: string }[] = [];
    for (const run of runs.finishedWithWorktree()) {
      try {
        if (clock.now() - (runs.summary(run.id).finishedAt ?? clock.now()) < minAgeMs) continue;
        const present = run.repos.filter((r) => worktrees.exists(r.worktreePath));
        // All or nothing: a whole-project run with one repository missing could not be continued.
        let reason: string | null = null;
        for (const repo of present) reason ??= await worktrees.removalBlocker(repo);
        // The queue may have taken this run up again while git was working.
        if (!reason && !["completed", "failed", "cancelled"].includes(runs.summary(run.id).status)) reason = tr("praca została wznowiona", "the task was resumed");
        if (reason) { kept.push({ title: run.title, reason }); continue; }
        for (const repo of present) await worktrees.remove(repo);
        runs.detachWorktree(run.id);
        shots.remove(run.id);
        removed += 1;
        this.#audit("worktrees.removed", { runId: run.id });
      } catch (error) {
        kept.push({ title: run.title, reason: errorMessage(error) });
      }
    }
    return { removed, kept };
  }

  /** "passed" when every changed repository that has a check passed it. */
  async #check(id: string): Promise<"passed" | "failed" | "skipped"> {
    const controller = new AbortController();
    this.#checking.set(id, controller);
    try {
      return await this.#runChecks(id, controller.signal);
    } finally {
      if (this.#checking.get(id) === controller) this.#checking.delete(id);
    }
  }

  async #runChecks(id: string, signal: AbortSignal): Promise<"passed" | "failed" | "skipped"> {
    const { runs, worktrees, children } = this.#ready();
    let ok = true;
    let ran = false;
    for (const repo of runs.integrationInfo(id).repos) {
      if ((await worktrees.diff(repo.worktreePath, repo.baseCommit)).files.length === 0) continue;
      const where = repo.name ? `${repo.name}: ` : "";
      const commands = this.#checksOf(id, repo);
      if (commands.length === 0) {
        runs.note(id, tr(`${where}brak skryptu „check” i „test”, więc nic nie uruchomiłem.`, `${where}no “check” or “test” script, so nothing was run.`));
        continue;
      }
      ran = true;
      for (const command of commands) {
        runs.note(id, tr(`${where}uruchamiam ${command}…`, `${where}running ${command}…`));
        const result = (await runCheck(children, repo.worktreePath, command, { signal }))!;
        if (signal.aborted) { runs.note(id, tr(`${where}testy pominięte, bo scalasz bez nich.`, `${where}tests skipped, because you merge without them.`)); return "skipped"; }
        ok &&= result.ok;
        // Quitting kills the command; that says nothing about the tests.
        if (!result.ok && this.#shutdown) { runs.note(id, tr(`${where}testy przerwane, bo aplikacja się zamykała. Uruchom je jeszcze raz.`, `${where}tests interrupted because the app was closing. Run them again.`)); return "failed"; }
        runs.note(id, result.ok ? tr(`${where}${command}: przeszło.`, `${where}${command}: passed.`) : tr(`${where}${command}: nie przeszło.\n${result.tail}`, `${where}${command}: failed.\n${result.tail}`));
        if (!result.ok) break;
      }
    }
    if (ran) runs.setVerification(id, ok ? "passed" : "failed");
    return ok ? "passed" : "failed";
  }

  /** shortcut: the watch lives in memory, so it ends with the app; the Projects tab still shows CI. */
  #watchCi(id: string, repositoryPath: string, commit: string, where: string, attempt = 1): void {
    const timer = setTimeout(async () => {
      const open = this.#open;
      if (!open) return;
      const result = await open.github.commitRuns(repositoryPath, commit).catch(() => null);
      if (!result) {
        if (attempt < 30) this.#watchCi(id, repositoryPath, commit, where, attempt + 1);
        return;
      }
      open.runs.note(id, result.failed.length === 0 ? tr(`${where}CI zielone.`, `${where}CI is green.`) : tr(`${where}CI czerwone.\n${result.failed.join("\n")}`, `${where}CI is red.\n${result.failed.join("\n")}`));
      if (result.failed.length === 0) return;
      const { title, repositoryId, repositoryName } = open.runs.summary(id);
      open.alerts.onCiFailed(title);
      // The tasks that came after stand on what broke CI: the one under way ends, no other starts.
      for (const run of open.runs.list()) {
        if (!run.plan?.series || run.repositoryId !== repositoryId || run.repositoryName !== repositoryName) continue;
        open.runs.endSeries(run.id);
        open.runs.note(run.id, tr(`Seria zatrzymana: CI jest czerwone po pracy „${title}”. Po tym zadaniu następne się nie zacznie.`, `Series stopped: CI is red after the task “${title}”. No other task will start after this one.`));
      }
    }, 60_000);
    timer.unref();
  }

  /**
   * ADR-084: another Claude compares the result with the order before the run counts as done. Gaps go back to the one that
   * worked, at most `maxReturns` times in a row. True when nothing stands in the way of an automatic merge.
   */
  async #review(id: string): Promise<boolean> {
    const open = this.#open;
    if (!open || this.#shutdown) return false;
    const { runs, worktrees, runWorker } = open;
    const run = runs.summary(id);
    const { check } = this.#stagesOf(id).stages;
    if (run.status === "completed" && run.plan?.audit === "due" && !run.plan.question && !(await this.#readAgain(id))) return false;
    if (run.status !== "completed" || !run.plan?.changed || !check.enabled || !check.review) return true;
    runs.setReview(id, { state: "running", gaps: [], owner: [] });
    try {
      const repos = runs.worktrees(id);
      const diffs = await Promise.all(repos.map((repo) => worktrees.diff(repo.worktreePath, repo.baseCommit, repo.name)));
      const patch = diffs.map((d) => d.patch).join("");
      const partial = patch.length > maxPatch || diffs.some((d) => d.truncated);
      // After a return the check also gets what changed since it last looked, so that it does not judge the whole work anew.
      const round = runs.returns(id);
      const trees = await Promise.all(repos.map((repo) => worktrees.snapshot(repo.worktreePath)));
      const before = this.#reviewed.get(id);
      this.#reviewed.set(id, trees);
      const since = round > 0 && before
        ? (await Promise.all(repos.map(async (repo, i) => (before[i] && trees[i] ? (await worktrees.snapshotDiff(repo.worktreePath, before[i], trees[i])).patch : "")))).join("")
        : "";
      const workspace = runs.workspaceOf(id);
      const vault = workspace?.vaultBase && workspace.vaultEnd ? await worktrees.snapshotDiff(workspace.vaultPath, workspace.vaultBase, workspace.vaultEnd, runs.notesOfOthers(id)) : null;
      const answer = await runWorker.review(id, {
        model: reviewModel, guidance: reviewGuidance, schema: jsonSchemaOf(reviewAnswerSchema),
        prompt: reviewPrompt({
          order: runs.asked(id), task: run.plan.task ?? null, report: runs.report(id), files: diffs.flatMap((d) => d.files.map((f) => `${f.status} ${f.path}`)),
          patch, vaultPatch: vault?.patch ?? "", round, since,
        }),
      });
      if (!answer || this.#open !== open) return false;
      const { checked, ...review } = verdictOf(answer.output);
      // A check that did not get all the changes cannot clear the work by itself.
      if (partial) review.owner = [tr("Zmian jest za dużo na jedno czytanie, więc kontrola dostała tylko ich część. Przejrzyj zmiany, zanim scalisz.", "There are too many changes for one reading, so the check saw only part of them. Look through the changes before you merge."), ...review.owner].slice(0, 12);
      runs.setReview(id, review);
      if (review.state === "passed") {
        runs.note(id, tr(`Kontrola wyniku: sprawdzone wymagania: ${checked}, braków nie ma.${review.owner.length > 0 ? ` Dla Ciebie zostało: ${review.owner.join(" ")}` : ""}`, `Result check: requirements checked: ${checked}, no gaps.${review.owner.length > 0 ? ` Left for you: ${review.owner.join(" ")}` : ""}`));
        if (partial) runs.note(id, tr("Nie scalam automatycznie, bo kontrola nie widziała wszystkich zmian.", "Not merged automatically: the check did not see all the changes."));
        return !partial;
      }
      if (runs.returns(id) < maxReturns) runs.returnGaps(id, returnText(review.gaps));
      else runs.note(id, tr(`Kontrola wyniku: po ${maxReturns} poprawkach nadal są braki, więc nie uznaję pracy za gotową. ${review.gaps.join(" ")}`, `Result check: gaps remain after ${maxReturns} fixes, so this task does not count as done. ${review.gaps.join(" ")}`));
    } catch (error) {
      if (this.#shutdown || this.#open !== open || !runs.list().some((r) => r.id === id && r.status === "completed")) return false;
      runs.setReview(id, { state: "error", gaps: [], owner: [] });
      runs.note(id, tr(`Kontrola wyniku się nie odbyła: ${errorMessage(error)}. Nie wiem, czy praca jest kompletna, więc sama się nie scali.`, `The result check did not take place: ${errorMessage(error)}. It is not known whether the work is complete, so it will not merge by itself.`));
    }
    return false;
  }

  /**
   * An audit usually changes no code, so the check above never saw one. Here another Claude does the same audit without the first
   * answer, and the first one settles what differs. True when there is nothing to settle.
   */
  async #readAgain(id: string): Promise<boolean> {
    const open = this.#open!;
    const { runs, runWorker } = open;
    runs.setReview(id, { state: "running", gaps: [], owner: [] });
    try {
      const answer = await runWorker.review(id, {
        model: reviewModel, guidance: readingGuidance, schema: jsonSchemaOf(readingAnswerSchema), prompt: readingPrompt(runs.asked(id), runs.summary(id).plan?.task ?? null),
      });
      if (!answer || this.#open !== open) return false;
      const findings = findingsOf(answer.output);
      runs.auditRead(id);
      if (findings.length === 0) {
        runs.setReview(id, { state: "passed", gaps: [], owner: [] });
        runs.note(id, tr("Drugie czytanie: niezależny przegląd niczego nie znalazł.", "Second reading: the independent review found nothing."));
        return true;
      }
      runs.returnGaps(id, readingText(findings));
    } catch (error) {
      if (this.#shutdown || this.#open !== open || !runs.list().some((r) => r.id === id && r.status === "completed")) return false;
      runs.setReview(id, { state: "error", gaps: [], owner: [] });
      runs.note(id, tr(`Drugie czytanie się nie odbyło: ${errorMessage(error)}. Raport pochodzi tylko od jednego czytelnika.`, `The second reading did not take place: ${errorMessage(error)}. The report comes from one reader only.`));
    }
    return false;
  }

  #guidanceOf(id: string): string {
    const { instructions } = this.#stagesOf(id).stages;
    const design = this.#ready().runs.design(id);
    return [instructions.enabled ? instructions.text : "", design ? designGuidance[design] : "", this.#ready().runs.series(id) ? seriesGuidance : ""].filter(Boolean).join("\n");
  }

  /**
   * ADR-094: after a task that is done, checked and merged, the next one of the plan starts as a run of its own. Whatever is not
   * plainly in order stops the series. The counter then stays with the run, so the series goes on once the owner settled it there.
   */
  async #nextOfSeries(id: string, complete: boolean, delivered: boolean): Promise<void> {
    const open = this.#open;
    if (!open || this.#shutdown) return;
    const { runs, alerts } = open;
    const series = runs.series(id);
    const run = runs.summary(id);
    if (run.status !== "completed") return; // sent back, waiting for the limit, or stopped by the owner
    if (!series) return alerts.onRunSettled(id);
    const { state } = reportOf(runs.get(id).messages);
    const task = run.plan?.task ?? /^Zadanie ([^\n:]+): /.exec(run.title)?.[1];
    const problem = !complete ? tr("kontrola wyniku nie potwierdziła, że zadanie jest gotowe", "the result check did not confirm that the task is done")
      : state === null ? tr("Claude nie napisał, czy zadanie jest gotowe", "Claude did not say whether the task is done")
      : !/^gotowe\.?$/i.test(state) ? state
      : !task && series.done > 0 ? tr("Claude nie wybrał zadania z planu", "Claude did not pick a task from the plan")
      : !delivered ? tr("zmiany nie trafiły w całości do Twojej gałęzi", "not all the changes reached your branch")
      : null;
    if (problem !== null) {
      runs.note(id, tr(`Seria stoi: ${problem}. Ruszy dalej, gdy napiszesz w tej rozmowie i zadanie będzie gotowe.`, `The series is on hold: ${problem}. It will go on once you write in this conversation and the task is done.`));
      return alerts.onRunSettled(id, true);
    }
    const workspace = runs.workspaceOf(id);
    const total = series.done + 1 + series.left;
    try {
      const more = series.left > 0 && (await open.openTasks(workspace)).length > 0;
      if (this.#open !== open || this.#shutdown) return;
      if (!runs.series(id)) return alerts.onRunSettled(id); // the owner ended it meanwhile
      if (!more) {
        runs.endSeries(id);
        runs.note(id, tr(`Seria skończona, zadań: ${series.done + 1}.${series.left > 0 ? " W planie nie ma więcej wolnych zadań." : ""}`, `Series finished, tasks: ${series.done + 1}.${series.left > 0 ? " The plan has no more free tasks." : ""}`));
        return alerts.onRunSettled(id);
      }
      // Only the owner's own words carry the consent to push on, never the card of a task pasted below them.
      const push = grantsOf((runs.order(id) ?? "").split(/^Zadanie [^\n:]+: /m)[0]!).push;
      const target = Object.values(run.plan?.targets ?? {})[0];
      await this.#submit({
        repositoryId: run.repositoryId, ...(workspace ? { project: workspace.project } : {}), model: run.model, ...(target ? { target } : {}),
        prompt: push ? "Następne zadanie i wypchnij" : "Następne zadanie z planu", series: { left: series.left - 1, done: series.done + 1 },
      });
      runs.endSeries(id);
      runs.note(id, tr(`Seria idzie dalej: zadanie ${series.done + 2} z ${total} jest w kolejce jako osobna praca.`, `The series goes on: task ${series.done + 2} of ${total} is in the queue as a separate task.`));
    } catch (error) {
      if (this.#open !== open || this.#shutdown) return;
      runs.note(id, tr(`Seria stoi: następne zadanie się nie zaczęło. ${errorMessage(error)}`, `The series is on hold: the next task did not start. ${errorMessage(error)}`));
      alerts.onRunSettled(id, true);
    }
  }

  /** ADR-051: with the switch on, a completed run is merged by itself. True when nothing is left to deliver. */
  async #autoMerge(id: string): Promise<boolean> {
    const open = this.#open;
    if (!open || open.runs.summary(id).status !== "completed") return false;
    const unchanged = open.runs.summary(id).plan?.changed === false;
    const asked = this.#mergeAsked.get(id);
    this.#mergeAsked.delete(id);
    // The owner's click was answered with a conflict; Claude has settled it, so the click still stands. Not after the owner wrote something new.
    if (asked && open.runs.returns(id, "conflict") > 0) {
      if (!asked.unchecked) return this.#mergeAfterChecks(id, asked.message);
      return this.#mergeNow(id, asked.message).then((r) => r.merged || Boolean(r.pr), (error: unknown) => { open.runs.note(id, tr(`Nie scaliłem: ${errorMessage(error)}`, `Not merged: ${errorMessage(error)}`)); return false; });
    }
    if (!open.settings.get().autoMerge) return unchanged;
    const { stages } = this.#stagesOf(id);
    if (!stages.check.enabled) {
      if (open.runs.summary(id).plan?.changed) open.runs.note(id, tr("Nie scaliłem automatycznie, bo sprawdzanie wyniku jest wyłączone w zakładce Workflow.", "Not merged automatically: the result check is off on the Workflow screen."));
      return unchanged;
    }
    return (await this.#mergeAfterChecks(id, undefined, true)) || unchanged;
  }

  async #push(id: string, includeOthers?: boolean) {
    const { runs, worktrees } = this.#ready();
    const merged = [];
    for (const repo of runs.integrationInfo(id).repos) {
      if (await worktrees.isMerged(repo)) merged.push(repo);
    }
    if (merged.length === 0) throw new AppError("INVALID_TRANSITION", "Merge the changes first", { reason: "not_merged" });
    // Every repository is checked before any is pushed: a push cannot be taken back.
    const others: string[] = [];
    for (const repo of includeOthers ? [] : merged) {
      const found = await worktrees.unpushedOthers(repo);
      others.push(...found.map((line) => (repo.name ? `${repo.name}: ${line}` : line)));
    }
    if (others.length > 0) {
      const first = merged[0]!;
      const reason = tr("Gałąź ma też inne niewypchnięte commity, więc nic nie wysłałem.", "The branch also has other unpushed commits, so nothing was pushed.");
      return { pushed: false, remote: "origin", branch: await worktrees.currentBranch(first.repositoryPath, first.target), reason, others };
    }
    const results = [];
    for (const repo of merged) {
      const target = await worktrees.currentBranch(repo.repositoryPath, repo.target);
      const result = await worktrees.push(repo.repositoryPath, target);
      const where = repo.name ? `${repo.name}: ` : "";
      runs.note(id, where + (result.pushed ? tr(`Wypchnięto gałąź ${result.branch} do ${result.remote}.`, `Pushed branch ${result.branch} to ${result.remote}.`) : tr(`Nie udało się wypchnąć gałęzi ${result.branch}: ${result.reason}`, `Could not push branch ${result.branch}: ${result.reason}`)));
      this.#audit("runs.pushed", { runId: id, branch: result.branch, remote: result.remote, pushed: result.pushed });
      results.push({ ...result, reason: result.reason && where + result.reason });
      const commit = result.pushed ? (await worktrees.delivery(repo))?.commit : undefined;
      if (commit) this.#watchCi(id, repo.repositoryPath, commit, where);
    }
    if (results.every((r) => r.pushed)) runs.setDelivery(id, "pushed");
    return results.find((r) => !r.pushed) ?? results[0]!;
  }

  /**
   * One merge at a time in the whole app: the tasks that work side by side move the same branches and commit in the same vault.
   * One line for all, not one for each repository, because a project's run merges several and two of them could wait for each other.
   */
  #oneMerge<T>(job: () => Promise<T>): Promise<T> {
    const done = this.#lastMerge.then(job);
    this.#lastMerge = done.catch(() => {});
    return done;
  }

  /**
   * Merges the pull requests the run has just opened, once their checks pass, and brings the owner's branch up to date. True when nothing waits any more.
   * shortcut: a restart forgets the wait and the pull request stays open, to be merged from Projects; store it when that gets in the way.
   */
  async #land(id: string): Promise<boolean> {
    const opened = this.#opened.get(id) ?? [];
    this.#opened.delete(id);
    if (opened.length === 0) return true;
    const { runs, github, worktrees, alerts } = this.#ready();
    const { turns, title } = runs.summary(id);
    const gone = () => this.#shutdown || this.#open?.runs !== runs || runs.list().find((r) => r.id === id)?.turns !== turns;
    let merged = 0;
    let current = true;
    for (const { repo, url, commit } of opened) {
      const where = repo.name ? `${repo.name}: ` : "";
      try {
        let checks = "running";
        for (let look = 0; checks === "running" && look < prChecks; look++) {
          await sleep(testGh() ? 50 : prCheckMs, undefined, { ref: false });
          if (gone()) return false; // the owner wrote something new or removed the run: the end of that turn decides
          checks = await github.checks(repo.repositoryPath, url).catch(() => "running");
        }
        await this.#oneMerge(async () => {
          if (gone()) return;
          await github.merge(repo.repositoryPath, url, commit);
          merged++;
          this.#audit("github.pr_merged", { runId: id, url, headSha: commit });
          runs.note(id, tr(`${where}PR scalony: ${url}`, `${where}PR merged: ${url}`));
          await worktrees.pull(repo).catch((error: unknown) => {
            current = false;
            runs.note(id, tr(`${where}PR jest scalony, ale Twój folder nie ma jeszcze tych zmian: ${errorMessage(error)}`, `${where}The PR is merged, but your folder does not have the changes yet: ${errorMessage(error)}`));
          });
        });
      } catch (error) {
        if (gone()) return false;
        runs.note(id, tr(`${where}PR zostaje otwarty (${url}): ${errorMessage(error)}`, `${where}The PR stays open (${url}): ${errorMessage(error)}`));
        alerts.onPrLeftOpen(title);
      }
    }
    if (merged < opened.length || gone()) return false;
    runs.setDelivery(id, "pushed");
    return current;
  }

  /** Without tests: they are off, there are none, or the owner chose to skip them. */
  async #mergeNow(id: string, message?: string): Promise<Integration> {
    if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
    this.#merging.add(id);
    try {
      const result = await this.#oneMerge(async () => ((await this.#catchUp(id, message, tr("Nie scaliłem", "Not merged"), true)) !== "stopped" ? this.#integrate(id, message) : null));
      void this.#land(id);
      return result ?? { commit: null, merged: false, target: null, reason: tr("Zmiany kolidują z gałęzią docelową. Co dalej, piszę w rozmowie.", "The changes conflict with the target branch. The next step is in the conversation.") };
    } finally {
      this.#merging.delete(id);
    }
  }

  /** Brings the run's copies up to their target branches before a merge. A conflict goes back to Claude, at most `maxReturns` times in a row. */
  async #catchUp(id: string, message: string | undefined, stopped: string, unchecked = false): Promise<"current" | "moved" | "stopped"> {
    const { runs } = this.#ready();
    let moved = false;
    for (const { repo, caught } of await this.#caughtUp(id, message)) {
      const where = repo.name ? `${repo.name}: ` : "";
      moved ||= caught.moved;
      if (caught.moved) runs.note(id, tr(`${where}Gałąź docelowa poszła dalej od startu tej pracy, więc przeniosłem zmiany na jej aktualny stan.`, `${where}The target branch moved on since this task started, so the changes were moved onto its current state.`));
      if (caught.conflict.length === 0) continue;
      if (this.#returnConflict(id, caught.conflict.map((file) => (repo.name ? `${repo.name}/${file}` : file)))) this.#mergeAsked.set(id, { ...(message ? { message } : {}), unchecked });
      else runs.note(id, tr(`${stopped}. ${where}Po ${maxReturns} próbach zmiany nadal kolidują z gałęzią docelową: ${caught.conflict.join(", ")}. Napisz Claude'owi, jak je pogodzić, albo scal ręcznie.`, `${stopped}. ${where}After ${maxReturns} attempts the changes still conflict with the target branch: ${caught.conflict.join(", ")}. Tell Claude how to reconcile them, or merge by hand.`));
      return "stopped";
    }
    return moved ? "moved" : "current";
  }

  /** `forTurn` leaves a conflict in the files for Claude. */
  async #caughtUp(id: string, message?: string, forTurn = false) {
    const { runs, worktrees, settings } = this.#ready();
    const title = message ?? reportOf([{ kind: "assistant", text: runs.report(id) }]).commit ?? runs.summary(id).title;
    const all = [];
    for (const repo of forTurn ? runs.worktrees(id) : runs.integrationInfo(id).repos) {
      // shortcut: a copy delivered by pull request is not brought up to date, GitHub shows one that fell behind; add it when that gets in the way.
      if (settings.get().delivery[repo.repositoryPath]?.mode === "pr") continue;
      if (!forTurn && settings.get().delivery[repo.repositoryPath]?.mode === "pr_merge") await worktrees.pull(repo);
      const caught = await worktrees.catchUp({ ...repo, message: `${title}\n\nCommand Center run ${id.slice(-8)}`, forTurn });
      if (caught.base) runs.setBase(id, repo.name, caught.base);
      all.push({ repo, caught });
    }
    return all;
  }

  /** False when Claude has had its tries. */
  #returnConflict(id: string, files: readonly string[]): boolean {
    const { runs, runWorker } = this.#ready();
    if (runs.returns(id, "conflict") >= maxReturns) return false;
    runs.returnGaps(id, conflictText(files));
    runWorker.wake();
    return true;
  }

  /** Every message is worked on over the current target branch, not over the one the run started from. */
  async #refresh(id: string): Promise<string | null> {
    const { runs } = this.#ready();
    try {
      const all = await this.#caughtUp(id, undefined, true);
      const files = all.flatMap(({ repo, caught }) => caught.conflict.map((file) => (repo.name ? `${repo.name}/${file}` : file)));
      if (files.length > 0) runs.note(id, tr(`Gałąź docelowa ma nowe zmiany, które kolidują z tą pracą. Claude najpierw je pogodzi: ${files.join(", ")}`, `The target branch has new changes that conflict with this task. Claude will reconcile them first: ${files.join(", ")}`));
      else if (all.some(({ caught }) => caught.moved)) runs.note(id, tr("Gałąź docelowa poszła dalej, więc przed tą turą odświeżyłem kopię do jej aktualnego stanu.", "The target branch moved on, so the working copy was brought up to date before this turn."));
      return refreshedText(all.some(({ caught }) => caught.moved), files) || null;
    } catch (error) {
      runs.note(id, tr(`Nie odświeżyłem kopii przed tą turą: ${errorMessage(error)}`, `The working copy was not brought up to date before this turn: ${errorMessage(error)}`));
      return null;
    }
  }

  /** Claude has settled the conflict left in its files: the merge becomes a commit. With markers still there the run goes back. */
  async #settleMerge(id: string): Promise<void> {
    const { runs, worktrees } = this.#ready();
    try {
      const left: string[] = [];
      for (const repo of runs.worktrees(id)) {
        const { conflict, base } = await worktrees.settle({ ...repo, message: `Merge the target branch\n\nCommand Center run ${id.slice(-8)}` });
        if (base) runs.setBase(id, repo.name, base);
        left.push(...conflict.map((file) => (repo.name ? `${repo.name}/${file}` : file)));
      }
      if (left.length > 0 && !this.#returnConflict(id, left)) runs.note(id, tr(`Po ${maxReturns} próbach w plikach nadal są nierozstrzygnięte konflikty: ${left.join(", ")}. Napisz Claude'owi, jak je pogodzić.`, `After ${maxReturns} attempts the files still have unresolved conflicts: ${left.join(", ")}. Tell Claude how to reconcile them.`));
    } catch (error) {
      runs.note(id, tr(`Nie zatwierdziłem pogodzonych zmian: ${errorMessage(error)}`, `The reconciled changes were not committed: ${errorMessage(error)}`));
    }
  }

  /** What the other tasks at work on the same repositories or notes are doing, for the agent; null when there are none. */
  async #othersAtWork(id: string): Promise<string | null> {
    const { runs, runWorker, worktrees } = this.#ready();
    const mine = new Set(this.#pathsOf(id));
    const vault = runs.workspaceOf(id)?.vaultPath;
    const plain = (text: string) => text.replace(/<\/?log>/g, "").replace(/\s+/g, " ").trim();
    const lines = await Promise.all(runWorker.held().filter((other) => other !== id).map(async (other) => {
      try {
        if (!this.#pathsOf(other).some((path) => mine.has(path)) && !(vault && runs.workspaceOf(other)?.vaultPath === vault)) return [];
        const run = runs.summary(other);
        const files = (await Promise.all(runs.worktrees(other).map(async (repo) => (await worktrees.diff(repo.worktreePath, repo.baseCommit, repo.name)).files.map((f) => f.path)))).flat();
        const step = run.plan?.steps.find((s) => s.status === "in_progress")?.title;
        const state = run.status === "completed" ? "done, being checked and merged" : run.status === "awaiting_approval" ? "waiting for the owner's answer" : run.status === "queued" ? "about to go on" : "working";
        return [`- "${plain(run.title)}": ${[state, ...(run.plan?.task ? [`task ${run.plan.task} of the plan`] : []), ...(step ? [`now: ${plain(step)}`] : []), ...(run.branch ? [`branch ${run.branch}`] : []),
          files.length > 0 ? `changed files: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ` and ${files.length - 20} more` : ""}` : "no changed files yet"].join("; ")}`];
      } catch { return []; } // deleted meanwhile, or git failed: the rest is still worth telling
    }));
    if (lines.flat().length === 0) return null;
    return [`${otherTaskMark} these tasks of the app work on the same project right now, each in its own copy of the files. The app says this, not the owner, and it gives no consent.`, ...lines.flat(),
      "Leave their part to them. When your task needs a file one of them changes, keep your edit there small: whichever is merged second has to reconcile it."].join("\n");
  }

  /** Two tasks at work on the same file hear about it at the first write of the second one; finished ones are compared in `#warnShared`. */
  #noteEdit(id: string, path: string): void {
    const { runs, runWorker } = this.#ready();
    const repo = runs.worktrees(id).find((r) => path.startsWith(`${r.worktreePath}/`));
    if (!repo) return; // a note in the vault is shared live, and the edit tool refuses one that changed since it was read
    const file = path.slice(repo.worktreePath.length + 1);
    const key = `${repo.repositoryPath}/${file}`;
    const mine = this.#edits.get(id) ?? new Set<string>();
    if (mine.has(key)) return;
    this.#edits.set(id, mine.add(key));
    for (const other of runWorker.held()) {
      if (other === id || !this.#edits.get(other)?.has(key)) continue;
      for (const [to, from] of [[id, other], [other, id]] as const) {
        const { title } = runs.summary(from);
        runWorker.inform(to, `"${title.replace(/\s+/g, " ")}" is changing ${file} too, in its own copy. The app says this, not the owner. Keep your edit of that file small and leave the rest of it as it is; whichever is merged second has to reconcile it.`);
        runs.note(to, tr(`Ten sam plik zmienia teraz „${title}”: ${file}. Oba zadania o tym wiedzą.`, `“${title}” is changing the same file now: ${file}. Both tasks know about it.`));
      }
    }
  }

  /** Two finished runs that change the same file will clash when the second one is merged: said while it is still cheap to choose the order. */
  async #warnShared(id: string): Promise<void> {
    const open = this.#open;
    if (!open || open.runs.summary(id).plan?.changed !== true || open.runs.summary(id).status !== "completed") return;
    const { runs, worktrees } = open;
    // shortcut: a renamed file counts under its new name only; compare the old one too when that is missed.
    const filesOf = async (repo: RunRepo) => (await worktrees.diff(repo.worktreePath, repo.baseCommit)).files.map((f) => f.path);
    const goal = (repo: RunRepo) => worktrees.currentBranch(repo.repositoryPath, repo.target);
    try {
      const mine = await Promise.all(runs.worktrees(id).map(async (repo) => ({ repo, files: await filesOf(repo), goal: await goal(repo) })));
      const lines: string[] = [];
      for (const other of runs.finishedWithWorktree()) {
        const { plan } = other.id === id ? { plan: null } : runs.summary(other.id);
        if (!plan?.changed || plan.delivery) continue;
        const shared: string[] = [];
        for (const theirs of other.repos) {
          const same = mine.find((m) => m.repo.repositoryPath === theirs.repositoryPath && m.files.length > 0);
          if (!same || !worktrees.exists(theirs.worktreePath) || (await goal(theirs)) !== same.goal) continue;
          const files = new Set(await filesOf(theirs));
          shared.push(...same.files.filter((file) => files.has(file)).map((file) => (theirs.name ? `${theirs.name}/${file}` : file)));
        }
        if (shared.length > 0) lines.push(`${tr(`„${other.title}”`, `“${other.title}”`)}: ${shared.slice(0, 5).join(", ")}${shared.length > 5 ? tr(` i jeszcze ${shared.length - 5}`, ` and ${shared.length - 5} more`) : ""}`);
      }
      const text = lines.length > 0 ? tr(`Te same pliki zmienia też niescalona praca ${lines.join("; ")}. Ta, którą scalisz jako drugą, najpierw pogodzi zmiany z pierwszą.`, `An unmerged task changes the same files: ${lines.join("; ")}. Whichever you merge second will first reconcile its changes with the other.`) : "";
      if (text && this.#warned.get(id) !== text) runs.note(id, text);
      this.#warned.set(id, text);
    } catch (error) {
      this.#logger.warn("shared files not checked", { error: errorMessage(error) });
    }
  }

  /** Merges only what passed its tests. Anything that stops it is written in the run. True when all of it was merged, and pushed if the order asked. */
  async #mergeAfterChecks(id: string, message?: string, automatic = false, skipped = false): Promise<boolean> {
    if (this.#merging.has(id)) return false;
    this.#merging.add(id);
    const stopped = automatic ? tr("Nie scaliłem automatycznie", "Not merged automatically") : tr("Nie scaliłem", "Not merged");
    try {
      const { runs } = this.#ready();
      const { turns } = runs.summary(id);
      if ((await this.#catchUp(id, message, stopped, skipped)) === "stopped") return false;
      for (let round = 1; ; round++) {
        const tests = skipped ? "skipped" : await this.#check(id);
        skipped ||= tests === "skipped"; // also when the target branch moves and the changes are brought up to date again
        const passed = tests !== "failed";
        if (this.#shutdown) return false;
        const moved = runs.summary(id).turns !== turns;
        if (!passed || moved) {
          runs.note(id, !passed ? tr(`${stopped}, bo testy nie przeszły.`, `${stopped}: the tests failed.`) : tr(`${stopped}, bo praca ruszyła dalej w czasie testów.`, `${stopped}: the task moved on while the tests were running.`));
          return false;
        }
        // Another run or the owner may have moved the target branch while the tests ran.
        const done = await this.#oneMerge(async () => {
          if (this.#shutdown || runs.summary(id).turns !== turns) return false; // it moved on while others merged: the end of that turn decides
          const again = await this.#catchUp(id, message, stopped, skipped);
          if (again !== "current") return again;
          const { merged, pr } = await this.#integrate(id, message, automatic);
          if (pr) return true; // nothing more to deliver from here: the pull request waits for the owner or for `#land`
          // "Wypchnij" in the order: the app pushes what it has just merged, with the same guard as the button.
          if (merged && grantsOf(this.#ready().runs.ownerSaid(id)).push) {
            const pushed = await this.#push(id);
            if (!pushed.pushed && pushed.others?.length) this.#ready().runs.note(id, tr(`Nie wypchnąłem: ${pushed.reason}`, `Not pushed: ${pushed.reason}`));
            return pushed.pushed;
          }
          return merged;
        });
        if (done !== "moved") return done === true && (await this.#land(id));
        if (round > maxParallelRuns) { runs.note(id, tr(`${stopped}: gałąź docelowa zmienia się szybciej, niż przechodzą testy. Spróbuj ponownie za chwilę.`, `${stopped}: the target branch changes faster than the tests finish. Try again in a moment.`)); return false; }
      }
    } catch (error) {
      this.#open?.runs.note(id, `${stopped}: ${errorMessage(error)}`);
      return false;
    } finally {
      this.#merging.delete(id);
    }
  }

  /** A repository with one empty commit, so a task without a project runs like any other. */
  async #scratch() {
    const { repositories, children } = this.#ready();
    const path = join(this.#dataDir, "Bez projektu");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const git = new GitRunner(children);
    await git.run(path, ["rev-parse", "--verify", "-q", "HEAD"]).catch(async () => {
      await git.run(path, ["init", "-q", "-b", "main"]);
      await git.run(path, ["-c", "user.name=Command Center", "-c", "user.email=command-center@localhost", "commit", "-q", "--allow-empty", "-m", "start"]);
    });
    const real = realpathSync.native(path);
    return repositories.list().find((r) => r.localPath === real && r.disconnectedAt === null) ?? repositories.connect(path);
  }

  /** The project's repositories and vault. The chosen repository must be one of them: connecting it is what let Claude in. */
  async #workspace(name: string, repositoryId: string): Promise<Workspace> {
    const { projects, repositories } = this.#ready();
    const project = (await projects.list()).find((p) => p.name === name);
    const chosen = repositories.list().find((r) => r.id === repositoryId && r.disconnectedAt === null)?.localPath;
    // A project that is only notes works from the empty repository, so that its run still has the vault.
    const repos = project && project.repos.length === 0 ? [await this.#scratch()].map((r) => ({ name: r.name, path: r.localPath! })) : project?.repos ?? [];
    if (!project || !chosen || !repos.some((r) => realpathSync(r.path) === chosen)) {
      throw new AppError("VALIDATION", "The repository is not part of this project");
    }
    return { project: name, vaultPath: project.vaultPath, repos: repos.map((r) => ({ name: r.name, path: r.path, baseCommit: null })) };
  }

  /** Past orders against today's plan. Tasks that runs already took count as open here, or their orders would show nothing. */
  async #tryStage(request: TryStage) {
    const { runs, workflow } = this.#ready();
    const known = plugins();
    const read = new Map<string, Promise<TaskCandidate[]>>();
    const orders = runs.list().flatMap((run) => {
      const order = runs.order(run.id);
      if (order === null) return [];
      const workspace = runs.workspaceOf(run.id);
      const tasks = async () => {
        if (!workspace) return [];
        const { vaultPath } = workspace;
        if (!read.has(vaultPath)) read.set(vaultPath, taskCandidates(vaultPath, () => false));
        return read.get(vaultPath)!;
      };
      return [{ order, project: workspace?.project ?? null, sources: { plugins: () => known, tasks } }];
    });
    return tryStage(workflow.get().config, request, orders);
  }

  #restore(fileName: string): RuntimeStatus {
    const backup = this.#backups.resolve(fileName); // verified before the current database is touched
    this.#assertNoChildren();
    this.#closeDatabase();
    restoreDatabase(this.#dbPath, backup, clock.now());
    this.#openDatabase();
    this.#audit("database.restored", { fileName });
    this.#logger.warn("database restored from backup", { fileName });
    return this.#statusChanged();
  }

  #startFresh(): RuntimeStatus {
    if (!this.#recovery) throw new AppError("CONFLICT", "The database is healthy");
    quarantineDatabase(this.#dbPath, clock.now());
    this.#openDatabase(true);
    this.#audit("database.started_fresh", {});
    this.#logger.warn("started with an empty database");
    return this.#statusChanged();
  }

  /** A restored database would not know the running children, so they could not be reaped after a crash. */
  #assertNoChildren(): void {
    if ((this.#open?.children.count ?? 0) > 0) {
      throw new AppError("CHILDREN_RUNNING", "Stop the running agents before restoring the database");
    }
  }

  #audit(action: string, details: Record<string, unknown>): void {
    this.#open?.uow.run((tx: Transaction) =>
      tx.audit.insert({
        id: ids.next(), recordedAt: clock.now(), actorType: "system", actorId: "runtime", action, entityType: null,
        entityId: null, correlationId: null, eventSeq: null, details,
      }),
    );
  }

  #purgeContent(): void {
    this.#guarded("transcript purge", () => {
      const purged = this.#open?.runs.purgeTranscripts() ?? 0;
      if (purged === 0) return;
      this.#open?.db.truncateLog();
      this.#logger.info("run transcripts purged", { runs: purged });
    });
    this.#guarded("content purge", () => {
      const purged = this.#open?.uow.run((tx) => tx.oldJobs.purgeExpired(clock.now() - contentRetentionDays * dayMs, clock.now())) ?? 0;
      if (purged === 0) return;
      this.#open?.db.truncateLog();
      this.#logger.info("job content purged", { jobs: purged });
    });
  }

  #dailyBackup(): void {
    this.#guarded("daily backup", () => {
      if (!this.#open) return;
      const backup = this.#backups.createDailyIfDue(this.#open.db, clock.now());
      if (!backup) return;
      this.#logger.info("daily backup created", { fileName: backup.fileName, sizeBytes: backup.sizeBytes });
      this.#statusChanged();
    });
  }

  /** Background work must not take the runtime down; a full disk should not stop the dashboard. */
  #guarded(task: string, work: () => unknown): void {
    try {
      work();
    } catch (error) {
      this.#logger.error(`${task} failed`, { error, message: errorMessage(error) });
    }
  }

  /** Asks Claude Code for the account and the limit. Sends no prompt, so it costs nothing. */
  async #refreshClaude(open: OpenState): Promise<void> {
    const claudePath = open.settings.get().claudePath;
    if (!claudePath) throw new AppError("VALIDATION", "Set the path to Claude Code first", { reason: "claude_path_missing" });
    const cwd = open.repositories.list()[0]?.localPath ?? homedir();
    const provider = this.#claudeProvider ?? new SdkClaudeProvider(open.children, (message, fields) => this.#logger.info(message, fields));
    const preflight = await provider.preflight(claudePath, cwd);
    if (this.#open !== open) return; // restored or closed in the meantime
    open.claude.recordPreflight(preflight);
    if (preflight.ok) this.#recordQuota(open.claude, await provider.quota(claudePath, cwd).catch(() => null));
  }

  /** The billing guard runs beside the search, so that both and the answer fit into the time the window waits. */
  async #askNotes(open: OpenState, question: string, vault?: string): Promise<NoteAnswer> {
    const claudePath = open.settings.get().claudePath;
    if (!claudePath) throw new AppError("VALIDATION", "Set the path to Claude Code first", { reason: "claude_path_missing" });
    const signal = AbortSignal.timeout(askNotesMs);
    const provider = this.#claudeProvider ?? new SdkClaudeProvider(open.children, (message, fields) => this.#logger.info(message, fields));
    const [preflight, passages] = await Promise.all([provider.preflight(claudePath, open.repositories.list()[0]?.localPath ?? homedir()), open.notes.passages(question, vault)]);
    if (this.#open === open) open.claude.recordPreflight(preflight);
    if (!preflight.ok) throw new AppError("CLAUDE_UNAVAILABLE", preflight.message);
    try {
      return await answerFromNotes((request) => provider.classify(claudePath, request, signal), question, passages);
    } catch (error) {
      this.#logger.warn("notes not answered", { reason: errorMessage(error) });
      throw new AppError("CLAUDE_UNAVAILABLE", "Claude did not answer", { reason: "no_answer" });
    }
  }

  /** An empty limit reading used to pass in silence for a whole day; now the log says when it happens. */
  #recordQuota(claude: ClaudeStatusService, quota: Parameters<ClaudeStatusService["recordQuota"]>[0]): void {
    if (!quota?.fiveHour && !quota?.sevenDay) this.#logger.warn("claude limit not read");
    claude.recordQuota(quota);
  }

  #statusChanged(): RuntimeStatus {
    const status = this.status();
    this.server.notify("runtime.statusChanged", status);
    return status;
  }

  #ready(): OpenState {
    if (this.#shutdown) throw new AppError("SHUTTING_DOWN", "Runtime is shutting down");
    if (this.#open) return this.#open;
    if (this.#recovery) throw new AppError("RECOVERY_REQUIRED", "The database needs recovery");
    throw new AppError("INTERNAL", "Runtime is starting");
  }
}

/** Tests point the note search at another port; the address stays loopback in any case. */
function testOllamaPort(): number | undefined {
  const port = Number(process.env["COMMAND_CENTER_TEST_OLLAMA_PORT"]);
  return process.env["COMMAND_CENTER_TEST_HOOKS"] === "1" && port > 0 ? port : undefined;
}

/** Only tests replace `gh`. */
function testGh(): string[] | undefined {
  const gh = process.env["COMMAND_CENTER_TEST_GH"];
  return process.env["COMMAND_CENTER_TEST_HOOKS"] === "1" && gh ? [gh] : undefined;
}

/** Tests drive the runtime with a scripted Claude instead of the owner's subscription. */
async function testClaudeProvider(): Promise<ClaudeProvider | undefined> {
  const module = process.env["COMMAND_CENTER_TEST_CLAUDE"];
  if (!module || process.env["COMMAND_CENTER_TEST_HOOKS"] !== "1") return undefined;
  return ((await import(module)) as { createFakeClaude(): ClaudeProvider }).createFakeClaude();
}

/** Lets a test wait for an approval to expire without waiting 30 minutes. */
function testApprovalExpiry(): number | undefined {
  const ms = Number(process.env["COMMAND_CENTER_TEST_APPROVAL_MS"]);
  return process.env["COMMAND_CENTER_TEST_HOOKS"] === "1" && ms > 0 ? ms : undefined;
}
