import assert from "node:assert/strict";
import test from "node:test";
import { defaultSettings, type Settings } from "@command-center/contracts";
import { type AnalyticsReader, AnalyticsService } from "../src/analytics.ts";
import { AppError } from "../src/errors.ts";

const origin = "https://api.demo.example";
const none = { visits: 0, views: 0 };
const reason = (expected: string) => (e: AppError) => e.details?.["reason"] === expected;

test("a counter is stored only when its key works, and a refused key is read from the Keychain again", async () => {
  let settings: Settings = defaultSettings;
  let right = "first";
  const reader: AnalyticsReader = {
    report: async (key) => {
      if (key.privateKey !== right) throw new AppError("VALIDATION", "refused", { reason: "analytics_key" });
      return { now: none, before: none, days: [], channels: [], pages: [] };
    },
  };
  const asked: string[] = [];
  let kept: string | null = null;
  const file = (privateKey: string) => JSON.stringify({ type: "service_account", client_email: "reader@demo.example", private_key: privateKey });
  const analytics = new AnalyticsService(
    { get: () => settings, update: (change) => (settings = { ...settings, ...change } as Settings) }, reader, async (name) => { asked.push(name); return kept; },
  );

  for (const unusable of [null, "not json", "null", JSON.stringify({ client_email: "reader@demo.example" })]) {
    kept = unusable;
    await assert.rejects(analytics.connect("Zielnik", origin), reason("analytics_key"));
  }
  kept = file("wrong");
  await assert.rejects(analytics.connect("Zielnik", origin), /refused/);
  assert.deepEqual(settings.analytics, {});

  kept = file("first");
  await analytics.connect("Zielnik", origin);
  assert.deepEqual(settings.analytics, { Zielnik: { origin, account: "reader@demo.example" } }, "the account comes from the key itself");
  const questions = asked.length;
  await analytics.report("Zielnik", 28);
  assert.equal(asked.length, questions, "the second look used the key in memory");
  assert.ok(asked.every((name) => name === `analytics:${origin}`));

  right = "second"; // the old key was deleted at Google
  await assert.rejects(analytics.report("Zielnik", 28), /refused/);
  kept = file("second");
  await analytics.report("Zielnik", 28);
  assert.equal(asked.length, questions + 1, "after a refusal the Keychain is asked again");

  await assert.rejects(analytics.report("Inny", 7), (e: AppError) => e.code === "NOT_FOUND");
  analytics.disconnect("Zielnik");
  assert.deepEqual(settings.analytics, {});
});
