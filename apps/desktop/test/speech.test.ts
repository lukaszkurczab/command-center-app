import assert from "node:assert/strict";
import { test } from "node:test";
import { spoken, toWav } from "../src/speech-text.ts";

test("speech: marks are not read out and the recording is a 16 kHz mono WAV", () => {
  assert.equal(spoken("## Plan\n**Ważne:** `x` i [link](http://a.b)\n```sh\nrm\n```"), "Plan\nWażne: x i link\n (kod)");
  assert.equal(spoken("Worktree, commitów i worktree'a; clip, prawo, PR."), "łorktri, komitów i łorktri'a; clip, prawo, pi ar.");
  assert.equal(spoken("Knowledge w Command Center"), "noledż w komand senter");
  assert.equal(spoken("Zacommitowałem, zmergować, spushowane, zbuildowana."), "Zakomitowałem, zmerdżować, spuszowane, zbildowana.");
  const wav = toWav(new Float32Array([0, 1, -1]));
  const view = new DataView(wav.buffer);
  assert.deepEqual([wav.length, view.getUint32(24, true), view.getInt16(46, true), view.getInt16(48, true)], [50, 16_000, 32_767, -32_767]);
});
