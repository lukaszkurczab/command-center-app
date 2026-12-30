import { tr } from "@command-center/contracts";
import type { ClaudeStatus, UsageDay, UsageRow } from "@command-center/contracts";
import type { Preflight, QuotaSnapshot, Services } from "../ports.ts";

const source = { type: "system", id: "runtime" } as const;
const fiveHoursMs = 5 * 3_600_000;
const sevenDaysMs = 7 * 86_400_000;
/** The window asks every two minutes, so a reading this old means the asking stopped working. */
const staleAfterMs = 10 * 60_000;

/** What the dashboard shows about Claude Code: the installation, the queue and the limit, each with its source. */
export class ClaudeStatusService {
  readonly #services: Services;
  /** Called after the provider, the queue or the quota changed. */
  onChange: () => void = () => {};
  /** Why the last attempt to read the limit gave nothing; null after a good one. */
  #quotaError: string | null = null;

  constructor(services: Services) {
    this.#services = services;
  }

  /** Keeps the last check in `agent_providers` and records a change as an event (blueprint 5.3). */
  recordPreflight(result: Preflight): void {
    const now = this.#services.clock.now();
    const next = result.ok
      ? { status: "connected" as const, reason: null, subscriptionType: result.subscriptionType, detectedVersion: result.version }
      : {
          status: result.reason === "check_failed" ? ("degraded" as const) : ("disconnected" as const), reason: result.reason,
          subscriptionType: null, detectedVersion: null,
        };
    const changed = this.#services.uow.run((tx) => {
      const stored = tx.claudeProvider.get();
      const same = stored && stored.status === next.status && stored.reason === next.reason && stored.subscriptionType === next.subscriptionType;
      const id = stored?.id ?? this.#services.ids.next();
      const version = (stored?.version ?? 0) + (same ? 0 : 1);
      const detectedVersion = next.detectedVersion ?? stored?.detectedVersion ?? null;
      tx.claudeProvider.save({ id, version: Math.max(version, 1), ...next, detectedVersion }, now);
      if (same) return false;
      const eventId = this.#services.ids.next();
      tx.events.append({
        id: eventId, eventType: `agent.provider_${next.status}`, eventVersion: 1, occurredAt: now, recordedAt: now, source,
        entity: { type: "agent_provider", id, version: Math.max(version, 1) }, projectId: null, correlationId: eventId, causationId: null,
        executionId: null, idempotencyKey: null, evidenceIds: [], payload: { provider: "claude_code", version: detectedVersion, reason: next.reason },
      });
      return true;
    });
    if (changed) this.onChange();
  }

  recordQuota(quota: QuotaSnapshot | null): void {
    // An empty answer is a failed read: storing it would hide the last real one.
    if (quota && (quota.fiveHour || quota.sevenDay)) {
      this.#services.uow.run((tx) => tx.quota.insert(this.#services.ids.next(), quota));
      this.#quotaError = null;
    } else this.#quotaError = tr("Claude Code nie podał limitu", "Claude Code did not report the limit");
    this.onChange();
  }

  usage(): UsageRow[] {
    return this.#services.uow.run((tx) => tx.runUsage.summary(this.#services.clock.now() - sevenDaysMs));
  }

  usageByDay(): UsageDay[] {
    return this.#services.uow.run((tx) => tx.runUsage.daily(this.#services.clock.now() - sevenDaysMs));
  }

  status(): ClaudeStatus {
    const now = this.#services.clock.now();
    return this.#services.uow.run((tx) => {
      const provider = tx.claudeProvider.get();
      const queue = tx.queue.get();
      const quota = tx.quota.latest();
      const window = (since: number) => ({ since, ...tx.runUsage.since(since) });
      return {
        provider: provider
          ? { status: provider.status, reason: provider.reason, subscriptionType: provider.subscriptionType, version: provider.detectedVersion, checkedAt: provider.checkedAt }
          : { status: "unknown", reason: null, subscriptionType: null, version: null, checkedAt: null },
        queue: { pausedUntil: queue.pausedUntil !== null && queue.pausedUntil > now ? queue.pausedUntil : null, limitType: queue.limitType },
        // A snapshot whose window has already reset says nothing about the present.
        official: quota
          ? {
              fiveHour: current(quota.fiveHour, now), sevenDay: current(quota.sevenDay, now), freshness: { fetchedAt: quota.measuredAt, state: this.#quotaError || now - quota.measuredAt > staleAfterMs ? "stale" : "fresh", error: this.#quotaError },
              source: "provider_reported_experimental",
            }
          : null,
        own: { fiveHour: window(now - fiveHoursMs), sevenDay: window(now - sevenDaysMs), source: "provider_reported" },
      };
    });
  }
}

const current = (window: QuotaSnapshot["fiveHour"], now: number) => (window && (window.resetsAt === null || window.resetsAt > now) ? window : null);
