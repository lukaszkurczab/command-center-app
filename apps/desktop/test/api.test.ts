import assert from "node:assert/strict";
import { test } from "node:test";
import { call } from "../src/api.ts";
import { errorText } from "../src/texts.ts";

test("an answer of the wrong shape is told in plain words, not as a list of fields", async (t) => {
  t.mock.method(console, "error", () => {});
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async () => ({}) } } });
  await assert.rejects(call("runs.get", { id: "a" }), (error) => {
    assert.equal(errorText(error), "Nie udało się odczytać tych danych. Uruchom aplikację ponownie.");
    return true;
  });
});
