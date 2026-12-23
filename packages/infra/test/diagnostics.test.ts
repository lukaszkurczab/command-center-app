import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnostics } from "../src/claude/sdk-provider.ts";

test("the log gets the kind and time of limits and failed tools, never their content", () => {
  const tools = new Map<string, string>();
  const secret = "SECRET-COMMAND";
  const messages = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: secret } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: secret }] } },
    { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1_800_000_000 } },
  ];
  const entries = messages.flatMap((m) => diagnostics(m, tools));
  assert.deepEqual(entries.map((e) => e.message), ["claude tool error", "claude rate limit event"]);
  assert.equal(entries[0]!.fields["tool"], "Bash");
  assert.equal(entries[1]!.fields["resetsAt"], "2027-01-15T08:00:00.000Z");
  assert.ok(!JSON.stringify(entries).includes(secret));
});
