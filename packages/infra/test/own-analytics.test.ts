import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import type { AppError } from "@command-center/core";
import { OwnAnalyticsReader } from "../src/analytics/own.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const key = { email: "reader@demo.example", privateKey };
const origin = "https://api.demo.example";
const reason = (expected: string) => (e: AppError) => e.details?.["reason"] === expected;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test("a project's own counter is read with an identity token made for its origin", async (t) => {
  const calls: { url: string; init: RequestInit }[] = [];
  let answer = () => json({
    now: { visits: 12, views: 40, demoAnswers: 3 }, before: { visits: 0, views: 0 }, days: [{ date: "2026-03-01", visits: 0, views: 0 }, { date: "2026-03-02", visits: 12, views: 40 }],
    channels: [{ name: "Direct", value: 12 }], pages: [{ name: "/", value: 30 }, { name: "other", value: 10 }],
  });
  let appAnswer = () => json({}, 404);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes("/app-analytics")) return appAnswer();
    return url === "https://oauth2.googleapis.com/token" ? json({ id_token: `token-${calls.length}` }) : answer();
  });
  const reader = new OwnAnalyticsReader();

  const report = await reader.report(key, origin, 7);
  assert.deepEqual(report.now, { visits: 12, views: 40, demoAnswers: 3 });
  assert.equal(report.before.demoAnswers, undefined, "a number the counter does not send is missing, not zero");
  assert.deepEqual(report.days, [{ date: "2026-03-01", visits: 0, views: 0 }, { date: "2026-03-02", visits: 12, views: 40 }]);
  assert.deepEqual(report.pages, [{ name: "/", value: 30 }, { name: "other", value: 10 }]);

  const [asked, read] = calls as [typeof calls[0], typeof calls[0]];
  const note = new URLSearchParams(String(asked.init.body)).get("assertion")!;
  const claims = JSON.parse(Buffer.from(note.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
  assert.deepEqual({ ...claims, iat: 0, exp: 0 }, { iss: key.email, sub: key.email, target_audience: origin, aud: "https://oauth2.googleapis.com/token", iat: 0, exp: 0 }, "no scope: the token opens nothing at Google");
  const [head, body, signature] = note.split(".") as [string, string, string];
  assert.ok(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(publicKey, signature, "base64url"));
  assert.equal(read.url, `${origin}/v1/operator/web-analytics?days=7`);
  assert.equal(new Headers(read.init.headers).get("authorization"), "Bearer token-1");
  assert.equal(read.init.redirect, "error", "the token never follows a redirect to another server");

  await reader.report(key, origin, 28);
  assert.equal(calls.filter((call) => call.url.includes("oauth2")).length, 1, "the token is reused");

  assert.equal(report.app, undefined, "a server without the app's counter still shows its visits");
  const figures = { activeDevices: 5, firstSessions: 2, returns: 1, sessionsStarted: 9, sessionsCompleted: 7, premiumOpens: 3 };
  const app = { now: figures, before: figures, days: [{ date: "2026-03-02", ...figures }], sessions: [{ trackId: "track", modeId: "mode", started: 9, completed: 7 }] };
  appAnswer = () => json(app);
  assert.deepEqual((await reader.report(key, origin, 7)).app, app);
  assert.equal(new Headers(calls.at(-1)!.init.headers).get("authorization"), "Bearer token-1");
  for (const broken of [json({}, 500), json({ now: figures })]) {
    appAnswer = () => broken;
    await assert.rejects(reader.report(key, origin, 7), reason("analytics_failed"));
  }
  appAnswer = () => json({}, 404);

  answer = () => json({ code: "operator_token_invalid" }, 401);
  await assert.rejects(reader.report(key, origin, 7), reason("analytics_refused"));
  answer = () => json({ code: "operator_unavailable" }, 503);
  await assert.rejects(reader.report(key, origin, 7), reason("analytics_source_off"));
  assert.equal(calls.filter((call) => call.url.includes("oauth2")).length, 2, "after a refusal Google is asked for a new token");
  answer = () => json({ code: "invalid_request" }, 400);
  await assert.rejects(reader.report(key, origin, 7), reason("analytics_failed"));
  answer = () => json({ now: { visits: "many" } });
  await assert.rejects(reader.report(key, origin, 7), reason("analytics_failed"));
});

test("a key Google refuses and a server that does not answer are told apart", async (t) => {
  const fetching = t.mock.method(globalThis, "fetch", async (_url: string | URL | Request) => json({ error: "invalid_grant" }, 400));
  await assert.rejects(new OwnAnalyticsReader().report(key, origin, 7), reason("analytics_key"));
  await assert.rejects(new OwnAnalyticsReader().report({ ...key, privateKey: "not a key" }, origin, 7), reason("analytics_key"));
  fetching.mock.mockImplementation(async (url: string | URL | Request) => {
    if (String(url).includes("oauth2")) return json({ id_token: "token" });
    throw new TypeError("fetch failed");
  });
  await assert.rejects(new OwnAnalyticsReader().report(key, origin, 7), reason("analytics_source_unreachable"));
});
