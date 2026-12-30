import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectReader, withDeadline } from "../src/projects/reader.ts";
import type { GitRunner } from "../src/system/git-runner.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingDeviceChecks, programPlan, stateBehind, stateSection, waitingSection } from "../src/projects/notes.ts";

test("the newest dated state section wins and wikilinks become words", () => {
  const found = stateSection("# X\n## Stan — 2026-12-17\nstare\n## Stan — 2026-12-18\nnowe, zob. [[docs/a|plan]]\n### szczegół\nteż\n## Inne\nnie\n## Stan tej notatki\nnie");
  assert.deepEqual(found, { heading: "Stan — 2026-12-18", text: "nowe, zob. plan\n### szczegół\nteż", date: "2026-12-18" });
  assert.equal(stateSection("# X\n## Punkt wejścia\n"), null);
  // A day written the Polish way counts as a date, so the newest entry wins in either spelling.
  assert.equal(stateSection("## Stan na 07.12.2026\nstare\n## Stan na 22.12.2026 — testy\nnowe")?.date, "2026-12-22");
  assert.equal(stateSection("## Stan w skrócie\nbez daty")?.date, "");
});

test("the state is behind the code only when commits are more than three days newer", () => {
  assert.equal(stateBehind("2026-12-07", Date.parse("2026-12-10T22:00:00Z")), false);
  assert.equal(stateBehind("2026-12-07", Date.parse("2026-12-11T09:00:00Z")), true);
  assert.equal(stateBehind("2026-12-07", 0), false); // a vault without code
});

test("the owner's list is read item by item, and a missing section differs from an empty one", () => {
  const page = "# X\n## Czeka na właściciela\n1. Wybrać dostawcę kont, zob. [[Plan kont|plan]]\n   szczegóły pod spodem\n- Zgoda na publikację\n- ~~Licencja~~ Rozstrzygnięte 24.12.2026.\n## Stan — 2026-12-23\n- to nie czeka";
  assert.deepEqual(waitingSection(page), ["Wybrać dostawcę kont, zob. plan", "Zgoda na publikację"]);
  assert.deepEqual(waitingSection("## Czeka na właściciela\nNic.\n"), []);
  assert.deepEqual(waitingSection("## Czeka na właściciela\n- Nic. Sprawa kodu zamknięta 26.12.2026.\n- Nic nie czeka.\n- Brak zapisanych spraw do decyzji.\n- [x] Nazwa\n"), []);
  const open = ["Brak zgody na publikację", "Brak sprawdzonej kopii", "Nic nie działa po aktualizacji: cofnąć?", "Nicea czy Rzym?"]; // these only sound like "nothing waits"
  assert.deepEqual(waitingSection(`## Czeka na właściciela\n${open.map((o) => `- ${o}`).join("\n")}`), open);
  assert.equal(waitingSection("# X\n## Stan — 2026-12-23\nok"), null);
});

test("the plan shows what waits for the owner and only work that can start", () => {
  const item = (id: string, status: string, depends_on: string[] = []) => ({ id, title: id, stage: "S0", status, depends_on });
  const plan = programPlan(JSON.stringify({
    stages: [{ id: "S0", name: "Teraz", order: 0 }],
    items: [item("A", "zamkniete"), item("B", "zaplanowane", ["A"]), item("C", "zaplanowane", ["B"]), item("D", "gotowe"), item("E", "czeka_decyzja"), item("F", "odroczone"), item("G", "w_toku")],
    decisions: [{ id: "O1", question: "Konto?", rec: "Założyć", status: "otwarta" }, { id: "O2", question: "x", status: "rozstrzygnieta" }],
    blockers: [{ id: "B1", text: "b", status: "zamkniety" }],
  }), () => null);
  assert.deepEqual(plan.next.map((t) => t.id), ["D", "B"]);
  assert.deepEqual(plan.decisions.map((d) => d.id), ["O1", "E"]);
  assert.deepEqual(plan.stages, [{ id: "S0", name: "Teraz", total: 6, done: 1, active: 1 }]);
  assert.equal(plan.blockers.length, 0);
});

test("a device check stays on the list until the device column passes", () => {
  const table = "| Pozycja | Kod | Symulator | Urządzenie | Scenariusz |\n| --- | --- | --- | --- | --- |\n| A | x | **PASS** | **PASS 12.12** | s |\n| B | x | **PASS** | do wykonania | s |\n| C | x | ok | **PASS częściowy** | s |";
  assert.deepEqual(pendingDeviceChecks(table), ["B", "C"]);
});

test("a read that macOS holds back ends with the path instead of hanging", async () => {
  await assert.rejects(withDeadline("/vault/Start.md", new Promise(() => {}), 10), /vault\/Start\.md/);
  assert.equal(await withDeadline("/x", Promise.resolve(1), 10), 1);
});

test("a vault off the standard says what it lacks, and notes newer than the state count like code", async () => {
  const vaults = mkdtempSync(join(tmpdir(), "vaults-"));
  for (const [name, start] of [["Fresh", "## Stan — 2026-12-09\n\nDziała.\n\n## Czeka na właściciela\n\n- Wybrać nazwę.\n"], ["Stale", "## Stan — 2026-12-01\n\nDziała.\n"], ["Bare", "# Bare\n"]] as const) {
    mkdirSync(join(vaults, name));
    writeFileSync(join(vaults, name, "Start.md"), start);
  }
  // The vault's notes last changed on 2026-12-10, whichever vault is asked.
  const git = { run: async () => ({ stdout: `${Date.parse("2026-12-10") / 1000}\n`, truncated: false }) } as unknown as GitRunner;
  const byName = Object.fromEntries((await new ProjectReader(git, { vaults, code: mkdtempSync(join(tmpdir(), "code-")) }).list()).map((p) => [p.name, p]));
  assert.deepEqual(byName.Fresh!.problems, []);
  assert.deepEqual(byName.Fresh!.waiting, ["Wybrać nazwę."]);
  assert.deepEqual(byName.Stale!.problems, ["Stan z 2026-12-01 jest starszy niż notatki sejfu: ostatnia zmiana 2026-12-10.", "Start.md nie ma sekcji „Czeka na właściciela”."]);
  assert.deepEqual(byName.Bare!.problems, ["Start.md nie ma sekcji „Stan — RRRR-MM-DD”.", "Start.md nie ma sekcji „Czeka na właściciela”."]);
});
