import { modelOutputJsonSchema } from "@command-center/contracts";
import { errorMessage } from "../errors.ts";
import { LocalModelError, type LocalModel } from "../ports.ts";
import type { Job } from "./job.ts";
import type { JobService } from "./jobs.ts";
import { buildPrompt, buildResult, modelOptions, parseModelOutput, retryMessage } from "./prompts.ts";

const maxAttempts = 2; // blueprint 7.2: invalid output is retried once
/** The slowest S4 sample took 163 s. Loading the model and a busy machine need a margin. */
const timeoutMs = 600_000;

/** Runs queued jobs one at a time: 16 GB of memory fit one model. */
export class JobWorker {
  readonly #jobs: JobService;
  readonly #model: LocalModel;
  readonly #modelName: () => string;
  readonly #isUsable: () => boolean;
  readonly #onProviderLost: () => void;
  #current: { id: string; abort: AbortController } | null = null;
  #active = false;
  #stopped = false;

  constructor(options: {
    jobs: JobService;
    model: LocalModel;
    modelName: () => string;
    /** False while Ollama is down or the model is missing; queued jobs then wait. */
    isUsable: () => boolean;
    onProviderLost: () => void;
  }) {
    this.#jobs = options.jobs;
    this.#model = options.model;
    this.#modelName = options.modelName;
    this.#isUsable = options.isUsable;
    this.#onProviderLost = options.onProviderLost;
  }

  wake(): void {
    if (this.#active || this.#stopped) return;
    this.#active = true;
    void this.#run();
  }

  /** Stops generation for a job that is no longer wanted. The job's new state is already stored. */
  abort(id: string): void {
    if (this.#current?.id === id) this.#current.abort.abort();
  }

  /** Synchronous, because the database closes right afterwards. */
  stop(): void {
    this.#stopped = true;
    if (!this.#current) return;
    this.#jobs.requeue(this.#current.id, "shutdown");
    this.#current.abort.abort();
  }

  async #run(): Promise<void> {
    try {
      while (!this.#stopped && this.#isUsable()) {
        const job = this.#jobs.claimNext();
        if (!job) return;
        await this.#execute(job);
      }
    } finally {
      this.#active = false; // in the same tick as the last look at the queue, so no wake() gets lost
    }
  }

  async #execute(job: Job): Promise<void> {
    const abort = new AbortController();
    this.#current = { id: job.id, abort };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, timeoutMs);
    try {
      await this.#attempt(job, abort.signal);
    } catch (error) {
      if (this.#stopped) return; // already requeued, and the database may be closed
      if (timedOut) this.#jobs.fail(job.id, "TIMEOUT", `No answer within ${timeoutMs / 60_000} minutes`);
      else if (abort.signal.aborted) return; // cancelled, skipped or rerouted
      else if (error instanceof LocalModelError && error.kind === "unavailable") {
        this.#onProviderLost(); // first, so the job is not claimed again at once
        this.#jobs.requeue(job.id, "provider_lost");
      } else this.#jobs.fail(job.id, "EXECUTION_FAILED", errorMessage(error));
    } finally {
      clearTimeout(timer);
      this.#current = null;
    }
  }

  async #attempt(job: Job, signal: AbortSignal): Promise<void> {
    const { messages, shortened } = buildPrompt(job.task, this.#jobs.input(job.id), job.facts);
    const model = this.#modelName();
    let problems: string[] = [];
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const answer = await this.#model.chat({
        model,
        messages: attempt === 1 ? messages : [...messages, retryMessage(problems)],
        format: modelOutputJsonSchema(job.task),
        think: modelOptions.think,
        options: {
          num_ctx: modelOptions.num_ctx, num_predict: modelOptions.num_predict, temperature: modelOptions.temperature,
          seed: job.version * maxAttempts + attempt, // a retry with the same seed would repeat the same answer
        },
      }, signal);
      if (this.#stopped) return;
      this.#jobs.recordAttempt(job.id, model, answer.usage);
      const parsed = parseModelOutput(job.task, answer.content, answer.doneReason);
      if (parsed.ok) return this.#jobs.complete(job.id, buildResult(job.task, parsed.value, job.facts), shortened);
      problems = parsed.problems;
      if (signal.aborted) return;
    }
    this.#jobs.fail(job.id, "INVALID_OUTPUT", problems.join("; "));
  }
}
