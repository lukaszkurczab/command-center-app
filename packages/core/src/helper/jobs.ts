import type {
  DomainEvent, Escalation, EventSource, HelperResult, JobDetail, JobFailureCode, JobStatus, JobSummary, RoutingDecision, SubmitJob,
  WorkProvider,
} from "@command-center/contracts";
import { contentRetentionDays } from "@command-center/contracts";
import { AppError } from "../errors.ts";
import type { GitInspector, InputReader, Services, Transaction } from "../ports.ts";
import { extractFacts } from "./extraction.ts";
import { type Job, jobTransitions, type LocalUsage } from "./job.ts";
import { promptVersion } from "./prompts.ts";
import { override, route } from "./router.ts";
import { replacementChars } from "./savings.ts";

/** A job that keeps bringing Ollama or the runtime down must not do so forever. */
const maxInterruptions = 3;
const dayMs = 86_400_000;

const owner: EventSource = { type: "user", id: "owner" };
const runtime: EventSource = { type: "system", id: "runtime" };

/**
 * Owns every state change of a helper job. Each one writes the row and its event in one transaction, so
 * the database always knows more than the worker: a late answer to a cancelled job finds no running job.
 */
export class JobService {
  readonly #services: Services;
  readonly #input: InputReader;
  readonly #git: GitInspector;
  /** Called after every committed change. */
  onChange: (id: string) => void = () => {};

  constructor(services: Services, input: InputReader, git: GitInspector) {
    this.#services = services;
    this.#input = input;
    this.#git = git;
  }

