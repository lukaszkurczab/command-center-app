import type { DomainEvent, EventSource, RunDetail, RunFailureCode, RunMessage, RunSummary, SubmitRun } from "@command-center/contracts";
import { type ClaudeModel, claudeModelSchema, maxPromptChars, reportOf, type PlanStep, type Review, reviewMark, type Series, type RunPlan, type TaskBrief } from "@command-center/contracts";
import { AppError } from "../errors.ts";
import type { Conversation } from "./classify.ts";
import type { QueueState, Services, Transaction } from "../ports.ts";
import { continuePrompt, maxContinuations, maxRunInterruptions, type Run, runTransitions, type UsageTurn, type Workspace } from "./run.ts";

const owner: EventSource = { type: "user", id: "owner" };
const runtime: EventSource = { type: "system", id: "runtime" };
const agent: EventSource = { type: "agent", id: "claude_code" };
const detailMessages = 400;
const titleChars = 80;
/** After this long only the run, its usage and title stay (ADR-047). */
export const transcriptRetentionDays = 90;

/** One repository of a run; `name` is null when the run has only one. */
export interface RunRepo {
  name: string | null;
  repositoryPath: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
}

type Active = "starting" | "running" | "awaiting_approval";

/**
 * Owns every state change of a Claude run. Like `JobService`, each change writes the row and its event in
 * one transaction, so late answers from a process that was interrupted or cancelled find no active run.
 */
export class RunService {
  readonly #services: Services;
  /** Tokens of the turn under way, not yet in the records. */
  readonly #live = new Map<string, { input: number; output: number }>();
  /** When the turn under way was claimed. In memory only: after a restart no turn is under way. */
  readonly #turnStarts = new Map<string, number>();
  /** Called after every committed change of a run. */
  onChange: (id: string) => void = () => {};
  /** For the log: a failure the owner did not watch should still leave a trace. */
  onFail: (id: string, code: RunFailureCode) => void = () => {};
  /** Called when the queue state or the approvals changed. */
  onQueueChange: () => void = () => {};

  constructor(services: Services) {
    this.#services = services;
  }

