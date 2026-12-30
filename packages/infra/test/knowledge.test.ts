import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeReader, openTasks } from "../src/projects/knowledge.ts";
import { NoteVectors } from "../src/projects/vectors.ts";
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

test("a question in other words than the note finds it by meaning, only when asked to and only while the model answers", async (t) => {
  const root = tempDir(t), vaults = join(root, "vaults"), file = join(root, "data", "vectors.sqlite");
  mkdirSync(join(vaults, "A"), { recursive: true });
  mkdirSync(join(vaults, "B"));
  writeFileSync(join(vaults, "A", "Aplikacja żywieniowa.md"), "---\nupdated: x\n---\nWstęp do projektu, kilka zdań.\n\n## Zakres\nLicznik kalorii i posiłków na cały tydzień.");
  writeFileSync(join(vaults, "A", "Ogród.md"), "Pomidory sadzimy w maju, a grządki podlewamy wieczorem.");
  writeFileSync(join(vaults, "B", "Przepisy.md"), "Lista posiłków na święta i zakupy do nich.");
  // A stand-in for the model: texts about food point one way, texts about the garden another.
  let calls = 0, down = false;
  const embed = async (texts: string[]) => {
    calls++;
    if (down) throw new Error("no model");
    return texts.map((text) => [/jedzeni|posiłk|kalori/i.test(text) ? 1 : 0, /pomidor|grządk/i.test(text) ? 1 : 0, 0.1]);
  };
  const reader = new KnowledgeReader({ vaults, vectors: new NoteVectors(file, embed) });
  const titles = async (question: string, vault?: string, meaning = true) => (await reader.search(question, vault, 5, meaning)).map((n) => n.title);
  const indexed = async (r: KnowledgeReader) => { while ((await r.meaning()).state === "working") await new Promise((done) => setTimeout(done, 5)); return (await r.meaning()).indexed; };

  assert.deepEqual(await titles("apka o jedzeniu", undefined, false), []); // by words alone nothing, and no model is called
  assert.equal(calls, 0);
  assert.deepEqual(await titles("apka o jedzeniu"), []); // the first question only starts the index
  assert.equal(await indexed(reader), 3);
  const found = await reader.search("apka o jedzeniu", undefined, 5, true);
  assert.deepEqual(found.map((n) => n.title), ["Aplikacja żywieniowa", "Przepisy", "Ogród"]);
  assert.match(found[0]!.snippet, /^Zakres Licznik kalorii/); // shown from the section that means it
  const [passage] = await reader.passages("apka o jedzeniu", "A", 1); // the whole section, not a line of it, and nothing before it
  assert.deepEqual(passage, { path: "A/Aplikacja żywieniowa.md", title: "Aplikacja żywieniowa", vault: "A", text: "## Zakres\nLicznik kalorii i posiłków na cały tydzień." });
  assert.deepEqual(await reader.passages("apka o jedzeniu", "../A"), []);
  assert.deepEqual(await titles("apka o jedzeniu", "B"), ["Przepisy"]); // stays inside the vault asked for
  assert.deepEqual((await titles("Co sadzimy w maju i gdzie jest jedzenie?"))[0], "Ogród"); // words and meaning agree: first

  // A changed note is embedded again; the rest comes from the file, also for a new reader.
  writeFileSync(join(vaults, "A", "Ogród.md"), "Posiłki z własnych pomidorów.");
  const before = calls;
  const again = new KnowledgeReader({ vaults, vectors: new NoteVectors(file, embed) });
  await again.search("apka o jedzeniu", undefined, 5, true);
  assert.equal(await indexed(again), 3);
  assert.equal(calls, before + 1); // the one changed note; the question waits for it, answered by words

  down = true;
  assert.deepEqual(await titles("Gdzie są pomidory?"), ["Ogród"]); // the model is gone: words alone still answer
  assert.equal((await reader.meaning()).state, "off");
  assert.equal((await new KnowledgeReader({ vaults }).meaning()).state, "off"); // no vectors at all
});

test("while only a few notes are ready, words alone rank them; a vault that is ready is searched by meaning", async (t) => {
  const root = tempDir(t), vaults = join(root, "vaults");
  mkdirSync(join(vaults, "A"), { recursive: true });
  mkdirSync(join(vaults, "B"));
  writeFileSync(join(vaults, "A", "Przypadkowa.md"), "Zupełnie inna sprawa, dość długa.");
  for (const n of [1, 2, 3]) writeFileSync(join(vaults, "B", `Notatka ${n}.md`), `Tekst numer ${n}, który nic nie mówi.`);
  writeFileSync(join(vaults, "B", "Rozmowa.md"), "Przygotowanie do rozmowy trwa do stycznia.");
  // The smallest vault goes first; the model then stops at the first note of the other one.
  const embed = (texts: string[]) => texts.some((text) => /^(Notatka|Rozmowa)/.test(text)) ? new Promise<number[][]>(() => {}) : Promise.resolve(texts.map(() => [1, 0]));
  const reader = new KnowledgeReader({ vaults, vectors: new NoteVectors(join(root, "vectors.sqlite"), embed) });
  const titles = async (question: string, vault?: string) => (await reader.passages(question, vault)).map((p) => p.title);
  await titles("start");
  while ((await reader.meaning()).indexed < 1) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(await titles("Kiedy mam rozmowę?"), ["Rozmowa"]);
  assert.deepEqual(await titles("Kiedy mam rozmowę?", "A"), ["Przypadkowa"]);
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
