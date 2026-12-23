import assert from "node:assert/strict";
import { test } from "node:test";
import type { Flow, Project, RunSummary } from "@command-center/contracts";
import { flowId, flowPrompt, flowRuns, flowRunTitle, placeFlow } from "../src/flow.ts";

const step = (id: string, lane: Flow["steps"][number]["lane"]) => ({ id, lane, name: id, what: "x", functions: [], risks: [] });
const link = (from: string, to: string) => ({ from, to, data: "x", when: null });

test("a call stands under its caller, an answer goes right, and no line runs through a tile", () => {
  const flow: Flow = {
    title: "x", summary: "x", commits: [],
    steps: [step("form", "screen"), step("send", "frontend"), step("db", "external"), step("ok", "screen"), step("bad", "screen"), step("lone", "screen")],
    links: [link("form", "send"), link("send", "db"), link("db", "send"), link("send", "ok"), link("db", "bad"), link("bad", "form")],
  };
  const placed = placeFlow(flow);
  const at = Object.fromEntries(placed.steps.map((s) => [s.step.id, s]));
  assert.equal(at["form"]!.x, at["send"]!.x);
  assert.equal(at["send"]!.x, at["db"]!.x);
  assert.ok(at["db"]!.x < at["ok"]!.x && at["ok"]!.x < at["bad"]!.x);
  assert.equal(new Set(placed.steps.map((s) => `${s.x}/${s.y}`)).size, 6);
  assert.deepEqual(placed.lanes.map((l) => l.lane), ["screen", "frontend", "external"]);
  assert.ok(placed.steps.every((s) => s.x + placed.tileWidth <= placed.width && s.y + s.height <= placed.height));
  // Question and answer share one line; every other link has a line of its own.
  assert.deepEqual(placed.lines.map((l) => [l.from, l.to, l.start, l.end]), [["form", "send", false, true], ["send", "db", true, true], ["send", "ok", false, true], ["db", "bad", false, true], ["bad", "form", false, true]]);
  assert.equal(placed.steps.flatMap((s) => s.calls).length + placed.lines.filter((l) => l.text).length, flow.links.length);
  // No line runs through a tile it does not belong to.
  for (const line of placed.lines.filter((l) => l.text)) {
    const points = [...line.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    points.slice(1).forEach(([x, y], i) => {
      const [px, py] = points[i]!;
      const hit = placed.steps.find((s) => Math.max(x, px) > s.x + 1 && Math.min(x, px) < s.x + placed.tileWidth - 1 && Math.max(y, py) > s.y + 1 && Math.min(y, py) < s.y + s.height - 1);
      assert.equal(hit, undefined, `${line.from} → ${line.to}`);
    });
  }
});

test("a run is matched to its flow by the file name, and only within its project", () => {
  assert.equal(flowId("  Usunięcie konta — Łódź! "), "usuniecie-konta-lodz");
  const run = (id: string, name: string, repositoryName: string, queuedAt: number) => ({ id, title: flowRunTitle(name), repositoryName, queuedAt }) as RunSummary;
  const project = { repos: [{ name: "web" }] } as Project;
  const found = flowRuns([run("new", "logowanie", "web", 2), run("old", "Logowanie", "web", 1), run("other", "Zakup", "inne", 3)], project);
  assert.deepEqual([...found].map(([id, r]) => [id, r.id]), [["logowanie", "new"]]);
});

test("the order names the file and the format, and says whether to start from the old one", () => {
  const fresh = flowPrompt("Logowanie", "/v/Przepływy/logowanie.json", false);
  assert.match(fresh, /\/v\/Przepływy\/logowanie\.json/);
  assert.match(fresh, /"lane".*"external"/);
  assert.match(flowPrompt("Logowanie", "/v", true), /Plik już istnieje/);
});
