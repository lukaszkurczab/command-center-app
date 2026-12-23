import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Voice } from "../src/index.ts";
import { tempDir } from "./helpers.ts";

const children = { spawn: async (o: any) => o.onStarted(spawn(o.command, o.args, { env: o.env })) } as never;

test("the downloaded voice is preferred and the text arrives through stdin", async (t) => {
  const dir = tempDir(t);
  const say = join(dir, "say");
  writeFileSync(say, `#!/bin/sh\nif [ "$2" = "?" ]; then printf 'Zosia               pl_PL    # a\\nKrzysztof (Enhanced) pl_PL    # b\\n'; else echo "$@" > ${dir}/args; cat > ${dir}/text; fi\n`, { mode: 0o755 });
  const voice = new Voice(children, { dataDir: dir, say });
  const ended = new Promise<string>((resolve) => (voice.onEnded = resolve));
  await voice.speak("m1", "dzień dobry");
  assert.equal(await ended, "m1");
  assert.equal(readFileSync(join(dir, "args"), "utf8").trim(), "-v Krzysztof (Enhanced) -f -");
  assert.equal(readFileSync(join(dir, "text"), "utf8"), "dzień dobry");
});

test("an installed Piper voice reads, a bit faster, and the sound file does not stay", async (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "piper", "venv", "bin"), { recursive: true });
  mkdirSync(join(dir, "piper", "voices"), { recursive: true });
  writeFileSync(join(dir, "piper", "voices", "pl_PL-darkman-medium.onnx"), "");
  // Stands in for python: writes the file named after -f.
  writeFileSync(join(dir, "piper", "venv", "bin", "python"), `#!/bin/sh\necho "$@" > ${dir}/args\nwhile [ "$1" != "-f" ]; do shift; done\ncat > "$2"\n`, { mode: 0o755 });
  const play = join(dir, "play");
  writeFileSync(play, `#!/bin/sh\ncp "$1" ${dir}/played\n`, { mode: 0o755 });
  const voice = new Voice(children, { dataDir: dir, play });
  const ended = new Promise<string>((resolve) => (voice.onEnded = resolve));
  await voice.speak("m2", "cześć");
  assert.equal(await ended, "m2");
  assert.match(readFileSync(join(dir, "args"), "utf8"), /darkman.*--length-scale 0\.9/);
  assert.equal(readFileSync(join(dir, "played"), "utf8"), "cześć");
  assert.deepEqual(readdirSync(join(dir, "piper")).sort(), ["venv", "voices"]);
});
