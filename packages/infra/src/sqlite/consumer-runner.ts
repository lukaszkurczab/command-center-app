import type { ConsumerStatus } from "@command-center/contracts";
import { AppError, type Clock, errorMessage, type EventConsumer, nextRetryDelay } from "@command-center/core";
import type { Logger } from "../logger.ts";
import type { Database } from "./database.ts";
import type { SqliteUnitOfWork } from "./stores.ts";

const batchSize = 100;

/**
 * Delivers the event log to in-process consumers (ADR-015). Each consumer advances on its own, so a
 * stuck one never blocks the others. The effect and the checkpoint commit together.
 */
export class ConsumerRunner {
  readonly #db: Database;
  readonly #uow: SqliteUnitOfWork;
  readonly #consumers: readonly EventConsumer[];
  readonly #clock: Clock;
  readonly #logger: Logger;
  readonly #onStatusChange: () => void;
  readonly #onProcessed: (consumer: string) => void;
  readonly #retryTimers = new Map<string, NodeJS.Timeout>();
  #scheduled: NodeJS.Immediate | undefined;
  #running = false;

  constructor(options: {
    db: Database;
    uow: SqliteUnitOfWork;
    consumers: readonly EventConsumer[];
    clock: Clock;
    logger: Logger;
    onStatusChange?: () => void;
    onProcessed?: (consumer: string) => void;
  }) {
    this.#db = options.db;
    this.#uow = options.uow;
    this.#consumers = options.consumers;
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#onStatusChange = options.onStatusChange ?? (() => {});
    this.#onProcessed = options.onProcessed ?? (() => {});
  }

  start(): void {
    this.#running = true;
    for (const { name } of this.#consumers) {
      this.#db.run("INSERT INTO consumer_checkpoints (consumer, last_seq) VALUES (?, 0) ON CONFLICT DO NOTHING", name);
    }
    this.#uow.onEventsCommitted = () => this.wake();
    this.wake();
  }

  stop(): void {
    this.#running = false;
    if (this.#scheduled) clearImmediate(this.#scheduled);
    this.#scheduled = undefined;
    for (const timer of this.#retryTimers.values()) clearTimeout(timer);
    this.#retryTimers.clear();
  }

  wake(): void {
    if (!this.#running || this.#scheduled) return;
    this.#scheduled = setImmediate(() => {
      this.#scheduled = undefined;
      // Batches keep the event loop responsive to heartbeats during a long catch-up.
      const unfinished = this.#consumers.map((c) => this.#drain(c, batchSize)).some(Boolean);
      if (unfinished) this.wake();
    });
  }

  status(): ConsumerStatus[] {
    return this.#consumers.map(({ name }) => {
      const failure = this.#failure(name);
      return {
        name,
        lastSeq: this.#checkpoint(name),
        status: !failure ? "ok" : failure.nextRetryAt === null ? "stuck" : "retrying",
        lastError: failure?.lastError ?? null,
      };
    });
  }

  /** Gives a stuck consumer a new set of attempts. */
  retry(name: string): void {
    if (!this.#consumers.some((c) => c.name === name)) throw new AppError("CONSUMER_UNKNOWN", "No such consumer", { name });
    this.#db.run("UPDATE consumer_failures SET attempts = 0, next_retry_at = ? WHERE consumer = ?", this.#clock.now(), name);
    this.wake();
  }

  /** Returns true when the limit was hit before the consumer caught up. */
  #drain(consumer: EventConsumer, limit: number): boolean {
    for (let done = 0; done < limit; done++) {
      const failure = this.#failure(consumer.name);
      if (failure) {
        if (failure.nextRetryAt === null) return false;
        const wait = failure.nextRetryAt - this.#clock.now();
        if (wait > 0) {
          this.#scheduleRetry(consumer.name, wait);
          return false;
        }
      }
      const next = this.#uow.events.nextAfter(this.#checkpoint(consumer.name), consumer.eventTypes);
      if (!next) return false;
      try {
        this.#uow.run((tx) => {
          consumer.handle(next.parse(), tx);
          this.#db.run("UPDATE consumer_checkpoints SET last_seq = ? WHERE consumer = ?", next.seq, consumer.name);
          this.#db.run("DELETE FROM consumer_failures WHERE consumer = ?", consumer.name);
        });
        if (failure) this.#onStatusChange();
        this.#onProcessed(consumer.name);
      } catch (error) {
        this.#recordFailure(consumer.name, next.seq, (failure?.attempts ?? 0) + 1, error);
        this.#onStatusChange();
      }
    }
    return true;
  }

  #recordFailure(name: string, seq: number, attempts: number, error: unknown): void {
    const delay = nextRetryDelay(attempts);
    this.#db.run(
      `INSERT INTO consumer_failures (consumer, seq, attempts, last_error, next_retry_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (consumer) DO UPDATE SET seq = excluded.seq, attempts = excluded.attempts,
         last_error = excluded.last_error, next_retry_at = excluded.next_retry_at`,
      name, seq, attempts, errorMessage(error).slice(0, 2000), delay === null ? null : this.#clock.now() + delay,
    );
    this.#logger[delay === null ? "error" : "warn"]("consumer failed", { consumer: name, seq, attempts, stuck: delay === null, error });
  }

  #scheduleRetry(name: string, delay: number): void {
    clearTimeout(this.#retryTimers.get(name));
    this.#retryTimers.set(name, setTimeout(() => this.wake(), delay));
  }

  #checkpoint(name: string): number {
    return Number(this.#db.get("SELECT last_seq FROM consumer_checkpoints WHERE consumer = ?", name)?.["last_seq"] ?? 0);
  }

  #failure(name: string): { attempts: number; lastError: string; nextRetryAt: number | null } | null {
    const row = this.#db.get("SELECT attempts, last_error, next_retry_at FROM consumer_failures WHERE consumer = ?", name);
    if (!row) return null;
    const nextRetryAt = row["next_retry_at"];
    return {
      attempts: Number(row["attempts"]),
      lastError: String(row["last_error"]),
      nextRetryAt: nextRetryAt === null ? null : Number(nextRetryAt),
    };
  }
}
