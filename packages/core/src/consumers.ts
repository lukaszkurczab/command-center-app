import type { DomainEvent } from "@command-center/contracts";
import type { IdGenerator, Transaction } from "./ports.ts";

export interface EventConsumer {
  name: string;
  /** Event types the consumer handles, or "all". */
  eventTypes: readonly string[] | "all";
  /**
   * Runs in the same transaction that advances the checkpoint, so it must be synchronous and
   * may only touch the database. Effects must be idempotent.
   */
  handle(event: DomainEvent, tx: Transaction): void;
}

export const maxRetries = 5;
const firstRetryMs = 1_000;

/** `attempts` counts failed executions so far. Returns null when the consumer is stuck. */
export function nextRetryDelay(attempts: number): number | null {
  return attempts > maxRetries ? null : firstRetryMs * 2 ** (attempts - 1);
}

/** Mirrors every domain event into the audit trail. */
export function createAuditConsumer(ids: IdGenerator): EventConsumer {
  return {
    name: "audit",
    eventTypes: "all",
    handle(event, tx) {
      tx.audit.insert({
        id: ids.next(),
        recordedAt: event.recordedAt,
        actorType: event.source.type,
        actorId: event.source.id,
        action: event.eventType,
        entityType: event.entity.type,
        entityId: event.entity.id,
        correlationId: event.correlationId,
        eventSeq: event.seq,
        details: {},
      });
    },
  };
}
