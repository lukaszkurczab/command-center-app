import type { Approval, EventSource } from "@command-center/contracts";
import { AppError } from "../errors.ts";
import type { ApprovalRecord, Services, ToolCall, ToolOutcomeAnswer, Transaction } from "../ports.ts";
import { approvalExpiryMs, type PolicyOutcome } from "./run.ts";
import type { RunService } from "./runs.ts";

const owner: EventSource = { type: "user", id: "owner" };
const runtime: EventSource = { type: "system", id: "runtime" };
const previewChars = 100_000; // the owner approves what is shown, so show all of a script

interface Pending {
  resolve: (answer: ToolOutcomeAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
  runId: string;
  toolName: string;
  rules: NonNullable<PolicyOutcome["rules"]>;
  detach: () => void;
}

/**
 * Turns the agent's wish into a decision of the owner (blueprint 9.2). The question lives in memory as a
 * promise, the record in SQLite. An approval that outlives its process can only be cancelled, never granted.
 */
export class ApprovalBroker {
  readonly #services: Services;
  readonly #runs: RunService;
  readonly #hash: (text: string) => string;
  readonly #expiryMs: number;
  readonly #pending = new Map<string, Pending>();
  /** Called when the list of pending approvals changed. */
  onChange: () => void = () => {};
  /** The owner answered "always". */
  onAlways: (rules: NonNullable<PolicyOutcome["rules"]>) => void = () => {};

  constructor(services: Services, runs: RunService, hash: (text: string) => string, expiryMs = approvalExpiryMs) {
    this.#expiryMs = expiryMs;
    this.#services = services;
    this.#runs = runs;
    this.#hash = hash;
  }

  list(): Approval[] {
    return this.#services.uow.run((tx) => tx.approvals.pending().map((record) => {
      const rules = this.#pending.get(record.id)?.rules ?? [];
      return { ...publicView(record), ...(rules.length > 0 ? { alwaysLabel: rules.map((r) => r.label).join(", ") } : {}) };
    }));
  }

  /** Resolves when the owner decides, the approval expires or the run ends. Never rejects. */
  request(runId: string, call: ToolCall, outcome: PolicyOutcome, signal: AbortSignal): Promise<ToolOutcomeAnswer> {
    const now = this.#services.clock.now();
    const json = canonicalJson(call.input);
    const record: ApprovalRecord = {
      id: this.#services.ids.next(), runId, toolName: call.toolName, description: outcome.description,
      inputPreview: json.length > previewChars ? `${json.slice(0, previewChars)}…` : json, risk: outcome.risk, resources: outcome.resources,
      requestedAt: now, expiresAt: now + this.#expiryMs, status: "pending", decidedAt: null, actionParamsJson: json,
      actionHash: this.#hash(`${call.toolName}\n${json}`),
    };
    this.#services.uow.run((tx) => {
      tx.approvals.insert(record);
      this.#event(tx, record, "claude.approval_requested", runtime, 1, { toolName: record.toolName, risk: record.risk, expiresAt: record.expiresAt });
    });
    this.#runs.awaitApproval(runId);
    this.onChange();
    return new Promise<ToolOutcomeAnswer>((resolve) => {
      const onAbort = () => this.#finish(record.id, "cancelled", { allow: false, message: "The run was stopped" });
      const timer = setTimeout(
        () => this.#finish(record.id, "expired", { allow: false, message: "The owner did not answer in time; the action was not run" }),
        record.expiresAt - now,
      );
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(record.id, { resolve, timer, runId, toolName: record.toolName, rules: outcome.rules ?? [], detach: () => signal.removeEventListener("abort", onAbort) });
    });
  }

  decide(id: string, decision: "approve" | "reject" | "always"): Approval {
    const pending = this.#pending.get(id);
    const stored = this.#services.uow.run((tx) => tx.approvals.get(id));
    if (!stored) throw new AppError("NOT_FOUND", "No such approval", { id });
    if (!pending || stored.status !== "pending") throw new AppError("CONFLICT", "The approval is no longer waiting", { id, status: stored.status });
    if (decision === "always") {
      if (pending.rules.length === 0) throw new AppError("VALIDATION", "This action is asked about every time", { id });
      this.onAlways(pending.rules);
    }
    this.#finish(id, decision !== "reject" ? "approved" : "rejected", decision !== "reject" ? { allow: true } : { allow: false, message: "The owner rejected this action" });
    return this.#services.uow.run((tx) => publicView(tx.approvals.get(id)!));
  }

  /** The process is gone: its questions cannot be answered any more. */
  cancelForRun(runId: string): void {
    for (const [id, pending] of this.#pending) {
      if (pending.runId === runId) this.#finish(id, "cancelled", { allow: false, message: "The run was stopped" });
    }
  }

  /** After a crash nothing can wait for these answers. */
  cancelStale(): void {
    const now = this.#services.clock.now();
    this.#services.uow.run((tx) => {
      for (const record of tx.approvals.pending()) {
        tx.approvals.setStatus(record.id, "cancelled", now);
        this.#event(tx, record, "claude.approval_decided", runtime, 2, { toolName: record.toolName, status: "cancelled" });
      }
    });
  }

  stop(): void {
    for (const id of [...this.#pending.keys()]) this.#finish(id, "cancelled", { allow: false, message: "The app is closing" });
  }

  #finish(id: string, status: "approved" | "rejected" | "expired" | "cancelled", answer: ToolOutcomeAnswer): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    pending.detach();
    const now = this.#services.clock.now();
    this.#services.uow.run((tx) => {
      const record = tx.approvals.get(id);
      if (!record || record.status !== "pending") return;
      tx.approvals.setStatus(id, status, now);
      this.#event(tx, record, "claude.approval_decided", status === "approved" || status === "rejected" ? owner : runtime, 2, { toolName: pending.toolName, status });
    });
    pending.resolve(answer);
    this.#runs.approvalResolved(pending.runId);
    this.onChange();
  }

  #event(tx: Transaction, record: ApprovalRecord, eventType: string, source: EventSource, version: number, payload: object): void {
    const now = this.#services.clock.now();
    tx.events.append({
      id: this.#services.ids.next(), eventType, eventVersion: 1, occurredAt: now, recordedAt: now, source,
      entity: { type: "approval", id: record.id, version }, projectId: null, correlationId: record.runId, causationId: null,
      executionId: record.runId, idempotencyKey: null, payload, evidenceIds: [],
    });
  }
}

const publicView = ({ actionParamsJson: _a, actionHash: _h, ...approval }: ApprovalRecord): Approval => approval;

/** Keys sorted, so the same action always has the same hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}
