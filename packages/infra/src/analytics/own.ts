import { createSign } from "node:crypto";
import { type AnalyticsDays, type AnalyticsReport, analyticsReportSchema, appActivitySchema } from "@command-center/contracts";
import { type AnalyticsKey, type AnalyticsReader, AppError } from "@command-center/core";
import { z } from "zod";

const tokenUrl = "https://oauth2.googleapis.com/token";
const timeoutMs = 20_000;

const failure = (reason: string) => new AppError("VALIDATION", `Analytics: ${reason}`, { reason });
const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The signed note with which a service account asks Google for a token that names it to one server. It opens nothing at Google. */
function assertion(key: AnalyticsKey, origin: string): string {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: key.email, sub: key.email, target_audience: origin, aud: tokenUrl, iat: now, exp: now + 3600 };
  const body = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded(claims)}`;
  try {
    return `${body}.${createSign("RSA-SHA256").update(body).sign(key.privateKey, "base64url")}`;
  } catch {
    throw failure("analytics_key"); // not a private key at all
  }
}

const tokenSchema = z.object({ id_token: z.string().min(1) });

async function send(url: string, init: RequestInit, unreachable: string): Promise<Response> {
  try {
    // A redirect is refused, so that a token never follows one to another server.
    return await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw failure(unreachable);
  }
}

/**
 * A project's own visit counter behind its API. The account names itself with an identity token from Google, made for that origin
 * alone; the server decides whether that account may read.
 */
export class OwnAnalyticsReader implements AnalyticsReader {
  /** Tokens last an hour; one is reused until five minutes before its end. */
  readonly #tokens = new Map<string, { token: string; until: number }>();

  async report(key: AnalyticsKey, origin: string, days: AnalyticsDays): Promise<AnalyticsReport> {
    const token = await this.#token(key, origin);
    const read = (path: string) => send(`${origin}/v1/operator/${path}?days=${days}`, { headers: { authorization: `Bearer ${token}` } }, "analytics_source_unreachable");
    const [response, appResponse] = await Promise.all([read("web-analytics"), read("app-analytics")]);
    if (!response.ok) {
      // The server does not say whether the token, the account or its rights were wrong.
      if (response.status === 401 || response.status === 403) {
        this.#tokens.delete(`${key.email} ${origin}`);
        throw failure("analytics_refused");
      }
      // 503: the server has no operator access set up. 404: this address has no such counter.
      throw failure(response.status === 503 || response.status === 404 ? "analytics_source_off" : "analytics_failed");
    }
    const report = analyticsReportSchema.safeParse(await response.json().catch(() => null));
    if (!report.success) throw failure("analytics_failed");
    if (appResponse.status === 404) return report.data; // a project without a mobile app, or a server older than its counter
    const app = appResponse.ok ? appActivitySchema.safeParse(await appResponse.json().catch(() => null)) : null;
    if (!app?.success) throw failure("analytics_failed");
    return { ...report.data, app: app.data };
  }

  async #token(key: AnalyticsKey, origin: string): Promise<string> {
    const name = `${key.email} ${origin}`;
    const kept = this.#tokens.get(name);
    if (kept && kept.until > Date.now()) return kept.token;
    const response = await send(tokenUrl, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertion(key, origin) }).toString(),
    }, "analytics_unreachable");
    // Google answers 400 or 401 to a key that was deleted, belongs to a removed account or signs wrongly.
    if (!response.ok) throw failure(response.status === 400 || response.status === 401 ? "analytics_key" : "analytics_failed");
    const granted = tokenSchema.safeParse(await response.json().catch(() => null));
    if (!granted.success) throw failure("analytics_failed");
    this.#tokens.set(name, { token: granted.data.id_token, until: Date.now() + 55 * 60_000 });
    return granted.data.id_token;
  }
}
