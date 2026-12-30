import assert from "node:assert/strict";
import { test } from "node:test";
import { dayAhead, noTask } from "../src/learn-lead.ts";

test("a skipped or unreadable task is not called nothing to do", () => {
  const next = { upcoming: "2026-12-30", problems: [] };
  assert.equal(noTask(next, 0), "Na dziś nie ma nic do zrobienia.");
  assert.equal(noTask(next, 1), "Nie ma innego zadania.");
  assert.equal(noTask({ ...next, problems: ["x"] }, 0), "Części zadań nie udało się odczytać.");
  assert.equal(noTask({ upcoming: null, problems: [] }, 0), "Nie ma zadań do zrobienia.");
});

test("a coming day is told by its distance and its date", () => {
  const evening = new Date(2026, 11, 27, 23, 30);
  assert.equal(dayAhead("2026-12-28", evening), "jutro, 28 grudnia");
  assert.equal(dayAhead("2027-01-03", evening), "za 7 dni, 3 stycznia");
  assert.equal(dayAhead("2026-10-26", new Date(2026, 9, 24)), "pojutrze, 26 października", "over the clock change");
});
