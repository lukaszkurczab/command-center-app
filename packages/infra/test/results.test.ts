import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Results } from "../src/claude/results.ts";
import { tempDir } from "./helpers.ts";

test("a result is kept as a copy, read in pieces and saved under a free name", (t) => {
  const work = tempDir(t);
  const results = new Results(tempDir(t));
  const film = join(work, "film.mp4");
  const bytes = Buffer.from(Array.from({ length: 2_500_000 }, (_, i) => i % 251));
  writeFileSync(film, bytes);

  assert.deepEqual(results.add("run", film, " Film ", 1_000), { at: 1_000, title: "Film", name: "film.mp4", kind: "video", type: "video/mp4", size: bytes.length });
  writeFileSync(film, "second cut");
  results.add("run", film, "", 2_000);
  assert.deepEqual(results.list("run").map((r) => [r.at, r.title, r.size]), [[2_000, "film.mp4", 10], [1_000, "Film", bytes.length]]);

  // The first version is still whole, though the file it came from was overwritten.
  const pieces: Buffer[] = [];
  for (let next: number | null = 0; next !== null;) {
    const piece = results.read("run", 1_000, next);
    pieces.push(Buffer.from(piece.data, "base64"));
    next = piece.next;
  }
  assert.equal(pieces.length, 3);
  assert.ok(Buffer.concat(pieces).equals(bytes));

  const downloads = tempDir(t);
  assert.equal(results.save("run", 2_000, downloads), join(downloads, "film.mp4"));
  assert.equal(results.save("run", 2_000, downloads), join(downloads, "film 2.mp4"));
  assert.equal(readFileSync(join(downloads, "film 2.mp4"), "utf8"), "second cut");

  assert.throws(() => results.add("run", join(work, "notes.pdf"), "x"), /takes these files/);
  assert.throws(() => results.add("run", join(work, "missing.mp4"), "x"), /No such file/);
  assert.throws(() => results.read("run", 3_000, 0), /No such result/);
  for (let i = 1; i <= 14; i++) results.add("run", film, "x", 3_000 + i);
  assert.equal(results.list("run").length, 12);
  results.remove("run");
  assert.deepEqual(results.list("run"), []);
});
