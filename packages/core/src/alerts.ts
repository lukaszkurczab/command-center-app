import type { Services } from "./ports.ts";

/** Sends one line to the owner outside the app window. */
export interface Notifier {
  notify(title: string, body: string): void;
}

const openRun = new Set(["queued", "starting", "running", "awaiting_approval"]);
const openJob = new Set(["queued", "running"]);

/**
 * A notification means "your turn": something the owner ordered has finished, or it cannot go on without them (ADR-034).
 * Only that. Silent is anything that was already over when the app first saw it.
 * Nothing is sent while the window has focus.
 */
export class Alerts {
  readonly #services: Services;
  readonly #notifier: Notifier;
  readonly #approvals = new Set<string>();
  /** Work seen unfinished since the app started; only that can be announced as finished. */
  readonly #runs = new Set<string>();
  readonly #jobs = new Set<string>();
  #focused = false;

  constructor(services: Services, notifier: Notifier) {
    this.#services = services;
    this.#notifier = notifier;
  }

  /** Reported by the window. Until it reports, the app counts as in the background. */
  setFocused(focused: boolean): void {
    this.#focused = focused;
  }

  /** A push of the owner's turned out red. */
  onCiFailed(title: string): void {
    this.#send("CI czerwone po wypchnięciu", title);
  }

  onApprovalsChanged(): void {
    for (const approval of this.#services.uow.run((tx) => tx.approvals.pending())) {
      if (this.#approvals.has(approval.id)) continue;
      this.#approvals.add(approval.id);
      this.#send("Claude czeka na Twoją zgodę", approval.description);
    }
  }

  onRunChanged(runId: string): void {
    const run = this.#services.uow.run((tx) => tx.runs.get(runId));
    if (!run) return;
    if (openRun.has(run.status)) this.#runs.add(runId);
    else if (run.status === "completed") return; // the check of its result comes first: `onRunSettled`
    else if (this.#runs.delete(runId)) {
      if (run.status === "interrupted" && this.#services.uow.run((tx) => tx.runPlans.get(runId))?.ask) this.#send("Praca czeka na Twoją odpowiedź", run.title);
      // Interrupted and cancelled are the owner's own doing (or the app closing), so they are not news.
      if (run.status === "failed") this.#send("Praca wymaga Twojej uwagi", run.title);
    }
  }

  /** A completed run is news only after the check of its result (ADR-084). `stopped`: a series cannot go on without the owner. */
  onRunSettled(runId: string, stopped = false): void {
    const found = this.#services.uow.run((tx) => ({ run: tx.runs.get(runId), review: tx.runPlans.get(runId)?.review?.state }));
    if (found.run?.status !== "completed" || !this.#runs.delete(runId)) return;
    this.#send(stopped || found.review === "gaps" || found.review === "error" ? "Praca wymaga Twojej uwagi" : "Praca zakończona", found.run.title);
  }

  /** Only tasks the owner ordered: a job linked to a run was that run's helper (until ADR-076). */
  onJobChanged(jobId: string): void {
    const found = this.#services.uow.run((tx) => {
      const job = tx.jobs.get(jobId);
      return job && !tx.runHelpers.ofJob(jobId) ? job : null;
    });
    if (!found) return;
    if (openJob.has(found.status)) this.#jobs.add(jobId);
    else if (this.#jobs.delete(jobId)) {
      if (found.status === "completed") this.#send("Zadanie gotowe", found.title);
      else if (found.status === "failed" || found.status === "awaiting_claude") this.#send("Zadanie czeka na Twoją decyzję", found.title);
    }
  }

  #send(title: string, body: string): void {
    if (!this.#focused) this.#notifier.notify(title, body.slice(0, 160));
  }
}
