import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFromNotes } from "../src/index.ts";

const passages = ["Ogród", "Dom"].map((title) => ({ path: `A/${title}.md`, title, vault: "A", text: `O: ${title}` }));

test("an answer names the notes it comes from, and one without a source is not given", async () => {
  let prompt = "";
  const say = (answer: string, sources: number[]) => answerFromNotes(async (request) => { prompt = request.prompt; return { answer, sources }; }, "Co w maju?", passages);
  assert.deepEqual(await say(" Pomidory. ", [1, 1, 7, 0]), { answer: "Pomidory.", sources: [{ path: "A/Ogród.md", title: "Ogród", vault: "A" }] });
  assert.match(prompt, /\[2\] Dom \(A\)\nO: Dom/);
  assert.deepEqual(await say("Z głowy.", [9]), { answer: null, sources: [] });
  assert.deepEqual(await say("", [1]), { answer: null, sources: [] });
  assert.deepEqual(await answerFromNotes(() => assert.fail("nothing to ask about"), "Co w maju?", []), { answer: null, sources: [] });
});
