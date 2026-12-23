import type { EventSource, LocalModelStatus } from "@command-center/contracts";
import type { LocalModel, ModelInfo, Services } from "./ports.ts";

const source: EventSource = { type: "system", id: "runtime" };

/** Watches Ollama, keeps its state in `agent_providers` and records changes as events. Never downloads a model. */
export class LocalModelMonitor {
  readonly #services: Services;
  readonly #model: LocalModel;
  readonly #modelName: () => string;
  readonly #onChange: (status: LocalModelStatus) => void;
  #status: LocalModelStatus;
  #checking: Promise<LocalModelStatus> | null = null;
  #stopped = false;

  constructor(services: Services, model: LocalModel, modelName: () => string, onChange: (status: LocalModelStatus) => void) {
    this.#services = services;
    this.#model = model;
    this.#modelName = modelName;
    this.#onChange = onChange;
    this.#status = {
      status: "unknown", reason: null, usable: false, version: null, testedVersion: model.testedVersion, model: modelName(),
      modelLoaded: false, models: [], checkedAt: null,
    };
  }

  get status(): LocalModelStatus {
    return this.#status;
  }

  check(): Promise<LocalModelStatus> {
    this.#checking ??= this.#probe().finally(() => (this.#checking = null));
    return this.#checking;
  }

  /** The last check no longer applies: the connection broke or another model was chosen. The queue waits for the next one. */
  markLost(): void {
    this.#status = { ...this.#status, usable: false };
  }

  stop(): void {
    this.#stopped = true;
  }

  async #probe(): Promise<LocalModelStatus> {
    const model = this.#modelName();
    const base = { testedVersion: this.#model.testedVersion, model };
    let next: LocalModelStatus;
    let described: ModelInfo[] | null = null;
    try {
      const version = await this.#model.version();
      const [models, loaded] = await Promise.all([this.#model.listModels(), this.#model.loadedModels()]);
      const present = models.includes(model);
      const tested = version === this.#model.testedVersion;
      if (models.join("\n") !== this.#status.models.join("\n")) described = await Promise.all(models.map((name) => this.#describe(name)));
      next = {
        ...base, version, models, modelLoaded: loaded.includes(model), usable: present,
        status: present && tested ? "connected" : "degraded",
        reason: !present ? "model_missing" : tested ? null : "untested_version",
        checkedAt: this.#services.clock.now(),
      };
    } catch {
      next = {
        ...base, status: "disconnected", reason: "unreachable", usable: false, version: null, models: [], modelLoaded: false,
        checkedAt: this.#services.clock.now(),
      };
    }
    if (this.#stopped) return next;
    if (model !== this.#modelName()) return this.#probe(); // another model was chosen during the check
    this.#store(next, described);
    return next;
  }

  /** One broken model must not hide the others. */
  async #describe(name: string): Promise<ModelInfo> {
    return this.#model.describe(name).catch(() => ({ name, contextWindow: null, capabilities: [] }));
  }

  #store(next: LocalModelStatus, models: readonly ModelInfo[] | null): void {
    const { checkedAt: _, ...before } = this.#status;
    const { checkedAt, ...after } = next;
    this.#status = next;
    if (JSON.stringify(sorted(before)) === JSON.stringify(sorted(after))) return;
    const now = checkedAt ?? this.#services.clock.now();
    this.#services.uow.run((tx) => {
      const stored = tx.providers.getOllama();
      const changed = stored?.status !== next.status || stored.reason !== next.reason || (next.version !== null && stored.detectedVersion !== next.version);
      const id = stored?.id ?? this.#services.ids.next();
      if (changed) {
        const version = (stored?.version ?? 0) + 1;
        const detectedVersion = next.version ?? stored?.detectedVersion ?? null;
        tx.providers.save({ id, version, status: next.status, detectedVersion, reason: next.reason }, next.testedVersion, now);
        const eventId = this.#services.ids.next();
        tx.events.append({
          id: eventId, eventType: `agent.provider_${next.status}`, eventVersion: 1, occurredAt: now, recordedAt: now, source,
          entity: { type: "agent_provider", id, version }, projectId: null, correlationId: eventId, causationId: null,
          executionId: null, idempotencyKey: null, evidenceIds: [],
          payload: { provider: "ollama", version: detectedVersion, reason: next.reason },
        });
      }
      if (models) tx.providers.saveModels(id, models, () => this.#services.ids.next());
    });
    this.#onChange(next);
  }
}

const sorted = (value: object) => Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
