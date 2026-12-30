import assert from "node:assert/strict";
import { test } from "node:test";
import { healthGauges, healthSignals, leadOf, visibleProjects } from "../src/health.ts";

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

test("the indicators count each kind, and say that GitHub is unknown until it is read", () => {
  const project = { plan: null, waiting: ["a", "b"], repos: [{ name: "app", path: "/x", branch: "main", uncommitted: 2, unpushed: 3, commits: [] }, { name: "api", path: "/y", branch: "main", uncommitted: 1, unpushed: null, commits: [] }] };
  const values = (github: Parameters<typeof healthGauges>[1]) => healthGauges(project, github).map((g) => `${g.value}${g.tone ? ` ${g.tone}` : ""}`);
  assert.deepEqual(values(null), ["?", "?", "2 wait", "0", "3 wait", "3 wait"]);
  const pr = { number: 3, title: "t", url: "u", draft: true, review: "waiting" as const, checks: "ok" as const, headSha: "s" };
  const ci = { workflow: "CI", url: "u", status: "failed" as const, sha: "s", runId: 1, createdAt: 1 };
  assert.deepEqual(values([{ name: "app", problem: null, fetchedAt: 1, prs: [pr, { ...pr, draft: false }], ci: [ci, { ...ci, status: "ok" }] }]).slice(0, 2), ["1 bad", "1 wait"], "a draft asks for nothing");
});

test("the owner's matter leads, then red CI, then work under way, then the next task", () => {
  const task = (id: string) => ({ id, title: id, stage: "s", note: "", details: null });
  const plan = { updated: null, stages: [], decisions: [], blockers: [{ id: "B1", text: "t", who: "wykonawca" }], active: [task("A")], next: [task("N")] };
  const red = [{ name: "app", problem: null, fetchedAt: 1, prs: [], ci: [{ workflow: "CI", url: "u", status: "failed" as const, sha: "s", runId: 1, createdAt: 1 }] }];
  assert.equal(leadOf({ plan, waiting: ["w"] }, red).kind, "matter");
  assert.equal(leadOf({ plan, waiting: [] }, red).kind, "ci", "a blocker on the agent's side does not wait for the owner");
  assert.equal(leadOf({ plan, waiting: [] }, [{ ...red[0]!, problem: "offline" }]).kind, "active", "a stale reading does not lead");
  assert.equal(leadOf({ plan: { ...plan, active: [] }, waiting: [] }, null).kind, "next");
  assert.equal(leadOf({ plan: null, waiting: [] }, null).kind, "calm");
});