  submit(request: SubmitRun, workspace: Workspace | null = null): RunSummary {
    const model = claudeModelSchema.parse(request.model ?? "sonnet");
    const prompt = request.prompt.trim();
    if (prompt.length === 0 || prompt.length > maxPromptChars) throw new AppError("VALIDATION", "The prompt is empty or too long");
    const now = this.#services.clock.now();
    const id = this.#services.ids.next();
    return this.#commit(id, (tx) => {
      const repository = tx.repositories.get(request.repositoryId);
      if (!repository || repository.disconnectedAt !== null || !repository.localPath) {
        throw new AppError("NOT_FOUND", "Repository is not connected", { id: request.repositoryId });
      }
      const run: Run = {
        id, repositoryId: repository.id, workspace, title: request.plan?.title.trim() || titleOf(prompt), model, status: "queued", turns: 1, pendingPrompt: prompt,
        externalSessionId: null, branch: null, worktreePath: null, baseCommit: null, failureCode: null, failureMessage: null,
        interruptions: 0, cumulative: { costMicros: 0, inputTokens: 0, outputTokens: 0 }, queuedAt: now, startedAt: null, finishedAt: null,
        version: 1,
      };
      tx.runs.insert(run);
      const { plan, careful, series } = request;
      if (plan || careful || series) {
        tx.runPlans.put(id, {
          summary: plan?.summary ?? "", steps: plan?.steps ?? [], plugins: plan?.plugins ?? [],
          ...(careful ? { careful } : {}), ...(series ? { series } : {}), ...(plan || careful ? {} : { prepareDue: true }),
        });
      }
      tx.messages.append(id, 1, { kind: "user", text: prompt, toolName: null, toolUseId: null, status: null }, this.#services.ids.next(), now);
      this.#event(tx, run, "claude.run_queued", owner, { turn: 1, model, repositoryId: repository.id });
    });
  }

  /** A follow-up in the same session, or a continuation of an interrupted or failed run. */
  /** `plugins` come on top of those the run has: taking one away in the middle would leave Claude without tools it counts on. */
  resume(id: string, prompt: string, plugins: readonly string[] = [], by: EventSource = owner): RunSummary {
    const text = prompt.trim();
    if (text.length === 0 || text.length > maxPromptChars) throw new AppError("VALIDATION", "The prompt is empty or too long");
    return this.#commit(id, (tx) => {
      const run = this.#require(tx, id);
      const repository = tx.repositories.get(run.repositoryId);
      if (!repository || repository.disconnectedAt !== null) throw new AppError("NOT_FOUND", "Repository is not connected", { id: run.repositoryId });
      const plan = tx.runPlans.get(id);
      if (plan?.ask || plan?.delivery || plan?.verification || plan?.review || plan?.continued || plugins.length > 0) {
        const { ask: _ask, delivery: _delivery, verification: _verification, review: _review, continued: _continued, ...rest } = plan ?? { summary: "", steps: [], plugins: [] }; // a follow-up is an answer too, and brings new changes
        tx.runPlans.put(id, { ...rest, plugins: [...new Set([...rest.plugins, ...plugins])] });
      }
      const now = this.#services.clock.now();
      const next = this.#move(tx, run, "queued", {
        turns: run.turns + 1, pendingPrompt: text, failureCode: null, failureMessage: null, interruptions: 0, queuedAt: now, finishedAt: null,
      });
      tx.messages.append(id, next.turns, { kind: "user", text, toolName: null, toolUseId: null, status: null }, this.#services.ids.next(), now);
      this.#event(tx, next, "claude.run_queued", by, { turn: next.turns, model: next.model, repositoryId: next.repositoryId });
    });
  }

  /** Sends the gaps a check found back to Claude (ADR-084). */
  returnGaps(id: string, text: string): void {
    this.resume(id, text, [], runtime);
  }

  /** How many times in a row a check sent the run back since the owner last wrote. */
  returns(id: string): number {
    const said = this.#services.uow.run((tx) => tx.messages.list(id, detailMessages, "user").messages);
    return said.length - 1 - said.findLastIndex((m) => !m.text.startsWith(reviewMark));
  }

  /** Claude's last answer. */
  report(id: string): string {
    return this.#services.uow.run((tx) => tx.messages.list(id, detailMessages).messages.findLast((m) => m.kind === "assistant")?.text ?? "");
  }

  /** The worker stops the process after this; the new state is stored first. */
  cancel(id: string): RunSummary {
    return this.#commit(id, (tx) => {
      const run = this.#require(tx, id);
      const next = this.#move(tx, run, "cancelled", { pendingPrompt: null, finishedAt: this.#services.clock.now() });
      this.#event(tx, next, "claude.run_cancelled", owner, {});
    });
  }

  /** For good: the conversation goes, the usage numbers stay. The caller removes the copy of the files first. */
  delete(id: string): void {
    this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      if (isActive(run.status) || run.status === "queued") throw new AppError("INVALID_TRANSITION", "Wait until the run is finished", { reason: "run_busy" });
      tx.runs.delete(id, this.#services.clock.now());
      this.#event(tx, { ...run, version: run.version + 1 }, "claude.run_deleted", owner, {});
    });
    this.onChange(id);
  }

  /**
   * What the app added to the order after it was sent. With `ask` the run stops before Claude is called
   * and waits for the owner (`answer`), so nothing is spent on a guess.
   */
  applyBrief(id: string, brief: TaskBrief, ask: RunPlan["ask"] = undefined): void {
    const series = this.series(id);
    this.#whileActive(id, (tx) => tx.runPlans.put(id, { summary: "", steps: [], plugins: brief.plugins, ...(series ? { series } : {}), ...(brief.task ? { task: brief.task } : {}), ...(ask ? { ask, pluginsDue: true } : {}) }));
    if (brief.title) this.retitle(id, brief.title);
    if (ask) this.interrupted(id, "owner");
  }

  pluginsDue(id: string): boolean {
    return this.#services.uow.run((tx) => tx.runPlans.get(id)?.pluginsDue === true);
  }

  setPlugins(id: string, plugins: string[]): void {
    this.#whileActive(id, (tx) => {
      const { pluginsDue: _due, ...plan } = tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] };
      tx.runPlans.put(id, { ...plan, plugins });
    });
  }

  /** The task of the plan that the agent picked, so that no other run is offered it. */
  setTask(id: string, task: string, title: string | null): void {
    this.#whileActive(id, (tx) => tx.runPlans.put(id, { ...(tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] }), task }));
    if (title) this.retitle(id, title);
  }

  /**
   * The owner's answer before the first turn: the task they picked, their own words, or the order `asWritten`.
   * The run goes back to the queue.
   */
  answer(id: string, answer: string, model: ClaudeModel, task: { id: string; title: string | null; prompt: string } | null = null, asWritten = false): RunSummary {
    return this.#commit(id, (tx) => {
      const run = this.#require(tx, id);
      const plan = tx.runPlans.get(id);
      if (!plan?.ask || run.status !== "interrupted") throw new AppError("INVALID_TRANSITION", "This run is not waiting for an answer");
      const now = this.#services.clock.now();
      const next = this.#move(tx, run, "queued", { ...(task?.title ? { title: task.title } : {}), model, pendingPrompt: "start", queuedAt: now, finishedAt: null });
      const { ask, ...rest } = plan;
      const proposed = ask.guess && (ask.tasks ?? []).slice(0, ask.guess.proposed).some((t) => t.id === task?.id);
      tx.runPlans.put(id, { ...rest, ...(task ? { task: task.id } : {}), ...(ask.guess ? { guess: { kind: ask.guess.kind, accepted: proposed === true } } : {}) });
      if (task || (ask.question && !asWritten)) {
        const own = answer.trim();
        // The card is kept as a message, so a restart before the first answer still has the task.
        const text = task ? [task.prompt, own].filter(Boolean).join("\n\n") : `Pytanie: ${ask.question}\nOdpowiedź: ${own || "zdecyduj sam"}`;
        tx.messages.append(id, next.turns, { kind: "user", text, toolName: null, toolUseId: null, status: null }, this.#services.ids.next(), now);
      }
      this.#event(tx, next, "claude.run_queued", owner, { turn: next.turns, model, repositoryId: next.repositoryId });
    });
  }

  /** The agent's own account of the steps replaces the draft. */
  reportProgress(id: string, steps: PlanStep[]): void {
    this.#services.uow.run((tx) => {
      const plan = tx.runPlans.get(id) ?? { summary: "", plugins: [], steps: [] };
      tx.runPlans.put(id, { ...plan, steps: steps.slice(0, 20) });
    });
    this.onChange(id);
  }

  workspaceOf(id: string): Workspace | null {
    return this.#services.uow.run((tx) => this.#require(tx, id).workspace);
  }

  /** `vaultEnd: undefined` while a turn runs. */
  setVault(id: string, change: { vaultBase?: string; vaultEnd: string | undefined }): void {
    this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      if (!run.workspace) return;
      const { vaultEnd: _old, ...workspace } = run.workspace;
      const { vaultEnd, ...rest } = change;
      tx.runs.update({ ...run, workspace: { ...workspace, ...rest, ...(vaultEnd ? { vaultEnd } : {}) }, version: run.version + 1 });
    });
    this.onChange(id);
  }

  /** Shown in the list of tasks, which cannot ask git about every run. */
  /** `null` when the files may have changed since the checks ran. */
  setVerification(id: string, verification: "passed" | "failed" | null): void {
    const changed = this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      const { verification: before, ...plan } = tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] };
      if (before === (verification ?? undefined)) return false;
      tx.runPlans.put(id, verification ? { ...plan, verification } : plan);
      tx.runs.update({ ...run, version: run.version + 1 });
      return true;
    });
    if (changed) this.onChange(id);
  }

  setReview(id: string, review: Review): void {
    this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      tx.runPlans.put(id, { ...(tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] }), review });
      tx.runs.update({ ...run, version: run.version + 1 });
    });
    this.onChange(id);
  }

  setChanged(id: string, changed: boolean): void {
    const updated = this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      const plan = tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] };
      if (plan.changed === changed) return false;
      tx.runPlans.put(id, { ...plan, changed });
      tx.runs.update({ ...run, version: run.version + 1 });
      return true;
    });
    if (updated) this.onChange(id);
  }

  isCareful(id: string): boolean {
    return this.#services.uow.run((tx) => tx.runPlans.get(id)?.careful === true);
  }

  setDelivery(id: string, delivery: "merged" | "pushed"): void {
    const changed = this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      const plan = tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] };
      if (plan.delivery === delivery) return false;
      tx.runPlans.put(id, { ...plan, delivery });
      tx.runs.update({ ...run, version: run.version + 1 });
      return true;
    });
    if (changed) this.onChange(id);
  }

  /** Everything the owner asked, for a run whose Claude session never started. */
  asked(id: string): string {
    return this.#services.uow.run((tx) => tx.messages.list(id, detailMessages, "user").messages.map((m) => m.text).join("\n\n"));
  }

  /** What Haiku reads before a follow-up; null while Claude has not answered yet, as the whole order is prepared then. */
  conversation(id: string): Conversation | null {
    return this.#services.uow.run((tx) => {
      if (!this.#require(tx, id).externalSessionId) return null;
      const recent = tx.messages.list(id, detailMessages).messages.filter((m) => m.kind === "user" || m.kind === "assistant").slice(-6)
        // The end of an answer holds its question and its proposal.
        .map((m) => (m.kind === "user" && !m.text.startsWith(reviewMark) ? { from: "owner" as const, text: m.text.slice(0, 1_000) } : { from: "agent" as const, text: m.text.slice(-1_500) }));
      return { order: tx.messages.order(id) ?? "", recent, given: tx.runPlans.get(id)?.plugins ?? [] };
    });
  }

  /** The owner's order alone, without what the app added; null once the transcript was purged. */
  order(id: string): string | null {
    return this.#services.uow.run((tx) => tx.messages.order(id));
  }

  hasPlan(id: string): boolean {
    const plan = this.#services.uow.run((tx) => tx.runPlans.get(id));
    return plan !== null && plan !== undefined && !plan.prepareDue;
  }

  series(id: string): Series | null {
    return this.#services.uow.run((tx) => tx.runPlans.get(id)?.series ?? null);
  }

  /** What the run is doing goes on; no other task starts after it. */
  endSeries(id: string): RunSummary {
    if (!this.series(id)) return this.summary(id);
    return this.#commit(id, (tx) => {
      const run = this.#require(tx, id);
      const { series: _series, ...plan } = tx.runPlans.get(id)!;
      tx.runPlans.put(id, plan);
      tx.runs.update({ ...run, version: run.version + 1 });
    });
  }

  plugins(id: string): string[] {
    return this.#services.uow.run((tx) => tx.runPlans.get(id)?.plugins ?? []);
  }

  list(): RunSummary[] {
    return this.#services.uow.run((tx) => tx.runs.listRecent(30).map((run) => this.#summary(tx, run)));
  }

  get(id: string): RunDetail {
    return this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      const { messages, omitted } = tx.messages.list(id, detailMessages);
      return {
        ...this.#summary(tx, run),
        messages,
        messagesOmitted: omitted,
        approvals: tx.approvals.ofRun(id).map(({ actionParamsJson: _a, actionHash: _h, ...approval }) => approval),
      };
    });
  }

  /** The name of the matched task replaces the title cut from the prompt. */
  retitle(id: string, title: string): void {
    const clean = title.replace(/\s+/g, " ").trim().slice(0, titleChars);
    if (clean === "") return;
    const changed = this.#services.uow.run((tx) => {
      const run = tx.runs.get(id);
      if (!run || run.title === clean) return false;
      const next: Run = { ...run, title: clean, version: run.version + 1 };
      tx.runs.update(next);
      this.#event(tx, next, "claude.run_retitled", runtime, {});
      return true;
    });
    if (changed) this.onChange(id);
  }

  /** Where the run's files are, one entry per repository; throws until the first turn created the worktrees. */
  worktrees(id: string): RunRepo[] {
    return this.#services.uow.run((tx) => this.#repos(tx, this.#require(tx, id)));
  }

  /** What `integrate` needs. Refuses while a turn is running, because the agent may still be writing. */
  integrationInfo(id: string): { title: string; repos: RunRepo[] } {
    return this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      if (isActive(run.status) || run.status === "queued") throw new AppError("INVALID_TRANSITION", "Wait until the run is finished", { reason: "run_busy" });
      const { commit } = reportOf(tx.messages.list(id, detailMessages).messages);
      return { title: commit ?? run.title, repos: this.#repos(tx, run) };
    });
  }

  #repos(tx: Transaction, run: Run): RunRepo[] {
    const { worktreePath, branch, baseCommit, workspace } = run;
    if (!worktreePath || !branch || !baseCommit) throw new AppError("NOT_FOUND", "This run has no worktree yet", { id: run.id, reason: "no_worktree" });
    if (workspace) {
      return workspace.repos.map((r) => ({ name: r.name, repositoryPath: r.path, worktreePath: `${worktreePath}/${r.name}`, branch, baseCommit: r.baseCommit! }));
    }
    const repository = tx.repositories.get(run.repositoryId);
    if (!repository?.localPath) throw new AppError("NOT_FOUND", "The repository is not connected", { id: run.repositoryId });
    return [{ name: null, repositoryPath: repository.localPath, worktreePath, branch, baseCommit }];
  }

  /** A line in the conversation written by the app, for any state of the run (for example: changes were merged). */
  note(id: string, text: string): void {
    this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      tx.messages.append(id, run.turns, { kind: "system", text, toolName: null, toolUseId: null, status: null }, this.#services.ids.next(), this.#services.clock.now());
    });
    this.onChange(id);
  }

  summary(id: string): RunSummary {
    return this.#services.uow.run((tx) => this.#summary(tx, this.#require(tx, id)));
  }

  purgeTranscripts(): number {
    const now = this.#services.clock.now();
    return this.#services.uow.run((tx) => {
      const ids = tx.runs.purgeTranscripts(now - transcriptRetentionDays * 86_400_000);
      for (const id of ids) {
        const text = `Treść rozmowy usunięta po ${transcriptRetentionDays} dniach.`;
        tx.messages.append(id, tx.runs.get(id)!.turns, { kind: "system", text, toolName: null, toolUseId: null, status: null }, this.#services.ids.next(), now);
      }
      return ids.length;
    });
  }

  finishedWithWorktree(): { id: string; title: string; repos: RunRepo[] }[] {
    return this.#services.uow.run((tx) => tx.runs.finishedWithWorktree().flatMap((run) => {
      // A disconnected repository is not touched.
      try { return [{ id: run.id, title: run.title, repos: this.#repos(tx, run) }]; } catch { return []; }
    }));
  }

  /** The copy is gone: a later follow-up makes a new one from the current commit. */
  detachWorktree(id: string, reason = "Kopię plików usunięto: nie było w niej niczego, czego nie masz u siebie."): void {
    this.#services.uow.run((tx) => {
      const run = this.#require(tx, id);
      tx.runs.update({ ...run, worktreePath: null, branch: null, baseCommit: null, version: run.version + 1 });
    });
    this.note(id, reason);
  }

  // --- used by the worker ---

  queue(): QueueState {
    return this.#services.uow.run((tx) => tx.queue.get());
  }

  /** Picks the next queued run, unless the queue waits for a limit reset or a run is already active. */
  claimNext(): Run | null {
    const now = this.#services.clock.now();
    const claimed = this.#services.uow.run((tx) => {
      const queue = tx.queue.get();
      if (queue.pausedUntil !== null) {
        if (queue.pausedUntil > now) return null;
        tx.queue.set({ pausedUntil: null, limitType: null }, now);
        this.#queueEvent(tx, "claude.queue_resumed", runtime, { by: "reset" });
      }
      if (tx.runs.activeIds().length > 0) return null;
      const run = tx.runs.nextQueued();
      if (!run) return null;
      const next = this.#move(tx, run, "starting", { startedAt: run.startedAt ?? now, finishedAt: null });
      this.#event(tx, next, "claude.run_started", runtime, { turn: next.turns, resumed: next.externalSessionId !== null });
      return next;
    });
    if (claimed) {
      this.#turnStarts.set(claimed.id, now);
      this.onChange(claimed.id);
    }
    return claimed;
  }

  promptOf(id: string): string {
    return this.#services.uow.run((tx) => tx.runs.promptOf(id) ?? "");
  }

  /** Worktree and branch are fixed once, so every turn of the run works on the same files. */
  attachWorktree(id: string, worktree: { path: string; branch: string; baseCommit: string; repos?: Workspace["repos"] }): void {
    this.#whileActive(id, (tx, run) => {
      const workspace = run.workspace && worktree.repos ? { ...run.workspace, repos: worktree.repos } : run.workspace;
      tx.runs.update({ ...run, workspace, worktreePath: worktree.path, branch: worktree.branch, baseCommit: worktree.baseCommit, version: run.version + 1 });
    });
  }

  markRunning(id: string, sessionId: string): void {
    this.#whileActive(id, (tx, run) => {
      if (run.status !== "starting") return;
      this.#move(tx, run, "running", { externalSessionId: sessionId, pendingPrompt: null });
    });
  }

  /** Blocks on a human: the run waits and keeps its slot. */
  awaitApproval(id: string): void {
    this.#whileActive(id, (tx, run) => {
      if (run.status === "running") this.#move(tx, run, "awaiting_approval", {});
    });
  }

  approvalResolved(id: string): void {
    this.#whileActive(id, (tx, run) => {
      // With several questions open, one answer does not set the run going.
      if (run.status === "awaiting_approval" && !tx.approvals.pending().some((a) => a.runId === id)) this.#move(tx, run, "running", {});
    });
  }

  addMessage(id: string, message: Omit<RunMessage, "position" | "turn" | "createdAt">): void {
    this.#services.uow.run((tx) => {
      const run = tx.runs.get(id);
      if (!run || !isActive(run.status)) return; // a late message of an interrupted or cancelled turn
      tx.messages.append(id, run.turns, message, this.#services.ids.next(), this.#services.clock.now());
    });
    this.onChange(id);
  }

  live(id: string, usage: { inputTokens: number; outputTokens: number }): void {
    if (usage.inputTokens + usage.outputTokens === 0) this.#live.delete(id);
    else this.#live.set(id, { input: usage.inputTokens, output: usage.outputTokens });
    this.onChange(id);
  }

  /** Cost arrives as a total of the whole session, so the turn's cost is the difference to what was reported before. */
  completeTurn(id: string, usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; totalCostMicros: number }, durationMs: number): void {
    this.#live.delete(id);
    this.#whileActive(id, (tx, run) => {
      const turn: UsageTurn = {
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens,
        costMicros: Math.max(0, usage.totalCostMicros - run.cumulative.costMicros), durationMs,
      };
      const now = this.#services.clock.now();
      tx.runUsage.insert({ id: this.#services.ids.next(), runId: id, measuredAt: now, ...turn });
      this.#turnStarts.delete(id);
      const next = this.#move(tx, run, "completed", {
        cumulative: {
          costMicros: Math.max(run.cumulative.costMicros, usage.totalCostMicros),
          inputTokens: run.cumulative.inputTokens + usage.inputTokens, outputTokens: run.cumulative.outputTokens + usage.outputTokens,
        },
        finishedAt: now,
      });
      this.#event(tx, next, "claude.run_completed", agent, { turn: run.turns, inputTokens: turn.inputTokens, outputTokens: turn.outputTokens });
    });
  }

  /**
   * Usage of a turn that did not end with a successful result: interrupted, failed or killed. The tokens were spent all the same,
   * so they count in the run and in the limit counters (ADR-032). Allowed in any state, because the state moves right after.
   */
  addUsage(id: string, usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number }, durationMs = 0): void {
    this.#live.delete(id);
    if (usage.inputTokens + usage.outputTokens === 0) return;
    this.#services.uow.run((tx) => {
      const run = tx.runs.get(id);
      if (!run) return;
      const now = this.#services.clock.now();
      // A turn that was killed reports no duration, so it is measured here.
      const worked = durationMs || Math.max(0, now - (this.#turnStarts.get(id) ?? now));
      this.#turnStarts.delete(id);
      tx.runUsage.insert({ id: this.#services.ids.next(), runId: id, measuredAt: now, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens, costMicros: 0, durationMs: worked });
      tx.runs.update({
        ...run, version: run.version + 1,
        cumulative: { ...run.cumulative, inputTokens: run.cumulative.inputTokens + usage.inputTokens, outputTokens: run.cumulative.outputTokens + usage.outputTokens },
      });
    });
  }

  fail(id: string, code: RunFailureCode, message: string): void {
    this.#whileActive(id, (tx, run) => {
      const next = this.#move(tx, run, "failed", { failureCode: code, failureMessage: message.slice(0, 1000), pendingPrompt: null, finishedAt: this.#services.clock.now() });
      this.#event(tx, next, "claude.run_failed", runtime, { code });
    });
    this.onFail(id, code);
  }

  /** Stopped by the owner or by shutdown: the owner may continue with one click. */
  interrupted(id: string, by: "owner" | "shutdown" | "runtime_lost"): void {
    this.#whileActive(id, (tx, run) => {
      const interruptions = run.interruptions + (by === "runtime_lost" ? 1 : 0);
      if (interruptions >= maxRunInterruptions) {
        const next = this.#move(tx, run, "failed", {
          failureCode: "INTERRUPTED", failureMessage: `The app stopped ${interruptions} times during this run`, interruptions, pendingPrompt: null,
          finishedAt: this.#services.clock.now(),
        });
        this.#event(tx, next, "claude.run_failed", runtime, { code: "INTERRUPTED" });
        return;
      }
      const next = this.#move(tx, run, "interrupted", { interruptions, pendingPrompt: null, finishedAt: this.#services.clock.now() });
      this.#event(tx, next, "claude.run_interrupted", by === "owner" ? owner : runtime, { by });
    });
  }

  /** The usage limit stopped the turn: the run waits in the queue and continues after the reset. */
  requeueForLimit(id: string): void {
    this.#whileActive(id, (tx, run) => {
      const next = this.#move(tx, run, "queued", { pendingPrompt: continuePrompt, finishedAt: null, queuedAt: this.#services.clock.now() });
      this.#event(tx, next, "claude.run_interrupted", runtime, { by: "usage_limit" });
    });
  }

  /** The turn ran out of steps: the run goes on by itself, before anything queued later. False once it did so too often in a row. */
  continueTurn(id: string): boolean {
    let goesOn = false;
    this.#whileActive(id, (tx, run) => {
      const plan = tx.runPlans.get(id) ?? { summary: "", steps: [], plugins: [] };
      const continued = (plan.continued ?? 0) + 1;
      if (continued > maxContinuations) return;
      goesOn = true;
      tx.runPlans.put(id, { ...plan, continued });
      const next = this.#move(tx, run, "queued", { pendingPrompt: continuePrompt, finishedAt: null });
      this.#event(tx, next, "claude.run_interrupted", runtime, { by: "max_turns" });
    });
    if (goesOn) this.note(id, "Claude doszedł do limitu kroków w jednej turze, więc aplikacja sama kazała mu kontynuować.");
    return goesOn;
  }

  /** At start no run can be active, so such rows were left by a runtime that died. */
  recoverInterrupted(): void {
    for (const id of this.#services.uow.run((tx) => tx.runs.activeIds())) this.interrupted(id, "runtime_lost");
    // A check that the app's end cut off did not happen.
    for (const run of this.list()) if (run.plan?.review?.state === "running") this.setReview(run.id, { state: "error", gaps: [], owner: [] });
  }

  pauseQueue(until: number, limitType: string | null): void {
    this.#services.uow.run((tx) => {
      tx.queue.set({ pausedUntil: until, limitType }, this.#services.clock.now());
      this.#queueEvent(tx, "claude.queue_paused", runtime, { until, limitType });
    });
    this.onQueueChange();
  }

  resumeQueue(): void {
    this.#services.uow.run((tx) => {
      if (tx.queue.get().pausedUntil === null) return;
      tx.queue.set({ pausedUntil: null, limitType: null }, this.#services.clock.now());
      this.#queueEvent(tx, "claude.queue_resumed", owner, { by: "owner" });
    });
    this.onQueueChange();
  }

  #summary(tx: Transaction, run: Run): RunSummary {
    const repository = tx.repositories.get(run.repositoryId);
    const usage = tx.runUsage.ofRun(run.id);
    const paused = run.status === "queued" && (tx.queue.get().pausedUntil ?? 0) > this.#services.clock.now();
    return {
      id: run.id, repositoryId: run.repositoryId, repositoryName: run.workspace?.project ?? repository?.name ?? "", title: run.title, model: run.model,
      plan: tx.runPlans.get(run.id),
      status: run.status, turns: run.turns, branch: run.branch, worktreePath: run.worktreePath, failureCode: run.failureCode,
      failureMessage: run.failureMessage, waitingFor: paused ? "usage_limit" : null, pendingApprovals: tx.approvals.pendingCount(run.id),
      tokens: {
        input: usage.inputTokens + (this.#live.get(run.id)?.input ?? 0), output: usage.outputTokens + (this.#live.get(run.id)?.output ?? 0),
        source: "provider_reported",
      },
      queuedAt: run.queuedAt, startedAt: run.startedAt, finishedAt: run.finishedAt, version: run.version,
      workMs: usage.durationMs, turnStartedAt: isActive(run.status) ? this.#turnStarts.get(run.id) ?? null : null,
    };
  }

  #whileActive(id: string, work: (tx: Transaction, run: Run) => void): void {
    const changed = this.#services.uow.run((tx) => {
      const run = tx.runs.get(id);
      if (!run || !isActive(run.status)) return false; // interrupted, cancelled or failed in the meantime
      work(tx, run);
      return true;
    });
    if (changed) this.onChange(id);
  }

  #commit(id: string, work: (tx: Transaction) => void): RunSummary {
    const result = this.#services.uow.run((tx) => {
      work(tx);
      return this.#summary(tx, this.#require(tx, id));
    });
    this.onChange(id);
    return result;
  }

  #require(tx: Transaction, id: string): Run {
    const run = tx.runs.get(id);
    if (!run) throw new AppError("NOT_FOUND", "No such run", { id });
    return run;
  }

  #move(tx: Transaction, run: Run, status: Run["status"], change: Partial<Run>): Run {
    if (!runTransitions[run.status].includes(status)) {
      throw new AppError("INVALID_TRANSITION", `A run cannot go from ${run.status} to ${status}`, { from: run.status, to: status });
    }
    const next: Run = { ...run, ...change, status, version: run.version + 1 };
    tx.runs.update(next);
    return next;
  }

  #event(tx: Transaction, run: Run, eventType: string, source: EventSource, payload: object): void {
    const now = this.#services.clock.now();
    tx.events.append({
      id: this.#services.ids.next(), eventType, eventVersion: 1, occurredAt: now, recordedAt: now, source,
      entity: { type: "agent_run", id: run.id, version: run.version }, projectId: null, correlationId: run.id, causationId: null,
      executionId: run.id, idempotencyKey: null, payload, evidenceIds: [],
    } satisfies Omit<DomainEvent, "seq">);
  }

  #queueEvent(tx: Transaction, eventType: string, source: EventSource, payload: object): void {
    const now = this.#services.clock.now();
    const id = this.#services.ids.next();
    tx.events.append({
      id, eventType, eventVersion: 1, occurredAt: now, recordedAt: now, source, entity: { type: "claude_queue", id, version: 1 },
      projectId: null, correlationId: id, causationId: null, executionId: null, idempotencyKey: null, payload, evidenceIds: [],
    });
  }
}

const isActive = (status: Run["status"]): status is Active => status === "starting" || status === "running" || status === "awaiting_approval";
const titleOf = (prompt: string) => (prompt.split("\n").find((line) => line.trim()) ?? prompt).trim().slice(0, titleChars);
