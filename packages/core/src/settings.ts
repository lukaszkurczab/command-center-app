import type { Settings } from "@command-center/contracts";
import type { ExecutableInspector, Services, Transaction } from "./ports.ts";

export class SettingsService {
  readonly #services: Services;
  readonly #executables: ExecutableInspector;

  constructor(services: Services, executables: ExecutableInspector) {
    this.#services = services;
    this.#executables = executables;
  }

  get(): Settings {
    return this.#services.uow.run((tx) => tx.settings.get());
  }

  update(change: { [K in keyof Settings]?: Settings[K] | undefined }): Settings {
    if (change.claudePath) this.#executables.assertExecutable(change.claudePath);
    return this.#services.uow.run((tx) => {
      if (change.language !== undefined) this.#set(tx, "language", change.language, "user");
      if (change.claudePath !== undefined) this.#set(tx, "claudePath", change.claudePath, "user");
      if (change.approvalMode !== undefined) this.#set(tx, "approvalMode", change.approvalMode, "user");
      if (change.autoMerge !== undefined) this.#set(tx, "autoMerge", change.autoMerge, "user");
      if (change.writeFolders !== undefined) this.#set(tx, "writeFolders", change.writeFolders, "user");
      if (change.delivery !== undefined) this.#set(tx, "delivery", change.delivery, "user");
      if (change.mailboxes !== undefined) this.#set(tx, "mailboxes", change.mailboxes, "user");
      if (change.analytics !== undefined) this.#set(tx, "analytics", change.analytics, "user");
      if (change.dayLimitHours !== undefined) this.#set(tx, "dayLimitHours", change.dayLimitHours, "user");
      if (change.allowRules !== undefined) this.#set(tx, "allowRules", change.allowRules, "user");
      return tx.settings.get();
    });
  }

  allow(rules: Settings["allowRules"]): void {
    const kept = this.get().allowRules.filter((r) => !rules.some((n) => n.key === r.key));
    this.update({ allowRules: [...kept, ...rules] });
  }

  /** Apps started from Finder do not have `~/.local/bin` on PATH, so the path is detected once and stored. */
  detectClaudeOnFirstRun(): void {
    if (this.get().claudePath !== null) return;
    const found = this.#executables.findClaude()[0];
    if (found) this.#services.uow.run((tx) => this.#set(tx, "claudePath", found, "system"));
  }

  #set<K extends keyof Settings>(tx: Transaction, key: K, value: Settings[K], actor: "user" | "system"): void {
    const previous = tx.settings.get()[key];
    if (previous === value) return;
    const now = this.#services.clock.now();
    tx.settings.set(key, value, now);
    tx.audit.insert({
      id: this.#services.ids.next(),
      recordedAt: now,
      actorType: actor,
      actorId: actor === "user" ? "owner" : "runtime",
      action: "settings.updated",
      entityType: "setting",
      entityId: key,
      correlationId: null,
      eventSeq: null,
      details: { previous, value },
    });
  }
}
