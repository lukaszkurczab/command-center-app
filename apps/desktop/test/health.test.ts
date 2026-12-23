import assert from "node:assert/strict";
import { test } from "node:test";
import { healthSignals, visibleProjects } from "../src/health.ts";

test("red CI comes first, a draft PR asks for nothing, a clean project has no signals", () => {
  const repo = { name: "app", path: "/x", branch: "main", uncommitted: 2, unpushed: null, commits: [] };
  const pr = { number: 3, title: "t", url: "https://github.com/o/r/pull/3", draft: true, review: "waiting" as const, checks: "ok" as const };
  const signals = healthSignals({ plan: null, repos: [repo] }, [{ name: "app", problem: null, fetchedAt: 1, prs: [pr], ci: [{ workflow: "CI", url: "https://github.com/o/r", status: "failed" }] }]);
  assert.deepEqual(signals.map((s) => s.tone), ["bad", "wait"]);
  assert.deepEqual(healthSignals({ plan: null, repos: [{ ...repo, uncommitted: 0 }] }, null), []);
});

test("the list shows at most the limit, but never hides a project with something waiting", () => {
  const project = (name: string, uncommitted: number) => ({ name, plan: null, repos: [{ name, path: "/x", branch: "main", uncommitted, unpushed: null, commits: [] }] });
  const list = [project("a", 0), project("b", 0), project("c", 1), project("d", 2)];
  assert.deepEqual(visibleProjects(list, 3).map((p) => p.name), ["c", "d", "a"]);
  assert.deepEqual(visibleProjects(list, 1).map((p) => p.name), ["c", "d"]);
});
