import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Whisper, whisperModel } from "../src/index.ts";
import { tempDir } from "./helpers.ts";

const children = { spawn: async (o: any) => o.onStarted(spawn(o.command, o.args, { env: o.env })) } as never;
const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(60)]);

test("a recording is transcribed and not kept; without the model nothing runs", async (t) => {
  const dataDir = tempDir(t);
  const binary = join(dataDir, "fake-whisper");
  writeFileSync(binary, "#!/bin/sh\necho '  Dzień dobry,\n  świecie.  '\n", { mode: 0o755 });
  const whisper = new Whisper(children, { binary, dataDir });
  assert.equal(whisper.status().ready, false);
  await assert.rejects(whisper.transcribe(wav), { code: "VALIDATION" });
  mkdirSync(join(dataDir, "models"));
  writeFileSync(join(dataDir, "models", whisperModel), "");
  assert.equal(await whisper.transcribe(wav), "Dzień dobry, świecie.");
  await assert.rejects(whisper.transcribe(Buffer.from("nope")), { code: "VALIDATION" });
  assert.deepEqual(readdirSync(join(dataDir, "models")), [whisperModel]);
});
