import { maxParallelRuns, otherTaskMark, tr } from "@command-center/contracts";
import type { DesignStage, RunFailureCode, TaskBrief } from "@command-center/contracts";
import { errorMessage } from "../errors.ts";
import type {
  ClaudeEvent, ClaudeProvider, ClaudeSession, ClaudeSessionRequest, Connector, Preflight, QuotaSnapshot, Services, ToolCall, WorktreeManager,
} from "../ports.ts";
import type { ApprovalBroker } from "./approvals.ts";
import type { AskHaiku, Conversation } from "./classify.ts";
import { connectorsGiven, connectorsMissing } from "./connectors.ts";
import { pickedTask } from "./prepare.ts";
import { continuePrompt, fallbackPauseMs, type PolicyOutcome, type Run, type Workspace } from "./run.ts";
import { isActive, type RunService } from "./runs.ts";

/** An interrupt that Claude Code does not answer must not hold its slot forever. */
const interruptGraceMs = 15_000;
const classifyTimeoutMs = 10_000;
const reviewTimeoutMs = 20 * 60_000;
const toolInputChars = 2_000;
const resultChars = 4_000;
const editTools = new Set(["Edit", "MultiEdit", "Write"]);

interface Current {
  id: string;
  abort: AbortController;
  session: ClaudeSession | null;
  stop: "interrupt" | "cancel" | null;
  /** Usage of the answers seen in this turn. A result replaces it; without one it is what the turn cost (ADR-032). */
  partial: { inputTokens: number; outputTokens: number; cachedInputTokens: number };
  /**
   * Tasks the agent picks from, until it says which.
   * shortcut: a turn cut off before that line leaves the run without its task; store them in the plan if that happens.
   */
  open?: NonNullable<TaskBrief["open"]> | undefined;
}

/** What Haiku makes of a follow-up (ADR-079). */
export interface ReadMessage { plugins: string[]; newTopic: boolean; problems: string[] }
type ReadFollowUp = (text: string, about: Conversation, workspace: Workspace | null, ask: AskHaiku) => Promise<ReadMessage>;
type Policy = (worktreePath: string, vaultPath?: string, careful?: boolean, asked?: string, connectors?: Connector[], folders?: string[], design?: DesignStage) => (call: ToolCall) => PolicyOutcome;

/** The owner's own folders of the work: each repository, and for a project the folder they share, where files outside Git live. */
export function projectFolders(workspace: Workspace | null | undefined, repository?: string): string[] {
  if (!workspace) return repository ? [repository] : [];
  const parents = new Set(workspace.repos.map((r) => r.path.slice(0, r.path.lastIndexOf("/"))));
  return [...workspace.repos.map((r) => r.path), ...(parents.size === 1 && workspace.repos.length > 1 ? parents : [])];
}

