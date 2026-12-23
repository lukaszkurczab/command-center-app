import { createHash, randomUUIDv7 } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultStages, type ErrorCode, eventRegistry, jsonSchemaOf, reportOf, reviewAnswerSchema, seriesGuidance, type Integration, type ProjectsGithub, type JobSummary, type RunSummary, type RuntimeStatus, type SubmitRun, type TryStage } from "@command-center/contracts";
import {
  ApprovalBroker, AppError, ClaudeStatusService, type ClaudeProvider, type Clock, createAuditConsumer, errorMessage, nextDue, measured, transcriptRetentionDays, type IdGenerator, type Workspace, JobService, JobWorker, LocalModelMonitor,
  Alerts, RepositoryService, route, RunService, RunWorker, SettingsService, type Transaction, assistNote, Planner, suggestBlocks, type Proposal, type TaskCandidate, choosePlugins, type Connector, connectorsAsPlugins, connectorTools, prepareTask, readFollowUp, taskTitle, grantsOf, tryStage, WorkflowService, maxReturns, returnText, reviewGuidance, reviewPrompt, verdictOf } from "@command-center/core";
import { checkCommand, memoryPressure, runCheck, GithubReader, LearningStore, ProjectReader, taskCandidates, Shots, SolutionRunner, Trainer,
  BackupStore, ChildProcesses, ConsumerRunner, createPolicy, type Database, directoryInspector, executableInspector, GitRunner, GitStatusInspector, GitWorktrees,
  inputReader, InstanceLock, type Logger, migrations, OllamaClient, openStore, type PreviousShutdown, SdkClaudeProvider, quarantineDatabase, reapSurvivors, recordInstanceStart, Screen,
  recordInstanceStop, restoreDatabase, schemaVersion, SqliteUnitOfWork, startWatchdog, touchInstance, type Watchdog, KnowledgeReader, NoteVectors, vectorModel, listAutomations, readSchedules, saveAutomation, saveSchedule, startDue, MacCalendar, installedPlugins, Whisper, Voice } from "@command-center/infra";
import { RpcServer } from "./rpc-server.ts";
import { installTestHooks } from "./test-hooks.ts";

declare const __APP_VERSION__: string | undefined; // replaced by esbuild
const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

