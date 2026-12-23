import assert from "node:assert/strict";
import { test } from "node:test";
import { checkState, latestRuns, mergeBlocker } from "../src/projects/github.ts";

test("checks: a failure wins, otherwise anything unfinished is running", () => {
  assert.equal(checkState([]), "none");
  assert.equal(checkState([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }]), "ok");
  assert.equal(checkState([{ status: "IN_PROGRESS", conclusion: "" }]), "running");
  assert.equal(checkState([{ status: "IN_PROGRESS", conclusion: "" }, { state: "FAILURE" }]), "failed");
});

test("only the latest meaningful run of every workflow counts", () => {
  const run = (workflowName: string, conclusion: string) => ({ workflowName, conclusion, status: "completed", url: "u", createdAt: "2026-12-22T10:00:00Z" });
  assert.deepEqual(latestRuns([run("CI", "cancelled"), run("CI", "success"), run("CI", "failure"), run("Deploy", "failure")]).map((r) => r.status), ["ok", "failed"]);
});

test("a pull request is merged only at the commit that was shown, never a draft or with checks not green", () => {
  const pr = { headRefOid: "a", isDraft: false, statusCheckRollup: [{ state: "SUCCESS" }] };
  assert.equal(mergeBlocker(pr, "a"), null);
  assert.ok(mergeBlocker(pr, "b"));
  assert.ok(mergeBlocker({ ...pr, isDraft: true }, "a"));
  assert.ok(mergeBlocker({ ...pr, statusCheckRollup: [{ state: "FAILURE" }] }, "a"));
  assert.ok(mergeBlocker({ ...pr, statusCheckRollup: [{ status: "IN_PROGRESS" }] }, "a"));
});
