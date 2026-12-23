import assert from "node:assert/strict";
import { test } from "node:test";
import { endpointer } from "../src/speech-text.ts";

test("a pause after speech ends the turn, and silence alone gives up", () => {
  const turn = endpointer(0);
  assert.equal(turn(0.001, 1_000), "listen");
  assert.equal(turn(0.2, 2_000), "listen");
  assert.equal(turn(0.001, 3_000), "listen");
  assert.equal(turn(0.001, 4_000), "done");
  assert.equal(endpointer(0)(0.001, 16_000), "nothing");
});