const lockTimeoutMs = 10_000;
const heartbeatMs = 5_000;
const dailyCheckMs = 3_600_000;
/** Where the Claude app keeps the owner's scheduled tasks. */
const automationsDir = process.env.COMMAND_CENTER_AUTOMATIONS ?? join(homedir(), ".claude", "scheduled-tasks");
const plugins = () => installedPlugins(join(homedir(), ".claude"), join(homedir(), "Library", "Application Support", "Claude"));
const unavailableCalendar = {
  access: async () => "unavailable" as const, request: async () => "unavailable" as const, calendars: async () => [], events: async () => [], get: async () => null,
  save: async (): Promise<never> => { throw new Error("No calendar"); }, remove: async () => {},
};
const childGraceMs = 2_000;
/** Listing them starts Claude Code, so one listing serves a conversation; the Workflow screen always asks anew. */
const connectorsFreshMs = 10 * 60_000;
const ollamaCheckMs = 30_000;
const automationCheckMs = 60_000;
const githubReadMs = 10 * 60_000;
/** The check is the last word on "done", so it does not follow the cheaper model a run may have used. */
const reviewModel = "opus";
const weekMs = 7 * 86_400_000;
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
  trainer: Trainer;
  unload: (model: string) => Promise<void>;
  repositories: RepositoryService;
  projects: ProjectReader;
  github: GithubReader;
  whisper: Whisper;
  voice: Voice;
  planner: Planner;
  suggestDay: (from: number, to: number, wish: string) => Promise<Proposal[]>;
  notes: KnowledgeReader;
  assist: (instruction: string, text: string) => Promise<string>;
  settings: SettingsService;
  jobs: JobService;
  worker: JobWorker;
  ollama: LocalModelMonitor;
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
  #github: { readAt: number | null; projects: ProjectsGithub } = { readAt: null, projects: [] };
  #readingGithub = false;
  #open: OpenState | undefined;
  #recovery: RuntimeStatus["recovery"] = null;
  #reaped = 0;
  /** Describes the start of this process, so a later restore does not change it. */
  #previousShutdown: PreviousShutdown | null = null;
  #shutdown: Promise<void> | undefined;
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
          const { settings, ollama } = this.#ready();
          const updated = settings.update(change);
          if (change.ollamaModel !== undefined) {
            ollama.markLost();
            this.#checkOllama(ollama);
          }
          return updated;
        },
        "settings.detectClaude": () => ({ candidates: executableInspector.findClaude() }),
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
        "notes.assist": async ({ instruction, text }) => {
          const { assist } = this.#ready();
          return { text: await assist(instruction, text) };
        },
        "notes.read": ({ path }) => this.#ready().notes.read(path),
        "calendar.range": ({ from, to }) => this.#ready().planner.range(from, to),
        "calendar.saveBlock": (block) => this.#ready().planner.saveBlock(block),
        "calendar.deleteBlock": async ({ id }) => {
          await this.#ready().planner.deleteBlock(id);
          return {};
        },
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
        "calendar.suggest": ({ from, to, wish }) => this.#ready().suggestDay(from, to, wish),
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
        "ollama.status": () => this.#ready().ollama.status,
        "ollama.check": async () => {
          const { ollama, worker } = this.#ready();
          const status = await ollama.check();
          worker.wake();
          return status;
        },
        "router.preview": ({ task }) => route(task, clock.now()),
        "jobs.submit": async (request) => {
          const { jobs, worker } = this.#ready();
          const job = await jobs.submit(request);
          worker.wake();
          return job;
        },
        "jobs.list": () => this.#ready().jobs.list(),
        "jobs.get": ({ id }) => this.#ready().jobs.get(id),
        "jobs.reroute": ({ id, provider }) => this.#changeJob(id, (jobs) => jobs.reroute(id, provider)),
        "jobs.cancel": ({ id }) => this.#changeJob(id, (jobs) => jobs.cancel(id)),
        "jobs.skip": ({ id }) => this.#changeJob(id, (jobs) => jobs.skip(id)),
        "jobs.retry": ({ id }) => this.#changeJob(id, (jobs) => jobs.retry(id)),
        "jobs.dismissEscalation": ({ id }) => this.#changeJob(id, (jobs) => jobs.dismissEscalation(id)),
        "jobs.delete": ({ id }) => {
          const { jobs, db } = this.#ready();
          jobs.delete(id);
          db.truncateLog();
          return {};
        },
        "ollama.stats": () => this.#ready().uow.run((tx) => tx.modelCalls.stats(clock.now() - weekMs)),
        "runs.submit": (request) => this.#submit(request),
        "runs.send": async ({ id, prompt, topic }) => {
          const { runs, runWorker } = this.#ready();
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
          if (skipChecks || !this.#stagesOf(id).stages.check.enabled || !repos.some((repo) => this.#checksOf(id, repo).length > 0)) return this.#integrate(id, message);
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
          void this.#check(id).catch((error: unknown) => this.#open?.runs.note(id, `Testy się nie uruchomiły: ${errorMessage(error)}`));
          return {};
        },
        "runs.commitVault": async ({ id }) => {
          const { runs, worktrees } = this.#ready();
          const workspace = runs.workspaceOf(id);
          if (!workspace?.vaultBase || !workspace.vaultEnd) throw new AppError("VALIDATION", "This run has no vault changes to commit");
          const paths = await worktrees.changedBetween(workspace.vaultPath, workspace.vaultBase, workspace.vaultEnd);
          if (paths.length === 0) return {};
          const { title } = runs.integrationInfo(id);
          const commit = await worktrees.commitPaths(workspace.vaultPath, paths, `${title}\n\nCommand Center run ${id.slice(-8)}`);
          runs.note(id, `Zmiany w sejfie zatwierdzone (${commit.slice(0, 8)}), plików: ${paths.length}.`);
          this.#audit("runs.vault_committed", { runId: id, commit, files: paths.length });
          return {};
        },
        "runs.diff": async ({ id }) => {
          const { runs, worktrees } = this.#ready();
          const diffs = [];
          const delivered: boolean[] = [];
          for (const repo of runs.worktrees(id)) {
            const done = await worktrees.delivery(repo.repositoryPath, repo.branch, repo.baseCommit);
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
            if (to) vault = await worktrees.snapshotDiff(workspace.vaultPath, workspace.vaultBase, to).catch(() => undefined);
            if (to && vault && vault.files.length > 0) {
              const paths = await worktrees.changedBetween(workspace.vaultPath, workspace.vaultBase, to);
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
        "runs.discard": async ({ id }) => {
          const { runs, worktrees, shots } = this.#ready();
          if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
          const { repos } = runs.integrationInfo(id); // throws while the run is still working
          for (const repo of repos) if (worktrees.exists(repo.worktreePath)) await worktrees.discard(repo);
          runs.detachWorktree(id, "Zmiany tej pracy odrzucone: kopię plików i gałąź usunięto.");
          shots.remove(id);
          this.#audit("runs.discarded", { runId: id });
          return {};
        },
        "runs.delete": async ({ id }) => {
          const { runs, worktrees, shots, db } = this.#ready();
          if (this.#merging.has(id)) throw new AppError("INVALID_TRANSITION", "The run is being merged", { reason: "run_busy" });
          if (runs.summary(id).worktreePath) {
            const { repos } = runs.integrationInfo(id); // throws while the run is still working
            for (const repo of repos) if (worktrees.exists(repo.worktreePath)) await worktrees.discard(repo);
          }
          runs.delete(id);
          shots.remove(id);
          db.truncateLog();
          this.#audit("runs.deleted", { runId: id });
          return {};
        },
        "runs.screenshots": ({ id }) => this.#ready().shots.list(id),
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
        "system.resources": async () => {
          const { children, ollama } = this.#ready();
          await ollama.check();
          return { freePercent: await memoryPressure(children), models: ollama.status.modelLoaded ? [ollama.status.model] : [] };
        },
        "ollama.unload": async () => {
          const { settings, unload } = this.#ready();
          await unload(settings.get().ollamaModel);
          return {};
        },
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
      setInterval(() => this.#open && this.#checkOllama(this.#open.ollama), ollamaCheckMs),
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
    const modelName = () => settings.get().ollamaModel;
    const client = new OllamaClient(testOllamaPort());
    const jobs = new JobService(services, inputReader, new GitStatusInspector(children));
    const ollama = new LocalModelMonitor(services, client, modelName, (status) => {
      this.#logger.info("ollama status", { status: status.status, reason: status.reason, version: status.version });
      this.server.notify("ollama.statusChanged", status);
    });
    const worker = new JobWorker({
      jobs, model: measured(client, services, "job"), modelName,
      isUsable: () => ollama.status.usable,
      onProviderLost: () => {
        ollama.markLost();
        this.#checkOllama(ollama);
      },
    });
    // Set below, once the run service exists; a job that finishes before then has no run to tell.
    let onJobFinished: (id: string) => void = () => {};
    jobs.onChange = (id) => {
      this.server.notify("jobs.changed", { id });
      onJobFinished(id);
    };

    const shots = new Shots(join(this.#dataDir, "data", "shots"));
    const git = new GitRunner(children);
    const screen = new Screen(children);
    const worktrees = new GitWorktrees(git, worktreesRoot(this.#dataDir));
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
      policy: (worktreePath, vaultPath, careful, asked, connectors) => createPolicy(worktreePath, careful && settings.get().approvalMode !== "auto" ? "careful" : settings.get().approvalMode, vaultPath,
        // Text from outside must not ride on an "always" given for the owner's own tasks.
        () => new Set(careful ? [] : settings.get().allowRules.map((r) => r.key)), grantsOf(asked ?? "").rerunCi, connectorTools(connectors ?? [])),
      onShot: (runId, shot) => shots.add(runId, shot),
      pluginPaths: (keys) => plugins().filter((p) => keys.includes(p.key)).map((p) => p.path),
      onTurnEnd: async (id) => {
        await this.#noteChanges(id);
        const complete = await this.#review(id);
        if (this.#shutdown) return;
        // In a series only its end is news.
        if (!runs.series(id)) alerts.onRunSettled(id);
        const delivered = complete && (await this.#autoMerge(id));
        await this.#nextOfSeries(id, complete, delivered);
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
    onJobFinished = (id) => alerts.onJobChanged(id);
    runs.onFail = (id, code) => this.#logger.warn("run failed", { runId: id, code });
    runs.onChange = (id) => {
      this.server.notify("runs.changed", { id });
      runWorker.wake(); // a finished run frees the slot for the next one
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
      db, uow, consumers, children, trainer, shots, screen, unload: (model: string) => client.unload(model), settings, workflow, jobs, worker, ollama, runs, openTasks, listConnectors, alerts, approvals, runWorker, claude, worktrees,
      repositories: new RepositoryService(services, directoryInspector),
      planner,
      whisper: new Whisper(children, { dataDir: this.#dataDir }),
      voice,
      suggestDay: async (from, to, wish) => {
        const data = planner.range(from, to);
        const tasks = (await notes.agenda()).sections.filter((s) => s.status === "aktywny").flatMap((s) => s.tasks.map((t) => t.text));
        const busy = [...data.blocks, ...data.events.filter((e) => e.startDate === null)];
        return suggestBlocks(measured(client, services, "suggest"), modelName(), { from, to, busy, tasks, wish }, AbortSignal.timeout(180_000));
      },
      assist: (instruction, text) => assistNote(measured(client, services, "assist"), modelName(), instruction, text, AbortSignal.timeout(180_000)),
      notes,
      github: new GithubReader(children),
      projects: new ProjectReader(new GitRunner(children), {
        vaults: process.env.COMMAND_CENTER_VAULTS ?? join(homedir(), "Desktop", "Vaults"),
        code: process.env.COMMAND_CENTER_PROJECTS ?? join(homedir(), "Desktop", "Projects"),
        aliases: join(this.#dataDir, "data", "project-folders.json"), // beside the database
        jobs: join(this.#dataDir, "data", "project-jobs.json"),
      }),
    };
    jobs.recoverInterrupted();
    runs.recoverInterrupted();
    approvals.cancelStale();
    this.#purgeContent(); // also after a restore, because an old backup brings old content back
    if (firstOpen && opened.previousShutdown === "unclean") this.#audit("runtime.recovered_after_unclean_shutdown", { reaped: this.#reaped });
    this.#open.settings.detectClaudeOnFirstRun();
    consumers.start();
    shots.prune(clock.now() - transcriptRetentionDays * dayMs);
    void this.#cleanup(dayMs).catch(() => {});
    this.#checkOllama(ollama);
    runWorker.wake();
  }

  #closeDatabase(): void {
    const open = this.#open;
    if (!open) return;
    this.#open = undefined;
    open.ollama.stop();
    open.worker.stop();
    open.runWorker.stop();
    open.approvals.stop();
    open.consumers.stop();
    recordInstanceStop(open.db, this.#instanceId, clock.now());
    open.db.close();
  }

  /** Also wakes the queue, so waiting jobs continue as soon as Ollama is back. */
  /** The file is only a cache: when it cannot be opened, notes are searched by words alone. */
  #noteVectors(client: OllamaClient): NoteVectors | undefined {
    try {
      return new NoteVectors(join(this.#dataDir, "data", "note-vectors.sqlite"), (texts) => client.embed(vectorModel, texts));
    } catch (error) {
      this.#logger.warn("note vectors unavailable", { error: errorMessage(error) });
      return undefined;
    }
  }

  #checkOllama(monitor: LocalModelMonitor): void {
    monitor.check().then(
      () => this.#open?.ollama === monitor && this.#open.worker.wake(),
      (error: unknown) => this.#logger.error("ollama check failed", { error }),
    );
  }

  /** Stores the new state first and then stops the generation, see JobService. */
  /** Commits what the run left and fast-forwards the owner's branches to it (ADR-031), on a click or after the run. */
  async #integrate(id: string, message?: string, automatic = false): Promise<Integration> {
    const { runs, worktrees } = this.#ready();
    const info = runs.integrationInfo(id);
    const results = [];
    for (const repo of info.repos) {
      const result = await worktrees.integrate({ ...repo, message: `${message ?? info.title}\n\nCommand Center run ${id.slice(-8)}` })
        .catch((error: unknown) => {
          if (info.repos.length === 1) throw error;
          return { commit: null, merged: false, target: null, reason: errorMessage(error), failed: true };
        });
      const short = result.commit?.slice(0, 8) ?? "";
      const text = result.commit === null ? (result.reason ?? "Nie ma zmian do zatwierdzenia.")
        : result.merged ? `Zmiany zatwierdzone (${short}) i scalone do gałęzi ${result.target}.` : `Zmiany zatwierdzone (${short}), ale nie scalone: ${result.reason}`;
      this.#audit("runs.integrated", { runId: id, commit: result.commit, merged: result.merged, target: result.target });
      if (result.merged) runs.setDelivery(id, "merged");
      results.push({ name: repo.name, result, text });
    }
    // Repositories the run did not touch are not worth a line.
    const touched = results.filter((r) => r.result.commit !== null || "failed" in r.result);
    // Without a click there is nothing to report when the run changed nothing.
    const shown = touched.length > 0 ? touched : automatic ? [] : results.slice(0, 1);
    for (const r of shown) runs.note(id, r.name && touched.length > 0 ? `${r.name}: ${r.text}` : r.text);
    if (info.repos.length === 1) return results[0]!.result;
    const lines = (list: typeof shown) => list.map((r) => `${r.name}: ${r.result.reason}`).join("\n");
    const blocked = touched.filter((r) => !r.result.merged);
    return {
      commit: touched.find((r) => r.result.commit)?.result.commit ?? null,
      merged: touched.length > 0 && blocked.length === 0,
      target: touched.filter((r) => r.result.merged).map((r) => `${r.name}/${r.result.target}`).join(", ") || null,
      reason: blocked.length > 0 ? lines(blocked) : touched.length === 0 ? "Nie ma zmian do zatwierdzenia." : null,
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
  async #readGithub(): Promise<void> {
    const open = this.#open;
    if (!open || this.#readingGithub) return;
    this.#readingGithub = true;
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

  async #submit(request: SubmitRun): Promise<RunSummary> {
    const { runs, runWorker, workflow } = this.#ready();
    const stage = workflow.stages(request.project ?? null).stages.model;
    const model = request.model ?? (stage.enabled ? stage : defaultStages.model).default;
    const run = runs.submit({ ...request, model }, request.project ? await this.#workspace(request.project, request.repositoryId) : null);
    runWorker.wake();
    return run;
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
        if (!reason && !["completed", "failed", "cancelled"].includes(runs.summary(run.id).status)) reason = "praca została wznowiona";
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

  /** True when every changed repository that has a check passed it. */
  async #check(id: string): Promise<boolean> {
    const { runs, worktrees, children } = this.#ready();
    let ok = true;
    let ran = false;
    for (const repo of runs.integrationInfo(id).repos) {
      if ((await worktrees.diff(repo.worktreePath, repo.baseCommit)).files.length === 0) continue;
      const where = repo.name ? `${repo.name}: ` : "";
      const commands = this.#checksOf(id, repo);
      if (commands.length === 0) {
        runs.note(id, `${where}brak skryptu „check” i „test”, więc nic nie uruchomiłem.`);
        continue;
      }
      ran = true;
      for (const command of commands) {
        runs.note(id, `${where}uruchamiam ${command}…`);
        const result = (await runCheck(children, repo.worktreePath, command))!;
        ok &&= result.ok;
        // Quitting kills the command; that says nothing about the tests.
        if (!result.ok && this.#shutdown) { runs.note(id, `${where}testy przerwane, bo aplikacja się zamykała. Uruchom je jeszcze raz.`); return false; }
        runs.note(id, result.ok ? `${where}${command}: przeszło.` : `${where}${command}: nie przeszło.\n${result.tail}`);
        if (!result.ok) break;
      }
    }
    if (ran) runs.setVerification(id, ok ? "passed" : "failed");
    return ok;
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
      open.runs.note(id, result.failed.length === 0 ? `${where}CI zielone.` : `${where}CI czerwone.\n${result.failed.join("\n")}`);
      if (result.failed.length === 0) return;
      const { title, repositoryId, repositoryName } = open.runs.summary(id);
      open.alerts.onCiFailed(title);
      // The tasks that came after stand on what broke CI: the one under way ends, no other starts.
      for (const run of open.runs.list()) {
        if (!run.plan?.series || run.repositoryId !== repositoryId || run.repositoryName !== repositoryName) continue;
        open.runs.endSeries(run.id);
        open.runs.note(run.id, `Seria zatrzymana: CI jest czerwone po pracy „${title}”. Po tym zadaniu następne się nie zacznie.`);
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
    if (run.status !== "completed" || !run.plan?.changed || !check.enabled || !check.review) return true;
    runs.setReview(id, { state: "running", gaps: [], owner: [] });
    try {
      const diffs = await Promise.all(runs.worktrees(id).map((repo) => worktrees.diff(repo.worktreePath, repo.baseCommit, repo.name)));
      const workspace = runs.workspaceOf(id);
      const vault = workspace?.vaultBase && workspace.vaultEnd ? await worktrees.snapshotDiff(workspace.vaultPath, workspace.vaultBase, workspace.vaultEnd) : null;
      const answer = await runWorker.review(id, {
        model: reviewModel, guidance: reviewGuidance, schema: jsonSchemaOf(reviewAnswerSchema),
        prompt: reviewPrompt({
          order: runs.asked(id), task: run.plan.task ?? null, report: runs.report(id), files: diffs.flatMap((d) => d.files.map((f) => `${f.status} ${f.path}`)),
          patch: diffs.map((d) => d.patch).join(""), vaultPatch: vault?.patch ?? "",
        }),
      });
      if (!answer || this.#open !== open) return false;
      const { checked, ...review } = verdictOf(answer.output);
      runs.setReview(id, review);
      if (review.state === "passed") {
        runs.note(id, `Kontrola wyniku: sprawdzone wymagania: ${checked}, braków nie ma.${review.owner.length > 0 ? ` Dla Ciebie zostało: ${review.owner.join(" ")}` : ""}`);
        return true;
      }
      if (runs.returns(id) < maxReturns) runs.returnGaps(id, returnText(review.gaps));
      else runs.note(id, `Kontrola wyniku: po ${maxReturns} poprawkach nadal są braki, więc nie uznaję pracy za gotową. ${review.gaps.join(" ")}`);
    } catch (error) {
      if (this.#shutdown || this.#open !== open || !runs.list().some((r) => r.id === id && r.status === "completed")) return false;
      runs.setReview(id, { state: "error", gaps: [], owner: [] });
      runs.note(id, `Kontrola wyniku się nie odbyła: ${errorMessage(error)}. Nie wiem, czy praca jest kompletna, więc sama się nie scali.`);
    }
    return false;
  }

  #guidanceOf(id: string): string {
    const { instructions } = this.#stagesOf(id).stages;
    return [instructions.enabled ? instructions.text : "", this.#ready().runs.series(id) ? seriesGuidance : ""].filter(Boolean).join("\n");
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
    const problem = !complete ? "kontrola wyniku nie potwierdziła, że zadanie jest gotowe"
      : state === null ? "Claude nie napisał, czy zadanie jest gotowe"
      : !/^gotowe\.?$/i.test(state) ? state
      : !task && series.done > 0 ? "Claude nie wybrał zadania z planu"
      : !delivered ? "zmiany nie trafiły w całości do Twojej gałęzi"
      : null;
    if (problem !== null) {
      runs.note(id, `Seria stoi: ${problem}. Ruszy dalej, gdy napiszesz w tej rozmowie i zadanie będzie gotowe.`);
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
        runs.note(id, `Seria skończona, zadań: ${series.done + 1}.${series.left > 0 ? " W planie nie ma więcej wolnych zadań." : ""}`);
        return alerts.onRunSettled(id);
      }
      // Only the owner's own words carry the consent to push on, never the card of a task pasted below them.
      const push = grantsOf((runs.order(id) ?? "").split(/^Zadanie [^\n:]+: /m)[0]!).push;
      await this.#submit({
        repositoryId: run.repositoryId, ...(workspace ? { project: workspace.project } : {}), model: run.model,
        prompt: push ? "Następne zadanie i wypchnij" : "Następne zadanie z planu", series: { left: series.left - 1, done: series.done + 1 },
      });
      runs.endSeries(id);
      runs.note(id, `Seria idzie dalej: zadanie ${series.done + 2} z ${total} jest w kolejce jako osobna praca.`);
    } catch (error) {
      if (this.#open !== open || this.#shutdown) return;
      runs.note(id, `Seria stoi: następne zadanie się nie zaczęło. ${errorMessage(error)}`);
      alerts.onRunSettled(id, true);
    }
  }

  /** ADR-051: with the switch on, a completed run is merged by itself. True when nothing is left to deliver. */
  async #autoMerge(id: string): Promise<boolean> {
    const open = this.#open;
    if (!open || open.runs.summary(id).status !== "completed") return false;
    const unchanged = open.runs.summary(id).plan?.changed === false;
    if (!open.settings.get().autoMerge) return unchanged;
    const { stages } = this.#stagesOf(id);
    if (!stages.check.enabled) {
      if (open.runs.summary(id).plan?.changed) open.runs.note(id, "Nie scaliłem automatycznie, bo sprawdzanie wyniku jest wyłączone w zakładce Workflow.");
      return unchanged;
    }
    return (await this.#mergeAfterChecks(id, undefined, true)) || unchanged;
  }

  async #push(id: string, includeOthers?: boolean) {
    const { runs, worktrees } = this.#ready();
    const merged = [];
    for (const repo of runs.integrationInfo(id).repos) {
      if (await worktrees.isMerged(repo.repositoryPath, repo.branch, repo.baseCommit)) merged.push(repo);
    }
    if (merged.length === 0) throw new AppError("INVALID_TRANSITION", "Merge the changes first", { reason: "not_merged" });
    // Every repository is checked before any is pushed: a push cannot be taken back.
    const others: string[] = [];
    for (const repo of includeOthers ? [] : merged) {
      const target = await worktrees.currentBranch(repo.repositoryPath);
      const found = await worktrees.unpushedOthers(repo.repositoryPath, target, repo.baseCommit, repo.branch);
      others.push(...found.map((line) => (repo.name ? `${repo.name}: ${line}` : line)));
    }
    if (others.length > 0) {
      const first = merged[0]!;
      const reason = "Gałąź ma też inne niewypchnięte commity, więc nic nie wysłałem.";
      return { pushed: false, remote: "origin", branch: await worktrees.currentBranch(first.repositoryPath), reason, others };
    }
    const results = [];
    for (const repo of merged) {
      const target = await worktrees.currentBranch(repo.repositoryPath);
      const result = await worktrees.push(repo.repositoryPath, target);
      const where = repo.name ? `${repo.name}: ` : "";
      runs.note(id, where + (result.pushed ? `Wypchnięto gałąź ${result.branch} do ${result.remote}.` : `Nie udało się wypchnąć gałęzi ${result.branch}: ${result.reason}`));
      this.#audit("runs.pushed", { runId: id, branch: result.branch, remote: result.remote, pushed: result.pushed });
      results.push({ ...result, reason: result.reason && where + result.reason });
      const commit = result.pushed ? (await worktrees.delivery(repo.repositoryPath, repo.branch, repo.baseCommit))?.commit : undefined;
      if (commit) this.#watchCi(id, repo.repositoryPath, commit, where);
    }
    if (results.every((r) => r.pushed)) runs.setDelivery(id, "pushed");
    return results.find((r) => !r.pushed) ?? results[0]!;
  }

  /** Merges only what passed its tests. Anything that stops it is written in the run. True when all of it was merged, and pushed if the order asked. */
  async #mergeAfterChecks(id: string, message?: string, automatic = false): Promise<boolean> {
    if (this.#merging.has(id)) return false;
    this.#merging.add(id);
    const stopped = automatic ? "Nie scaliłem automatycznie" : "Nie scaliłem";
    try {
      const { turns } = this.#ready().runs.summary(id);
      const passed = await this.#check(id);
      if (this.#shutdown) return false;
      const { runs } = this.#ready();
      const moved = runs.summary(id).turns !== turns;
      if (!passed || moved) {
        runs.note(id, !passed ? `${stopped}, bo testy nie przeszły.` : `${stopped}, bo praca ruszyła dalej w czasie testów.`);
        return false;
      }
      const { merged } = await this.#integrate(id, message, automatic);
      // "Wypchnij" in the order: the app pushes what it has just merged, with the same guard as the button.
      if (merged && grantsOf(this.#ready().runs.asked(id)).push) {
        const pushed = await this.#push(id);
        if (!pushed.pushed && pushed.others?.length) this.#ready().runs.note(id, `Nie wypchnąłem: ${pushed.reason}`);
        return pushed.pushed;
      }
      return merged;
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
    if (!project || !chosen || !project.repos.some((r) => realpathSync(r.path) === chosen)) {
      throw new AppError("VALIDATION", "The repository is not part of this project");
    }
    return { project: name, vaultPath: project.vaultPath, repos: project.repos.map((r) => ({ name: r.name, path: r.path, baseCommit: null })) };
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

  #changeJob(id: string, change: (jobs: JobService) => JobSummary): JobSummary {
    const { jobs, worker } = this.#ready();
    const job = change(jobs);
    if (job.status !== "running") worker.abort(id);
    worker.wake();
    return job;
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
      const purged = this.#open?.jobs.purgeExpired() ?? 0;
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

/** Tests run against a recorded Ollama on another port; the address stays loopback in any case. */
function testOllamaPort(): number | undefined {
  const port = Number(process.env["COMMAND_CENTER_TEST_OLLAMA_PORT"]);
  return process.env["COMMAND_CENTER_TEST_HOOKS"] === "1" && port > 0 ? port : undefined;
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
