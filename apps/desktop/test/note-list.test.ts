import assert from "node:assert/strict";
import { test } from "node:test";
import { folderOf, listState, meaningNote } from "../src/note-list.ts";

test("reading, searching and finding nothing are told apart", () => {
  const list = { query: "", vault: "", count: null, waiting: false };
  assert.equal(listState(list), "Wczytuję notatki…");
  assert.equal(listState({ ...list, query: "sklep", count: 0, waiting: true }), "Szukam…", "an answer to an older question is not an answer");
  assert.equal(listState({ ...list, query: " sklep ", count: 0 }), "Żadna notatka nie pasuje do „sklep”.");
  assert.equal(listState({ ...list, query: "sklep", vault: "Trasa", count: 0 }), "Żadna notatka w projekcie Trasa nie pasuje do „sklep”.");
  assert.equal(listState({ ...list, query: "  ", vault: "Trasa", count: 0 }), "W projekcie Trasa nie ma jeszcze notatek.");
  assert.equal(listState({ ...list, count: 3 }), "");
});

test("the search by meaning speaks only when it does not cover every note", () => {
  assert.equal(meaningNote({ indexed: 3, total: 3, state: "idle" }), null);
  assert.match(meaningNote({ indexed: 12, total: 40, state: "working" })!, /12 z 40/);
  assert.match(meaningNote({ indexed: 0, total: 40, state: "off" })!, /samymi słowami/);
});

test("a note's place leaves out its own name", () => {
  assert.equal(folderOf("Zielnik/Plany/Wydanie.md"), "Zielnik › Plany");
});
