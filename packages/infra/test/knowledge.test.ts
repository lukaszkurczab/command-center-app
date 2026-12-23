import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeReader, openTasks } from "../src/projects/knowledge.ts";
import { tempDir } from "./helpers.ts";

test("only open tasks are listed, and a date is a deadline only when the line says so", () => {
  const [open] = openTasks("## Otwarte\n- [ ] Odnowić — przypomnienie: **2027-09-26** [[Plans/x|plan]]\n- [ ] Czekać (stan z 2026-11-23)\n- [x] zrobione");
  assert.deepEqual([open!.title, open!.tasks.map((t) => [t.text, t.due, t.line])], ["Otwarte", [["Odnowić — przypomnienie: **2027-09-26** plan", "2027-09-26", 1], ["Czekać (stan z 2026-11-23)", null, 2]]]);
});

test("notes are found by name and text, and nothing outside the vaults can be read", async (t) => {
  const root = tempDir(t);
  const vaults = join(root, "vaults");
  mkdirSync(join(vaults, "A", ".obsidian"), { recursive: true });
  writeFileSync(join(vaults, "A", "Plan wydania.md"), "---\nupdated: x\n---\nTreść o **sklepie**.");
  writeFileSync(join(vaults, "A", "inne.md"), "nic o Sklepie");
  writeFileSync(join(vaults, "A", ".obsidian", "s.md"), "sklep");
  writeFileSync(join(root, "secret.md"), "sklep");
  symlinkSync(join(root, "secret.md"), join(vaults, "A", "link.md"));
  const reader = new KnowledgeReader({ vaults });

  assert.deepEqual((await reader.search("sklep")).map((n) => n.title).sort(), ["Plan wydania", "inne"]);
  assert.equal((await reader.read("A/Plan wydania.md")).text, "Treść o **sklepie**.");
  for (const path of ["../secret.md", "A/link.md", "A/.obsidian/s.md", "A/brak.md"]) await assert.rejects(reader.read(path), { code: "NOT_FOUND" }, path);
});

test("a question asked in a sentence finds the note by its closest section when no note holds every word", async (t) => {
  const vaults = join(tempDir(t), "vaults");
  mkdirSync(join(vaults, "A"), { recursive: true });
  mkdirSync(join(vaults, "B"));
  writeFileSync(join(vaults, "A", "Baza.md"), "---\nupdated: x\n---\nWstęp o bazie.\n\n## Kopie zapasowe\nKopia zapasowa bazy powstaje raz dziennie.\n\n## Migracje\nMigracje idą po kolei.");
  writeFileSync(join(vaults, "A", "Ogród.md"), "Pomidory sadzimy w maju. Kopia planu grządek wisi w szopie.");
  writeFileSync(join(vaults, "B", "Inne.md"), "Dokumenty trzymam w szafie.");
  const reader = new KnowledgeReader({ vaults });

  const found = await reader.search("Jak często robiona jest kopia zapasowa bazy?");
  assert.deepEqual(found.map((n) => n.title), ["Baza", "Ogród"]); // three of the words beat one
  assert.match(found[0]!.snippet, /^Kopie zapasowe Kopia zapasowa bazy/); // shown from the section that answers
  assert.deepEqual((await reader.search("kopia zapasowa")).map((n) => n.title), ["Baza"]); // every word present: the exact rule decides
  assert.deepEqual((await reader.search("Gdzie są moje dokumenty?", "A")).map((n) => n.title), []); // stays inside the vault asked for
  assert.deepEqual((await reader.search("Gdzie są moje dokumenty?")).map((n) => n.title), ["Inne"]); // an ending does not hide the word
  assert.deepEqual(await reader.search("zzzqqq xyzxyz"), []); // nothing close is still nothing
});