/** Runs up to `maxParallelRuns` Claude turns at once (ADR-109) and translates the provider's stream into stored state. */
export class RunWorker {
  readonly #runs: RunService;
  readonly #approvals: ApprovalBroker;
  readonly #provider: ClaudeProvider;
  readonly #worktrees: WorktreeManager;
  readonly #services: Services;
  readonly #claudePath: () => string | null;
  readonly #auto: () => boolean;
  readonly #prepare: (prompt: string, workspace: Workspace | null, ask: AskHaiku) => Promise<TaskBrief | null>;
  readonly #choosePlugins: (text: string, workspace: Workspace | null, ask: AskHaiku) => Promise<{ plugins: string[]; problems: string[] }>;
  readonly #guidance: (id: string) => string;
  readonly #onTurnEnd: (id: string) => Promise<void>;
  readonly #refresh: (id: string) => Promise<string | null>;
  readonly #policy: Policy;
  readonly #readFollowUp: ReadFollowUp;
  readonly #connectors: (workspace: Workspace | null) => Promise<Connector[]>;
  readonly #onPreflight: (result: Preflight) => void;
  readonly #onQuota: (quota: QuotaSnapshot | null) => void;
  readonly #pluginPaths: (keys: string[]) => string[];
  readonly #onShot: (runId: string, shot: Parameters<ClaudeSessionRequest["onShot"]>[0]) => void;
  readonly #onResult: (runId: string, path: string, title: string) => string;
  readonly #onStartTask: (runId: string, title: string, prompt: string) => Promise<string>;
  readonly #others: (runId: string) => Promise<string | null>;
  readonly #onEdit: (runId: string, path: string) => void;
  readonly #onFree: (runId: string) => void;
  /** The last follow-up read, so that "send it here" after a question about the topic does not read it twice. */
  #lastRead: { id: string; text: string; answer: ReadMessage } | null = null;
  /** The runs in work, from the claim to the end of `onTurnEnd`: longer than their stored state says. */
  readonly #held = new Map<string, Current>();
  #filling = false;
  #stopped = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    runs: RunService;
    approvals: ApprovalBroker;
    provider: ClaudeProvider;
    worktrees: WorktreeManager;
    services: Services;
    claudePath: () => string | null;
    auto?: () => boolean;
    prepare?: (prompt: string, workspace: Workspace | null, ask: AskHaiku) => Promise<TaskBrief | null>;
    choosePlugins?: (text: string, workspace: Workspace | null, ask: AskHaiku) => Promise<{ plugins: string[]; problems: string[] }>;
    guidance?: (id: string) => string;
    /** Brings an existing copy up to its target branch before a new message is worked on; what Claude must know about it, or null. */
    refresh?: (id: string) => Promise<string | null>;
    /** Awaited before the next run is taken, so that it starts from what this one left. */
    onTurnEnd?: (id: string) => Promise<void>;
    policy: Policy;
    readFollowUp?: ReadFollowUp;
    /** The account's connectors that the owner lets runs of this project use. */
    connectors?: (workspace: Workspace | null) => Promise<Connector[]>;
    onPreflight: (result: Preflight) => void;
    onQuota: (quota: QuotaSnapshot | null) => void;
    pluginPaths?: (keys: string[]) => string[];
    onShot?: (runId: string, shot: Parameters<ClaudeSessionRequest["onShot"]>[0]) => void;
    onResult?: (runId: string, path: string, title: string) => string;
    onStartTask?: (runId: string, title: string, prompt: string) => Promise<string>;
    /** What the other tasks at work on the same project are doing, or null when there are none. */
    others?: (runId: string) => Promise<string | null>;
    /** The agent is about to write this file. */
    onEdit?: (runId: string, path: string) => void;
    /** The run has given its slot back: nothing of it goes on any more. */
    onFree?: (runId: string) => void;
  }) {
    this.#runs = options.runs;
    this.#approvals = options.approvals;
    this.#provider = options.provider;
    this.#worktrees = options.worktrees;
    this.#services = options.services;
    this.#claudePath = options.claudePath;
    this.#auto = options.auto ?? (() => false);
    this.#policy = options.policy;
    this.#onTurnEnd = options.onTurnEnd ?? (async () => {});
    this.#refresh = options.refresh ?? (async () => null);
    this.#prepare = options.prepare ?? (async () => null);
    this.#choosePlugins = options.choosePlugins ?? (async () => ({ plugins: [], problems: [] }));
    this.#readFollowUp = options.readFollowUp ?? (async () => ({ plugins: [], newTopic: false, problems: [] }));
    this.#connectors = options.connectors ?? (async () => []);
    this.#guidance = options.guidance ?? (() => "");
    this.#onPreflight = options.onPreflight;
    this.#onQuota = options.onQuota;
    this.#pluginPaths = options.pluginPaths ?? (() => []);
    this.#onShot = options.onShot ?? (() => {});
    this.#onResult = options.onResult ?? (() => { throw new Error("Results are not kept here"); });
    this.#others = options.others ?? (async () => null);
    this.#onEdit = options.onEdit ?? (() => {});
    this.#onFree = options.onFree ?? (() => {});
    this.#onStartTask = options.onStartTask ?? (() => Promise.reject(new Error("Tasks cannot be started here")));
  }

  wake(): void {
    if (this.#filling || this.#stopped) return; // a claim itself reports a change, which wakes: the loop below looks again anyway
    this.#filling = true;
    try {
      while (this.#held.size < maxParallelRuns) {
        const run = this.#runs.claimNext([...this.#held.keys()]);
        if (!run) break;
        void this.#execute(run);
      }
    } finally {
      this.#filling = false;
    }
    this.#scheduleReset();
  }

  /** The runs in work now, the ones being checked or merged after their turn included. */
  held(): string[] {
    return [...this.#held.keys()];
  }

  /** Haiku reads the owner's follow-up before it is sent. Changes nothing, and never keeps a message from going. */
  async readMessage(id: string, text: string): Promise<ReadMessage> {
    const last = this.#lastRead;
    if (last?.id === id && last.text === text) return last.answer;
    const none = { plugins: [], newTopic: false, problems: [] };
    const about = this.#runs.conversation(id);
    const claudePath = this.#claudePath();
    const { repositoryId } = this.#runs.summary(id);
    const cwd = this.#services.uow.run((tx) => tx.repositories.get(repositoryId))?.localPath;
    if (!about || !claudePath || !cwd || (this.#runs.queue().pausedUntil ?? 0) > this.#services.clock.now()) return none;
    const ask: AskHaiku = async (request) => {
      const preflight = await this.#provider.preflight(claudePath, cwd); // the billing guard comes before every prompt
      this.#onPreflight(preflight);
      if (!preflight.ok) throw new Error(preflight.message);
      return this.#provider.classify(claudePath, request, AbortSignal.timeout(classifyTimeoutMs));
    };
    const answer = await this.#readFollowUp(text, about, this.#runs.workspaceOf(id), ask);
    this.#lastRead = { id, text, answer };
    return answer;
  }

  /**
   * Another Claude, without the history of this run, reads what the last turn left and answers in the shape of `schema`.
   * Only from `onTurnEnd`, so that the run itself stands still. Rejects when there is no answer; null when the owner moved the run on.
   */
  async review(id: string, { model, prompt, guidance, schema }: { model: string; prompt: string; guidance: string; schema: Record<string, unknown> }): Promise<{ output: unknown } | null> {
    const current = this.#held.get(id);
    const claudePath = this.#claudePath();
    const { worktreePath, turns } = this.#runs.summary(id);
    if (!current || !claudePath || !worktreePath) throw new Error(tr("nie ma czego sprawdzić", "there is nothing to check"));
    const moved = () => {
      const now = this.#stopped ? undefined : this.#runs.list().find((run) => run.id === id); // the owner may have deleted it
      return now?.turns !== turns || now.status !== "completed";
    };
    const preflight = await this.#provider.preflight(claudePath, worktreePath); // the billing guard comes before every prompt
    if (moved()) return null;
    this.#onPreflight(preflight);
    if (!preflight.ok) throw new Error(preflight.message);
    const workspace = this.#runs.workspaceOf(id);
    const policy = this.#policy(worktreePath, workspace?.vaultPath, true, undefined, undefined, projectFolders(workspace));
    const session = this.#provider.open({
      ...(workspace ? { workspace: { project: workspace.project, vaultPath: workspace.vaultPath, folders: workspace.repos.map((r) => r.name), sources: projectFolders(workspace) } } : {}),
      claudePath, cwd: worktreePath, model, prompt, resume: null, guidance, answer: schema, plugins: [], connectors: [],
      policy, approve: async () => ({ allow: false, message: "Only reading is allowed here" }),
      reportProgress: () => {}, onDenied: () => {}, onShot: () => {}, showResult: () => "", startTask: async () => "", otherTasks: async () => "",
    });
    current.session = session;
    let late = false;
    const timer = setTimeout(() => { late = true; session.close(); }, reviewTimeoutMs);
    try {
      for await (const event of session.events) {
        if (moved()) return null;
        if (event.type === "usage") {
          current.partial.inputTokens += event.usage.inputTokens;
          current.partial.outputTokens += event.usage.outputTokens;
          current.partial.cachedInputTokens += event.usage.cachedInputTokens;
        } else if (event.type === "limit") {
          // shortcut: the check is not repeated after the reset, the owner sees that it is missing; retry it here if that happens often.
          this.#runs.pauseQueue(event.resetsAt ?? this.#services.clock.now() + fallbackPauseMs, event.limitType);
          throw new Error(tr("skończył się limit Claude", "the Claude limit ran out"));
        } else if (event.type === "result") {
          if (event.usage.inputTokens + event.usage.outputTokens > 0) current.partial = { ...event.usage };
          if (!event.ok || event.output === undefined) throw new Error(event.maxTurns ? tr("kontrola nie zmieściła się w limicie kroków", "the check did not fit in the step limit") : short(event.text, 300) || tr("brak odpowiedzi", "no answer"));
          return { output: event.output };
        }
      }
      throw new Error(tr("Claude Code zakończył się bez odpowiedzi", "Claude Code ended without an answer"));
    } catch (error) {
      if (moved()) return null;
      throw late ? new Error(tr("kontrola trwała za długo", "the check took too long")) : error;
    } finally {
      clearTimeout(timer);
      session.close();
      // shortcut: the records count these tokens under the model of the run, not of the check; give usage its own model if the split by model matters.
      if (!this.#stopped) this.#flushPartial(current);
    }
  }

  /** Passes the owner's words to the running turn. False when there is none to take them. */
  tell(id: string, text: string): boolean {
    const current = this.#held.get(id);
    if (!current || current.stop || !current.session?.send(text)) return false;
    this.#runs.addMessage(id, { kind: "user", text, toolName: null, toolUseId: null, status: null });
    return true;
  }

  /** Tells the agent something the app knows. Not the owner's words, so they are not kept as such. False when no turn is there to read it. */
  inform(id: string, text: string): boolean {
    const current = this.#held.get(id);
    // After its turn a run may be under review, and that session is another reader's.
    if (!current || current.stop || !isActive(this.#runs.summary(id).status)) return false;
    return current.session?.send(`${otherTaskMark} ${text}`) ?? false;
  }

  /** What of the owner's words a cut-off turn never read. */
  #unread(current: Current): void {
    this.#runs.unread(current.id, (current.session?.unread() ?? []).filter((text) => !text.startsWith(otherTaskMark)));
  }

  /** Ends the running turn gracefully. The run becomes `interrupted` when Claude Code answers. */
  async interrupt(id: string): Promise<void> {
    const current = this.#held.get(id);
    if (!current || current.stop) return;
    current.stop = "interrupt";
    this.#approvals.cancelForRun(id);
    if (!current.session) return this.#force(current); // still preparing: there is nothing to ask politely
    const force = setTimeout(() => this.#force(current), interruptGraceMs);
    try {
      await current.session?.interrupt();
    } catch {
      this.#force(current);
    }
    clearTimeout(force);
  }

  /** The new state is already stored (`RunService.cancel`); this stops the process. */
  abort(id: string): void {
    const current = this.#held.get(id);
    if (!current) return;
    current.stop = "cancel";
    this.#approvals.cancelForRun(id);
    current.abort.abort();
    current.session?.close();
  }

  /** Synchronous, because the database closes right afterwards. */
  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    for (const current of this.#held.values()) {
      this.#flushPartial(current);
      this.#runs.interrupted(current.id, "shutdown");
      this.#unread(current);
    }
    this.#approvals.stop();
    for (const current of this.#held.values()) {
      current.abort.abort();
      current.session?.close();
    }
  }

  /** Tokens of a turn that ended without a result are still spent. Written once, then zeroed. */
  #flushPartial(current: Current): void {
    this.#runs.addUsage(current.id, current.partial);
    current.partial = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  }

  #force(current: Current): void {
    if (this.#held.get(current.id) !== current) return;
    this.#flushPartial(current);
    this.#runs.interrupted(current.id, "owner");
    current.abort.abort();
    current.session?.close();
  }

  /** A paused queue starts again by itself at the reset time. */
  #scheduleReset(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const until = this.#runs.queue().pausedUntil;
    if (this.#stopped || until === null) return;
    this.#timer = setTimeout(() => this.wake(), Math.max(1_000, Math.min(until - this.#services.clock.now() + 1_000, 2 ** 30)));
  }

  async #execute(run: Run): Promise<void> {
    const current: Current = { id: run.id, abort: new AbortController(), session: null, stop: null, partial: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 } };
    this.#held.set(run.id, current);
    try {
      await this.#attempt(run, current);
      await this.#closeVault(run.id);
      if (!this.#stopped) await this.#onTurnEnd(run.id);
    } catch (error) {
      if (this.#stopped || current.abort.signal.aborted) return;
      this.#flushPartial(current);
      this.#runs.fail(run.id, "EXECUTION_FAILED", errorMessage(error));
    } finally {
      this.#approvals.cancelForRun(run.id);
      current.session?.close();
      if (!this.#stopped) this.#unread(current);
      this.#held.delete(run.id);
      if (!this.#stopped) this.#onFree(run.id);
      this.wake(); // the slot is free, and the run itself may be queued again
    }
  }

  /** How the vault looks when the turn is over, so later edits by others are not counted as the run's. */
  async #closeVault(id: string): Promise<void> {
    if (this.#stopped) return;
    const workspace = this.#runs.workspaceOf(id);
    if (!workspace?.vaultBase) return;
    const vaultEnd = await this.#worktrees.snapshot(workspace.vaultPath);
    if (vaultEnd && !this.#stopped) this.#runs.setVault(id, { vaultEnd });
  }

  async #attempt(run: Run, current: Current): Promise<void> {
    const fail = (code: RunFailureCode, message: string) => this.#runs.fail(run.id, code, message);
    const claudePath = this.#claudePath();
    const repository = this.#services.uow.run((tx) => tx.repositories.get(run.repositoryId));
    if (!claudePath) return fail("PROVIDER_UNAVAILABLE", "No path to Claude Code in the settings");
    if (!repository?.localPath) return fail("WORKTREE_FAILED", "The repository is not connected");

    const preflight = await this.#provider.preflight(claudePath, repository.localPath);
    this.#onPreflight(preflight);
    if (!preflight.ok) {
      const code = preflight.reason === "not_installed" || preflight.reason === "check_failed" ? "PROVIDER_UNAVAILABLE"
        : preflight.reason === "no_subscription" ? "SUBSCRIPTION_REQUIRED" : "AUTHENTICATION_REQUIRED";
      return fail(code, preflight.message);
    }
    if (this.#gone(current)) return;

    const { workspace } = run;
    const present = (path: string) =>
      workspace ? workspace.repos.every((r) => this.#worktrees.exists(`${path}/${r.name}`)) : this.#worktrees.exists(path);
    let worktree = run.worktreePath && present(run.worktreePath) ? run.worktreePath : null;
    let news: string | null = null;
    // An interrupted turn goes on with the files as Claude left them.
    if (worktree && !run.pendingPrompt?.startsWith(continuePrompt)) news = await this.#refresh(run.id);
    if (!worktree) {
      const targets = this.#runs.targets(run.id) ?? {};
      try {
        const created = workspace
          ? await this.#worktrees.createWorkspace(workspace.repos.map((r) => ({ ...r, target: targets[r.path] ?? null })), run.id, workspace.project, `${workspace.vaultPath}/AGENTS.md`)
          : await this.#worktrees.create(repository.localPath, run.id, repository.name, targets[repository.localPath] ?? null);
        this.#runs.attachWorktree(run.id, created);
        worktree = created.path;
      } catch (error) {
        return fail("WORKTREE_FAILED", errorMessage(error));
      }
    }
    if (this.#gone(current)) return;

    // Stopped before Claude ever answered: a follow-up alone would lose the task itself.
    let prompt = run.externalSessionId ? this.#runs.promptOf(run.id) : this.#runs.asked(run.id);
    // Only ever helps the rules (ADR-078), so it gets little time and the run never waits longer.
    const ask: AskHaiku = (request) => this.#provider.classify(claudePath, request, AbortSignal.any([current.abort.signal, AbortSignal.timeout(classifyTimeoutMs)]));
    if (!run.externalSessionId && !this.#runs.hasPlan(run.id)) {
      // Never a reason to fail the run: without a preparation the task goes as written.
      const brief = await this.#prepare(prompt, workspace, ask).catch(() => null);
      if (this.#stopped || this.#gone(current)) return;
      if (brief) {
        for (const problem of brief.problems) this.#runs.note(run.id, problem);
        const waits = brief.tasks.length > 0 ? { question: tr("Czy chodzi o to zadanie z planu?", "Is this the task from the plan?"), model: null, tasks: brief.tasks, ...(brief.guess ? { guess: brief.guess } : {}) } : undefined;
        this.#runs.applyBrief(run.id, brief, waits);
        if (waits) return;
        current.open = brief.open;
        if (brief.prompt) {
          // Kept as a message, so a restart before the first answer still has the task, not the short order.
          this.#runs.addMessage(run.id, { kind: "user", text: brief.prompt, toolName: null, toolUseId: null, status: null });
          prompt = this.#runs.asked(run.id);
        }
      }
    } else if (!run.externalSessionId && this.#runs.pluginsDue(run.id)) {
      const chosen = await this.#choosePlugins(prompt, workspace, ask).catch(() => ({ plugins: [], problems: [] }));
      if (this.#stopped || this.#gone(current)) return;
      for (const problem of chosen.problems) this.#runs.note(run.id, problem);
      this.#runs.setPlugins(run.id, chosen.plugins);
    }

    if (workspace) {
      const vaultBase = workspace.vaultBase ?? (await this.#worktrees.snapshot(workspace.vaultPath)) ?? undefined;
      if (this.#stopped || this.#gone(current)) return;
      if (vaultBase) this.#runs.setVault(run.id, { vaultBase, vaultEnd: undefined });
    }

    const others = await this.#others(run.id);
    if (this.#stopped || this.#gone(current)) return;
    for (const told of [news, others]) if (told) prompt = `${prompt}\n\n${told}`;
    const given = this.#runs.plugins(run.id);
    const allowed = await this.#connectors(workspace);
    if (this.#stopped || this.#gone(current)) return;
    const connectors = connectorsGiven(given, allowed);
    for (const name of connectorsMissing(given, connectors)) this.#runs.note(run.id, tr(`Łącznik ${name} jest niedostępny albo wyłączony w zakładce Workflow, więc Claude pracuje bez niego.`, `The ${name} connector is unavailable or turned off on the Workflow screen, so Claude works without it.`));
    const policy = this.#policy(worktree, workspace?.vaultPath, this.#runs.isCareful(run.id), this.#runs.ownerSaid(run.id, true), connectors, projectFolders(workspace, repository?.localPath), this.#runs.design(run.id));
    const session = this.#provider.open({
      ...(workspace ? { workspace: { project: workspace.project, vaultPath: workspace.vaultPath, folders: workspace.repos.map((r) => r.name), sources: projectFolders(workspace) } } : {}),
      claudePath, cwd: worktree, model: run.model, prompt, resume: run.externalSessionId,
      auto: this.#auto(),
      policy,
      guidance: this.#guidance(run.id),
      plugins: this.#pluginPaths(given),
      connectors,
      onShot: (shot) => this.#onShot(run.id, shot),
      showResult: (path, title) => this.#onResult(run.id, path, title),
      startTask: (title, prompt) => this.#onStartTask(run.id, title, prompt),
      otherTasks: async () => (await this.#others(run.id)) ?? "No other task is working on this project right now.",
      reportProgress: (steps) => this.#runs.reportProgress(run.id, steps),
      approve: (call, outcome, signal) => this.#approvals.request(run.id, call, outcome, anySignal(signal, current.abort.signal)),
      onDenied: (call, reason) =>
        this.#runs.addMessage(run.id, { kind: "tool_result", text: reason, toolName: call.toolName, toolUseId: null, status: "denied" }),
    });
    current.session = session;

    let finished = false;
    for await (const event of session.events) {
      if (this.#stopped || this.#gone(current)) break;
      finished = await this.#handle(run, current, event);
      if (finished) break;
    }
    if (!finished && !this.#gone(current)) fail("EXECUTION_FAILED", "Claude Code ended without a result");
  }

  /** True when the turn is over. */
  async #handle(run: Run, current: Current, event: ClaudeEvent): Promise<boolean> {
    const id = run.id;
    switch (event.type) {
      case "init":
        this.#runs.markRunning(id, event.sessionId);
        return false;
      case "usage":
        current.partial.inputTokens += event.usage.inputTokens;
        current.partial.outputTokens += event.usage.outputTokens;
        current.partial.cachedInputTokens += event.usage.cachedInputTokens;
        this.#runs.live(id, current.partial);
        return false;
      case "assistant_text": {
        const task = current.open && pickedTask(event.text, current.open);
        // Two runs that start together read the same list of open tasks.
        const holder = task && this.#runs.holderOf(id, task.id);
        if (holder && this.inform(id, `${task.id} is already being done by another task of this app ("${holder}"). Do not work on it. Pick another task that is open and not started, and name it again in a line "Zadanie: <id>". When none is left, change nothing and say so.`)) {
          current.open = current.open?.filter((t) => t !== task);
        } else if (task) {
          this.#runs.setTask(id, task.id, task.title);
          current.open = undefined;
        }
        this.#runs.addMessage(id, { kind: "assistant", text: event.text, toolName: null, toolUseId: null, status: null });
        return false;
      }
      case "tool_call":
        if (editTools.has(event.toolName)) {
          const { file_path: path } = event.input as { file_path?: unknown };
          if (typeof path === "string") this.#onEdit(id, path);
        }
        this.#runs.addMessage(id, {
          kind: "tool_call", text: short(JSON.stringify(event.input), toolInputChars), toolName: event.toolName, toolUseId: event.toolUseId, status: null,
        });
        return false;
      case "tool_result":
        this.#runs.addMessage(id, { kind: "tool_result", text: short(event.text, resultChars), toolName: null, toolUseId: event.toolUseId, status: event.status });
        return false;
      case "limit": {
        // The official signal (ADR-016): pause everything until the reset, then continue this run by itself.
        const until = event.resetsAt ?? this.#services.clock.now() + fallbackPauseMs;
        this.#runs.pauseQueue(until, event.limitType);
        this.#runs.requeueForLimit(id);
        this.#approvals.cancelForRun(id);
        current.session?.interrupt().catch(() => {});
        return true;
      }
      case "result":
        this.#finishTurn(run, current, event);
        return true;
    }
  }

  #finishTurn(run: Run, current: Current, result: Extract<ClaudeEvent, { type: "result" }>): void {
    const id = run.id;
    // The result's own numbers win when it has any; a turn that ended without them costs what its answers showed.
    const reported = result.usage.inputTokens + result.usage.outputTokens > 0;
    const spent = reported ? result.usage : current.partial;
    current.partial = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    if (result.ok && !result.interrupted && !result.authFailed && !result.maxTurns) {
      this.#runs.completeTurn(id, { ...result.usage, totalCostMicros: result.totalCostMicros }, result.durationMs);
    } else {
      this.#runs.addUsage(id, spent, result.durationMs);
      if (result.interrupted) {
        this.#runs.interrupted(id, "owner");
      } else if (result.authFailed) {
        this.#onPreflight({ ok: false, reason: "not_signed_in", message: short(result.text, 500) });
        this.#runs.fail(id, "AUTHENTICATION_REQUIRED", short(result.text, 500));
      } else if (result.maxTurns && !current.stop && this.#runs.continueTurn(id)) {
        // back in the queue
      } else if (result.maxTurns) {
        this.#runs.fail(id, "MAX_TURNS", "Claude Code stopped at its turn limit");
      } else {
        this.#runs.fail(id, "EXECUTION_FAILED", short(result.text, 500));
      }
    }
    current.stop = null;
    // The percent of the limit changed; refresh it in the background, it sends no prompt.
    void this.#refreshQuota(run);
  }

  async #refreshQuota(run: Run): Promise<void> {
    const claudePath = this.#claudePath();
    const path = this.#services.uow.run((tx) => tx.repositories.get(run.repositoryId))?.localPath;
    if (!claudePath || !path || this.#stopped) return;
    this.#onQuota(await this.#provider.quota(claudePath, path).catch(() => null));
  }

  #gone(current: Current): boolean {
    return current.abort.signal.aborted || current.stop === "cancel";
  }
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** Aborts when any of the signals does. */
function anySignal(...signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

