import assert from "node:assert/strict";
import { test } from "node:test";
import { noteTopic, testsMark } from "../src/run-notes.ts";

test("notes about tests and about git go to their own tabs, anything else stays in the conversation", () => {
  const topics = [
    "fiszki: uruchamiam npm run test…", "fiszki: npm run test: nie przeszło.\nstack", "fiszki: CI zielone.", "fiszki: testy przerwane, bo aplikacja się zamykała.",
    "fiszki: Zmiany zatwierdzone (82a7de96) i scalone do gałęzi main.", "fiszki: Wypchnięto gałąź main do origin.", "Nie scaliłem automatycznie, bo testy nie przeszły.",
    "Treść tego zadania została usunięta.",
  ].map(noteTopic);
  assert.deepEqual(topics, ["tests", "tests", "tests", "tests", "git", "git", "git", null]);
  assert.deepEqual([["a: uruchamiam npm test…"], ["npm test: nie przeszło.\nx"], ["npm test: przeszło."], []].map(testsMark), [" · trwają", " · błąd", " · OK", ""]);
});