test("notes are saved only over what was read, deleted into the trash and never written outside", async (t) => {
  const vaults = join(tempDir(t), "vaults");
  mkdirSync(join(vaults, "A"), { recursive: true });
  const reader = new KnowledgeReader({ vaults });
  const made = await reader.save("A/nowa/Plan.md", "---\ntype: plan\n---\nx\n", null);
  await assert.rejects(reader.save("A/nowa/Plan.md", "y", null), { code: "CONFLICT" });
  for (const path of ["Plan.md", "B/x.md", "A/../x.md", "A/.obsidian/x.md", "A/x.txt"]) await assert.rejects(reader.save(path, "y", null), { code: "VALIDATION" }, path);

  await reader.setStatus("A/nowa/Plan.md", "odroczony");
  assert.equal((await reader.raw("A/nowa/Plan.md")).text, "---\ntype: plan\nstatus: odroczony\n---\nx\n");
  await assert.rejects(reader.save("A/nowa/Plan.md", "stale", made.hash), { code: "CONFLICT" });

  await reader.delete("A/nowa/Plan.md", (await reader.raw("A/nowa/Plan.md")).hash);
  assert.match(readFileSync(join(vaults, "A", ".trash", "nowa", "Plan.md"), "utf8"), /odroczony/);
  await assert.rejects(reader.raw("A/nowa/Plan.md"), { code: "NOT_FOUND" });
});

test("search folds Polish letters, ranks the name first, sees changes and skips the Learn task folders", async (t) => {
  const vaults = join(tempDir(t), "vaults");
  mkdirSync(join(vaults, "A", "Learning", "Algorithms-JS", "Tasks", "two-sum"), { recursive: true });
  writeFileSync(join(vaults, "A", "Wyjazd.md"), "Zażółć gęślą w Łodzi");
  writeFileSync(join(vaults, "A", "Łódź.md"), "hotel");
  writeFileSync(join(vaults, "A", "Learning", "Algorithms-JS", "Tasks", "two-sum", "Hints.md"), "lodz");
  const reader = new KnowledgeReader({ vaults });
  assert.deepEqual((await reader.search("lodz")).map((n) => n.title), ["Łódź", "Wyjazd"]);
  assert.deepEqual((await reader.search("zazolc gesla")).map((n) => n.title), ["Wyjazd"]);
  assert.match((await reader.search("gesla"))[0]!.snippet, /gęślą/);
  assert.equal((await reader.search("lodz", undefined, 1)).length, 1);
  assert.equal(reader.link("A/Łódź.md"), "obsidian://open?vault=A&file=%C5%81%C3%B3d%C5%BA");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10_000 });
  rmSync(join(vaults, "A", "Łódź.md"));
  assert.deepEqual((await reader.search("lodz")).map((n) => n.title), ["Wyjazd"]);
});

test("ticking a task changes that line only, a changed line is refused, and the inbox grows at the end", async (t) => {
  const vaults = join(tempDir(t), "vaults");
  mkdirSync(join(vaults, "Knowledge"), { recursive: true });
  const file = join(vaults, "Knowledge", "Zadania.md");
  writeFileSync(file, "## A\r\n- [ ] jeden\r\n- [ ] jeden\r\n");
  const reader = new KnowledgeReader({ vaults });
  const task = (await reader.agenda()).sections[0]!.tasks[1]!;
  await reader.updateTask(task.path, task.line, task.raw, { done: true });
  assert.equal(readFileSync(file, "utf8"), "## A\r\n- [ ] jeden\r\n- [x] jeden\r\n");
  await assert.rejects(reader.updateTask(task.path, task.line, task.raw, { text: "dwa" }), { code: "CONFLICT" });
  await reader.addToInbox("pierwsza");
  await reader.addToInbox("druga\nlinia");
  assert.equal(readFileSync(join(vaults, "Knowledge", "Inbox.md"), "utf8"), "# Inbox\n\n## Do przejrzenia\n\n- [ ] pierwsza\n- [ ] druga linia\n");
});
