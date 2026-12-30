import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { expoProject, latestBuilds } from "../src/projects/builds.ts";
import { tempDir } from "./helpers.ts";

test("the newest build of every platform and profile counts, a cancelled one says nothing", () => {
  const build = (platform: string, buildProfile: string, status: string, appBuildVersion: string) => ({ platform, buildProfile, status, appVersion: "1.2.0", appBuildVersion, distribution: "INTERNAL", createdAt: "2026-12-12T08:55:15.007Z", expirationDate: null });
  const list = latestBuilds([build("IOS", "release", "CANCELED", "9"), build("IOS", "release", "ERRORED", "8"), build("IOS", "release", "FINISHED", "7"), build("ANDROID", "release", "IN_QUEUE", "3")]);
  assert.deepEqual(list.map((b) => [b.platform, b.version, b.status]), [["ios", "1.2.0 (8)", "failed"], ["android", "1.2.0 (3)", "running"]]);
});

test("the Expo project is found in a config that cannot be run, and nothing is guessed without one", (t) => {
  const root = tempDir(t);
  assert.equal(expoProject(root), null);
  writeFileSync(join(root, "app.config.js"), `throw new Error("no environment"); ({ slug: "app", extra: { eas: { projectId: "00000000-0000-4000-8000-000000000001" } } })`);
  assert.deepEqual(expoProject(root), { id: "00000000-0000-4000-8000-000000000001", slug: "app" });
});
