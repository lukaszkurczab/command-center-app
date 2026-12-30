import { type AnalyticsDays, type AnalyticsReport, analyticsSecret } from "@command-center/contracts";
import { AppError } from "./errors.ts";
import type { SettingsService } from "./settings.ts";

/** What of a service account's key file is needed to ask Google for a token. */
export interface AnalyticsKey {
  email: string;
  privateKey: string;
}

/**
 * A project's visit counter, read only. A failure is an AppError whose reason is `analytics_key`, `analytics_unreachable`,
 * `analytics_refused`, `analytics_source_off`, `analytics_source_unreachable` or `analytics_failed`, and which quotes nothing the other side said.
 */
export interface AnalyticsReader {
  report(key: AnalyticsKey, origin: string, days: AnalyticsDays): Promise<AnalyticsReport>;
}

const badKey = () => new AppError("VALIDATION", "The Keychain has no usable key for this source", { reason: "analytics_key" });

/** The key file as Google hands it out, reduced to the two fields that are used. */
function readKey(text: string | null): AnalyticsKey {
  if (text === null) throw badKey();
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw badKey();
  }
  const { client_email: email, private_key: privateKey } = (file ?? {}) as Record<string, unknown>;
  if (typeof email !== "string" || typeof privateKey !== "string" || email === "" || email.length > 200) throw badKey();
  return { email, privateKey };
}

/** Projects' visit counters: which one, read with which key. */
export class AnalyticsService {
  readonly #settings: Pick<SettingsService, "get" | "update">;
  readonly #reader: AnalyticsReader;
  readonly #secret: (name: string) => Promise<string | null>;
  /** In memory only, so that the Keychain is asked once and not for every look. */
  readonly #keys = new Map<string, AnalyticsKey>();

  constructor(settings: Pick<SettingsService, "get" | "update">, reader: AnalyticsReader, secret: (name: string) => Promise<string | null>) {
    this.#settings = settings;
    this.#reader = reader;
    this.#secret = secret;
  }

  async connect(project: string, origin: string): Promise<void> {
    this.#keys.delete(origin);
    const key = await this.#key(origin);
    await this.#reader.report(key, origin, 7);
    this.#settings.update({ analytics: { ...this.#settings.get().analytics, [project]: { origin, account: key.email } } });
  }

  disconnect(project: string): void {
    const { [project]: source, ...rest } = this.#settings.get().analytics;
    if (!source) return;
    this.#keys.delete(source.origin);
    this.#settings.update({ analytics: rest });
  }

  async report(project: string, days: AnalyticsDays): Promise<AnalyticsReport> {
    const source = this.#settings.get().analytics[project];
    if (!source) throw new AppError("NOT_FOUND", "This project has no analytics");
    const { origin } = source;
    try {
      return await this.#reader.report(await this.#key(origin), origin, days);
    } catch (error) {
      // A key Google no longer takes must be read from the Keychain again, where the owner may have put a new one.
      if (error instanceof AppError && error.details?.["reason"] === "analytics_key") this.#keys.delete(origin);
      throw error;
    }
  }

  async #key(origin: string): Promise<AnalyticsKey> {
    const key = this.#keys.get(origin) ?? readKey(await this.#secret(analyticsSecret(origin)));
    this.#keys.set(origin, key);
    return key;
  }
}
