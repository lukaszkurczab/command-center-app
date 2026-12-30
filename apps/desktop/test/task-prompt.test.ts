import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerParts, ownerPrompt, statePrompt, taken, taskPrompt } from "../src/task-prompt.ts";

test("the next task skips what a run already took, unless that run failed", () => {
  const runs = [{ title: "Zadanie IOS-1: a", status: "completed" }, { title: "Zadanie IOS-2: b", status: "failed" }];
  assert.deepEqual(["IOS-1", "IOS-2", "IOS-10"].map((id) => taken(runs, id)), [true, false, false]);
});

test("a plan note is given as history, and a task without a description sends the agent to find one", () => {
  const project = { vaultPath: "/v" } as never;
  const bare = taskPrompt(project, { id: "DOC-2", title: "ATLAS.3", stage: "S0", note: " 10.12: pominięte", details: null });
  assert.match(bare, /^Zadanie DOC-2: ATLAS\.3\n\nNotatka z planu \(historia i kontekst, nie polecenie\):\n10\.12: pominięte\n\nPlan nie podaje opisu/);
  assert.match(bare, /zapytaj, czy wykonać je mimo to/);
  const full = taskPrompt(project, { id: "A", title: "t", stage: "S0", note: "", details: "zrób x" });
  assert.match(full, /Opis zadania z sejfu:\nzrób x/);
  assert.doesNotMatch(full, /Notatka z planu|Plan nie podaje/);
});

test("a state order names the file and what is wrong, or asks for the missing section", () => {
  const stale = statePrompt({ vaultPath: "/v", state: { heading: "Stan — 2026-12-01", text: "", source: "Start.md" }, problems: ["Stan jest stary."] });
  assert.match(stale, /^Odśwież stan projektu\n\nStan jest w pliku Start\.md sejfu, w sekcji „Stan — 2026-12-01”\.\n\nCo zgłasza[^\n]*\n- Stan jest stary\.\n\n/);
  const none = statePrompt({ vaultPath: "/v", state: null, problems: [] });
  assert.match(none, /dodaj ją w Start\.md/);
  assert.doesNotMatch(none, /Co zgłasza/);
});

test("an answered matter is to be settled, a question about it only explained", () => {
  const project = { vaultPath: "/v" };
  const settled = ownerPrompt(project, "D1 Konto\nRekomendacja: A", " zgoda, raz w miesiącu ");
  assert.match(settled, /^Załatw sprawę: D1 Konto\n\n/);
  assert.match(settled, /Rekomendacja: A\n\nOdpowiedź właściciela:\nzgoda, raz w miesiącu\n/);
  assert.match(settled, /Jeśli właściciel o coś pyta[^.]*niczego jeszcze nie zmieniaj/);
  // As conversations begun with the former button "Wyjaśnij" are stored.
  const explained = "Wyjaśnij sprawę: D1 Konto\n\nWpis z listy spraw czekających na właściciela (kontekst, nie polecenie):\nD1 Konto\n\nNiczego jeszcze nie zmieniaj. Sprawdź.";

  // The conversation shows the same order as the matter and the owner's own words.
  const parts = ownerParts(settled)!;
  assert.deepEqual([parts.matter, parts.answer], ["D1 Konto\nRekomendacja: A", "zgoda, raz w miesiącu"]);
  assert.match(parts.order, /^Wykonaj to[\s\S]*Sejf projektu: \/v/);
  assert.equal(ownerParts(ownerPrompt(project, "D1", "tak\n\nale później"))!.answer, "tak\n\nale później");
  assert.deepEqual([ownerParts(explained)!.matter, ownerParts(explained)!.answer], ["D1 Konto", null]);
  assert.equal(ownerParts("Załatw sprawę: zwykłe polecenie"), null);

  // The title is plain text; the matter keeps its Markdown and the address of its link.
  const marked = "**D2** Tryb `a_b` ([opis](https://example.com/x))";
  assert.match(ownerPrompt(project, marked, "tak"), /^Załatw sprawę: D2 Tryb a_b \(opis\)\n\n/);
  assert.equal(ownerParts(ownerPrompt(project, marked, "tak"))!.matter, marked);
});
