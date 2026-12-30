import { tr } from "@command-center/contracts";
import type { Services } from "./ports.ts";

/** Sends one line to the owner outside the app window. */
export interface Notifier {
  notify(title: string, body: string): void;
}

const openRun = new Set(["queued", "starting", "running", "awaiting_approval"]);

/**
 * A notification means "your turn": something the owner ordered has finished, or it cannot go on without them (ADR-034).
 * Only that, and the reminders they set. Silent is anything that was already over when the app first saw it.
 * Nothing is sent while the window has focus.
 */
export class Alerts {
  readonly #services: Services;
  readonly #notifier: Notifier;
  readonly #approvals = new Set<string>();
  /** Work seen unfinished since the app started; only that can be announced as finished. */
  readonly #runs = new Set<string>();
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
  onPrLeftOpen(title: string): void {
    this.#send(tr("PR nie został scalony", "The PR was not merged"), title);
  }

  onCiFailed(title: string): void {
    this.#send(tr("CI czerwone po wypchnięciu", "CI is red after the push"), title);
  }

  /** The owner asked to be told at this time. False while the window has focus: Today shows it, and it is sent once they look away. */
  onReminderDue(title: string): boolean {
    this.#send("Przypomnienie", title);
    return !this.#focused;
  }

  onApprovalsChanged(): void {
    for (const approval of this.#services.uow.run((tx) => tx.approvals.pending())) {
      if (this.#approvals.has(approval.id)) continue;
      this.#approvals.add(approval.id);
      this.#send(tr("Claude czeka na Twoją zgodę", "Claude is waiting for your approval"), approval.description);
    }
  }

  onRunChanged(runId: string): void {
    const run = this.#services.uow.run((tx) => tx.runs.get(runId));
    if (!run) return;
    if (openRun.has(run.status)) this.#runs.add(runId);
    else if (run.status === "completed") return; // the check of its result comes first: `onRunSettled`
    else if (this.#runs.delete(runId)) {
      if (run.status === "interrupted" && this.#services.uow.run((tx) => tx.runPlans.get(runId))?.ask) this.#send(tr("Praca czeka na Twoją odpowiedź", "A task is waiting for your answer"), run.title);
      // Interrupted and cancelled are the owner's own doing (or the app closing), so they are not news.
      if (run.status === "failed") this.#send(tr("Praca wymaga Twojej uwagi", "A task needs your attention"), run.title);
    }
  }

  /** A completed run is news only after the check of its result (ADR-084). `stopped`: a series cannot go on without the owner. */
  onRunSettled(runId: string, stopped = false): void {
    const found = this.#services.uow.run((tx) => ({ run: tx.runs.get(runId), review: tx.runPlans.get(runId)?.review?.state }));
    if (found.run?.status !== "completed" || !this.#runs.delete(runId)) return;
    this.#send(stopped || found.review === "gaps" || found.review === "error" ? tr("Praca wymaga Twojej uwagi", "A task needs your attention") : tr("Praca zakończona", "Task finished"), found.run.title);
  }

  #send(title: string, body: string): void {
    if (!this.#focused) this.#notifier.notify(title, body.slice(0, 160));
  }
}