  async submit(request: SubmitJob): Promise<JobSummary> {
    const { text, title } = this.#input.read(request.source);
    const repository = request.repositoryId ? this.#repository(request.repositoryId) : null;
    const gitPath = repository?.localPath;
    const changed = request.task === "summarize_run" && gitPath ? await this.#git.changedFiles(gitPath) : null;
    const now = this.#services.clock.now();
    const decision = request.provider && request.provider !== route(request.task, now).provider
      ? override(request.provider, now)
      : route(request.task, now);
    const job: Job = {
      id: this.#services.ids.next(),
      task: request.task,
      title,
      repositoryId: repository?.id ?? null,
      inputChars: text.length,
      facts: { ...extractFacts(text), changedFiles: changed?.files ?? null, omittedChangedFiles: changed?.omitted ?? 0 },
      status: decision.provider === "ollama" ? "queued" : "awaiting_claude",
      attempts: 0,
      interruptions: 0,
      promptVersion,
      inputShortened: false,
      result: null,
      failureCode: null,
      failureMessage: null,
      queuedAt: now,
      startedAt: null,
      finishedAt: null,
      contentPurgedAt: null,
      version: 1,
    };
    return this.#commit(job.id, (tx) => {
      tx.jobs.insert(job, text);
      this.#route(tx, job, decision);
      this.#event(tx, job, "helper.job_queued", owner, routingPayload(decision));
      if (job.status === "awaiting_claude") this.#propose(tx, job, "owner_override", owner);
    });
  }

  list(): JobSummary[] {
    return this.#services.uow.run((tx) => tx.jobs.listRecent(60).map((job) => summary(tx, job)));
  }

  get(id: string): JobDetail {
    return this.#services.uow.run((tx) => {
      const job = this.#require(tx, id);
      return {
        ...summary(tx, job),
        facts: job.facts,
        inputShortened: job.inputShortened,
        result: job.result,
        failureMessage: job.failureMessage,
        routingHistory: tx.routing.history(id),
        usage: tx.usage.ofJob(id),
        model: tx.usage.modelOfJob(id),
      };
    });
  }

  reroute(id: string, provider: WorkProvider): JobSummary {
    return this.#commit(id, (tx) => {
      const job = this.#require(tx, id);
      if (tx.routing.current(id).provider === provider && job.status !== "failed") return;
      assertContent(job);
      const now = this.#services.clock.now();
      const decision = override(provider, now);
      const next = this.#move(tx, job, provider === "ollama" ? "queued" : "awaiting_claude", reset(now));
      this.#route(tx, next, decision);
      this.#event(tx, next, "helper.job_rerouted", owner, routingPayload(decision));
      if (provider === "ollama") this.#dismiss(tx, id);
      else this.#propose(tx, next, "owner_override", owner);
    });
  }

  cancel(id: string): JobSummary {
    return this.#end(id, "cancelled", "helper.job_cancelled");
  }

  skip(id: string): JobSummary {
    return this.#end(id, "skipped", "helper.job_skipped");
  }

  /** Runs a failed job locally again. */
  retry(id: string): JobSummary {
    return this.#commit(id, (tx) => {
      const job = this.#require(tx, id);
      if (job.status !== "failed") throw invalid(job.status, "queued");
      assertContent(job);
      const next = this.#move(tx, job, "queued", reset(this.#services.clock.now()));
      this.#event(tx, next, "helper.job_requeued", owner, { reason: "owner" });
      this.#dismiss(tx, id);
    });
  }

  dismissEscalation(id: string): JobSummary {
    return this.#commit(id, (tx) => {
      const job = this.#require(tx, id);
      if (tx.escalations.ofJob(id)?.status !== "pending") throw new AppError("NOT_FOUND", "No pending proposal", { id });
      this.#dismiss(tx, id);
      if (job.status === "awaiting_claude") {
        this.#event(tx, this.#move(tx, job, "cancelled", { finishedAt: this.#services.clock.now() }), "helper.job_cancelled", owner);
      }
    });
  }

  // --- used by the worker ---

  claimNext(): Job | null {
    const now = this.#services.clock.now();
    const claimed = this.#services.uow.run((tx) => {
      const job = tx.jobs.nextQueued();
      if (!job) return null;
      const next = this.#move(tx, job, "running", { startedAt: now });
      this.#event(tx, next, "helper.job_started", runtime);
      return next;
    });
    if (claimed) this.onChange(claimed.id);
    return claimed;
  }

  input(id: string): string {
    return this.#services.uow.run((tx) => tx.jobs.input(id));
  }

  /** Every attempt costs local tokens, also a rejected one. */
  recordAttempt(id: string, model: string, usage: LocalUsage): void {
    this.#services.uow.run((tx) => {
      const now = this.#services.clock.now();
      tx.usage.insert({ id: this.#services.ids.next(), jobId: id, model, ...usage, source: "local_runtime", measuredAt: now });
      const job = this.#require(tx, id);
      if (job.status === "running") tx.jobs.setAttempts(id, job.attempts + 1);
    });
  }

  complete(id: string, result: HelperResult, inputShortened: boolean): void {
    this.#whileRunning(id, (tx, job) => {
      const next = this.#move(tx, job, "completed", { result, inputShortened, finishedAt: this.#services.clock.now() });
      const usage = tx.usage.ofJob(id);
      this.#event(tx, next, "helper.job_completed", runtime, {
        localInputTokens: usage?.inputTokens ?? 0,
        localOutputTokens: usage?.outputTokens ?? 0,
        originalChars: job.inputChars,
        replacementChars: replacementChars(result, job.facts),
      });
    });
  }

  /** Records the failure and proposes Claude; nothing is sent there (ADR-024). */
  fail(id: string, code: JobFailureCode, message: string): void {
    this.#whileRunning(id, (tx, job) => this.#fail(tx, job, code, message));
  }

  /** Puts an interrupted job back. Only an orderly shutdown does not count against it. */
  requeue(id: string, reason: "shutdown" | "runtime_lost" | "provider_lost"): void {
    this.#whileRunning(id, (tx, job) => {
      const interruptions = job.interruptions + (reason === "shutdown" ? 0 : 1);
      if (interruptions >= maxInterruptions) {
        const code = reason === "provider_lost" ? "PROVIDER_UNAVAILABLE" : "INTERRUPTED";
        this.#fail(tx, job, code, `Interrupted ${interruptions} times`);
        return;
      }
      const next = this.#move(tx, job, "queued", { interruptions, startedAt: null, attempts: 0 });
      this.#event(tx, next, "helper.job_requeued", runtime, { reason });
    });
  }

  /** At start no job can be running, so such rows were left by a runtime that died. */
  recoverInterrupted(): void {
    for (const id of this.#services.uow.run((tx) => tx.jobs.runningIds())) this.requeue(id, "runtime_lost");
  }

  /**
   * Deletes the content of old jobs and returns their number. A job that still waits cannot run without its
   * content, so it is cancelled. Decisions and usage stay.
   */
  purgeExpired(): number {
    const now = this.#services.clock.now();
    const expired = this.#services.uow.run((tx) => tx.jobs.expiredIds(now - contentRetentionDays * dayMs));
    for (const id of expired) {
      this.#commit(id, (tx) => {
        let job = this.#require(tx, id);
        if (job.status === "queued" || job.status === "awaiting_claude") {
          job = this.#move(tx, job, "cancelled", { finishedAt: now });
          this.#event(tx, job, "helper.job_cancelled", runtime);
        }
        this.#dismiss(tx, id, runtime);
        tx.jobs.purgeContent(id, now);
        this.#event(tx, this.#require(tx, id), "helper.content_purged", runtime, { retentionDays: contentRetentionDays });
      });
    }
    return expired.length;
  }

  /** For good: the content goes, the decisions and usage stay. A job that still waits is cancelled first. */
  delete(id: string): void {
    const now = this.#services.clock.now();
    this.#services.uow.run((tx) => {
      let job = this.#require(tx, id);
      if (job.status === "running") throw new AppError("INVALID_TRANSITION", "Cancel the job first", { reason: "job_busy" });
      if (job.status === "queued" || job.status === "awaiting_claude") {
        job = this.#move(tx, job, "cancelled", { finishedAt: now });
        this.#event(tx, job, "helper.job_cancelled", owner);
      }
      this.#dismiss(tx, id);
      tx.jobs.purgeContent(id, now);
      this.#event(tx, this.#require(tx, id), "helper.job_deleted", owner);
      tx.jobs.hide(id, now);
    });
    this.onChange(id);
  }

  #end(id: string, status: "cancelled" | "skipped", eventType: string): JobSummary {
    return this.#commit(id, (tx) => {
      const job = this.#require(tx, id);
      if (status === "skipped" && job.task !== "summarize_context") throw new AppError("VALIDATION", "Only a context summary can be skipped");
      this.#event(tx, this.#move(tx, job, status, { finishedAt: this.#services.clock.now() }), eventType, owner);
      this.#dismiss(tx, id);
    });
  }

  #fail(tx: Transaction, job: Job, code: JobFailureCode, message: string): void {
    const next = this.#move(tx, job, "failed", {
      failureCode: code, failureMessage: message.slice(0, 1000), finishedAt: this.#services.clock.now(),
    });
    this.#event(tx, next, "helper.job_failed", runtime, { code });
    this.#propose(tx, next, code, runtime);
  }

  #whileRunning(id: string, work: (tx: Transaction, job: Job) => void): void {
    const changed = this.#services.uow.run((tx) => {
      const job = tx.jobs.get(id);
      if (job?.status !== "running") return false; // cancelled, skipped or rerouted in the meantime
      work(tx, job);
      return true;
    });
    if (changed) this.onChange(id);
  }

  #commit(id: string, work: (tx: Transaction) => void): JobSummary {
    const result = this.#services.uow.run((tx) => {
      work(tx);
      return summary(tx, this.#require(tx, id));
    });
    this.onChange(id);
    return result;
  }

  #require(tx: Transaction, id: string): Job {
    const job = tx.jobs.get(id);
    if (!job) throw new AppError("NOT_FOUND", "No such job", { id });
    return job;
  }

  #repository(id: string) {
    const repository = this.#services.uow.run((tx) => tx.repositories.get(id));
    if (!repository || repository.disconnectedAt !== null) throw new AppError("NOT_FOUND", "Repository is not connected", { id });
    return repository;
  }

  #move(tx: Transaction, job: Job, status: JobStatus, change: Partial<Job>): Job {
    if (!jobTransitions[job.status].includes(status)) throw invalid(job.status, status);
    const next: Job = { ...job, ...change, status, version: job.version + 1 };
    tx.jobs.update(next);
    return next;
  }

  #route(tx: Transaction, job: Job, decision: RoutingDecision): void {
    tx.routing.insert(this.#services.ids.next(), job.id, job.task, decision);
  }

  #propose(tx: Transaction, job: Job, reason: Escalation["reason"], source: EventSource): void {
    if (tx.escalations.ofJob(job.id)?.status === "pending") return;
    const now = this.#services.clock.now();
    const escalation: Escalation = { id: this.#services.ids.next(), reason, status: "pending", createdAt: now, decidedAt: null };
    tx.escalations.insert(job.id, escalation);
    this.#append(tx, "helper.escalation_proposed", source, { type: "escalation", id: escalation.id, version: 1 }, { jobId: job.id, reason });
  }

  #dismiss(tx: Transaction, jobId: string, source = owner): void {
    const escalation = tx.escalations.ofJob(jobId);
    if (escalation?.status !== "pending") return;
    tx.escalations.dismiss(escalation.id, this.#services.clock.now());
    this.#append(tx, "helper.escalation_dismissed", source, { type: "escalation", id: escalation.id, version: 2 }, { jobId });
  }

  #event(tx: Transaction, job: Job, eventType: string, source: EventSource, payload: object = {}): void {
    this.#append(tx, eventType, source, { type: "helper_job", id: job.id, version: job.version }, { task: job.task, ...payload }, job.id);
  }

  /** All events of one job share its id as correlation id. */
  #append(tx: Transaction, eventType: string, source: EventSource, entity: DomainEvent["entity"], payload: object, jobId?: string): void {
    const now = this.#services.clock.now();
    tx.events.append({
      id: this.#services.ids.next(), eventType, eventVersion: 1, occurredAt: now, recordedAt: now, source, entity, projectId: null,
      correlationId: jobId ?? (payload as { jobId: string }).jobId, causationId: null, executionId: null, idempotencyKey: null,
      payload, evidenceIds: [],
    });
  }
}

function assertContent(job: Job): void {
  if (job.contentPurgedAt !== null) throw new AppError("VALIDATION", "The content was deleted", { reason: "content_purged" });
}

const reset = (now: number): Partial<Job> => ({
  attempts: 0, interruptions: 0, failureCode: null, failureMessage: null, queuedAt: now, startedAt: null, finishedAt: null,
});
const routingPayload = ({ provider, rule, decidedBy }: RoutingDecision) => ({ provider, rule, decidedBy });
const invalid = (from: JobStatus, to: JobStatus) =>
  new AppError("INVALID_TRANSITION", `A job cannot go from ${from} to ${to}`, { from, to });

function summary(tx: Transaction, job: Job): JobSummary {
  const {
    id, task, title, repositoryId, inputChars, status, attempts, failureCode, queuedAt, startedAt, finishedAt, contentPurgedAt, version,
  } = job;
  return {
    id, task, title, repositoryId, inputChars, status, attempts, failureCode, queuedAt, startedAt, finishedAt, contentPurgedAt, version,
    runId: tx.runHelpers.ofJob(id)?.runId ?? null,
    routing: tx.routing.current(id),
    escalation: tx.escalations.ofJob(id),
  };
}
