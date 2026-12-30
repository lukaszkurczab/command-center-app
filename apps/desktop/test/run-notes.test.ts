import assert from "node:assert/strict";
import { test } from "node:test";
import { gitTone, noteTopic, pointsOf, returnParts, testsMark } from "../src/run-notes.ts";

test("notes about tests and about git go to their own tabs, anything else stays in the conversation", () => {
  const topics = [
    "fiszki: uruchamiam npm run test…", "fiszki: npm run test: nie przeszło.\nstack", "fiszki: CI zielone.", "fiszki: testy przerwane, bo aplikacja się zamykała.",
    "fiszki: Zmiany zatwierdzone (82a7de96) i scalone do gałęzi main.", "fiszki: Wypchnięto gałąź main do origin.", "Nie scaliłem automatycznie, bo testy nie przeszły.",
    "Treść tego zadania została usunięta.",
  ].map(noteTopic);
  assert.deepEqual(topics, ["tests", "tests", "tests", "tests", "git", "git", "git", null]);
  assert.deepEqual(["a: testy pominięte, bo scalasz bez nich.", "a: tests skipped, because you merge without them."].map((text) => [noteTopic(text), testsMark([text])]), [["tests", "none"], ["tests", "none"]]);
  assert.deepEqual([["a: uruchamiam npm test…"], ["npm test: nie przeszło.\nx"], ["npm test: przeszło."], []].map(testsMark), ["running", "failed", "passed", "none"]);
});

test("the same notes in English go to the same places", () => {
  const topics = [
    "cards: running pnpm test…", "cards: pnpm test: failed.\nstack", "cards: CI is green.", "cards: no “check” or “test” script, so nothing was run.", "cards: tests interrupted because the app was closing.",
    "cards: Changes committed (82a7de96) and merged into branch main.", "cards: Pushed branch main to origin.", "Not merged automatically: the tests failed.", "Vault changes were not committed: x", "There are no changes to commit.",
    "The conversation was deleted after 30 days.",
  ].map(noteTopic);
  assert.deepEqual(topics, ["tests", "tests", "tests", "tests", "tests", "git", "git", "git", "git", "git", null]);
  assert.deepEqual([["a: running npm test…"], ["npm test: failed.\nx"], ["npm test: passed."], ["a: CI is red.\nx"]].map(testsMark), ["running", "failed", "passed", "failed"]);
  assert.deepEqual(["cards: Pushed branch main to origin.", "The working copy was removed: nothing was lost.", "Not merged automatically: the tests failed."].map(gitTone), ["good", undefined, "wait"]);
});

test("a message after a check splits into its points, with the evidence kept under each", () => {
  assert.deepEqual(returnParts("Znalazła braki:\n- Opcja D da się obronić.\nplik.json, pytanie 13 - dowód\n- Drugi brak.\nNapraw każdy."), {
    lead: "Znalazła braki:", items: ["Opcja D da się obronić.\nplik.json, pytanie 13 - dowód", "Drugi brak."], order: "Napraw każdy.",
  });
  assert.deepEqual(returnParts("Konflikt: pogódź pliki."), { lead: "Konflikt: pogódź pliki.", items: [], order: "" });
  assert.deepEqual([pointsOf("- symulator\n- wydruk"), pointsOf("symulator")], [["symulator", "wydruk"], ["symulator"]]);
});

test("only a git note that may need the owner is marked as waiting", () => {
  assert.deepEqual(["fiszki: Wypchnięto gałąź main do origin.", "Kopię plików usunięto: nie było w niej niczego, czego nie masz u siebie.", "Nie scaliłem automatycznie, bo testy nie przeszły."].map(gitTone), ["good", undefined, "wait"]);
});
