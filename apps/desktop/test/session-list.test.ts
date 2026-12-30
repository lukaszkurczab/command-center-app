import assert from "node:assert/strict";
import { test } from "node:test";
import { byDay, matching, messageKeys, placeOf, stillOpen } from "../src/session-list.ts";

const now = new Date(2026, 11, 24, 0, 30).getTime();
const session = (id: string, changedAt = now, title: string | null = id, cwd: string | null = `/work/${id}`) => ({ id, title, cwd, changedAt });

test("the open session stays when a newer one comes, and when it leaves the list", () => {
  const [a, b] = [session("a"), session("b")];
  assert.equal(stillOpen(null, [a, b]), a);
  assert.equal(stillOpen(b, [a, { ...b, title: "nowy tytuł" }])!.title, "nowy tytuł");
  assert.equal(stillOpen(b, [a]), b);
  assert.equal(stillOpen(null, []), null);
});

test("sessions stand under the day of their last change, by the calendar and not by 24 hours", () => {
  const days = byDay([session("a", now - 60_000 * 10), session("b", now - 60_000 * 45), session("c", now - 60_000 * 90), session("d", new Date(2026, 11, 21, 9).getTime())], now);
  assert.deepEqual(days.map((d) => [d.day, d.sessions.map((s) => s.id)]), [["Dziś", ["a"]], ["Wczoraj", ["b", "c"]], ["poniedziałek, 21 grudnia", ["d"]]]);
});

test("the filter reads the title and the folder, also of a session without them", () => {
  const list = [session("Koszyk"), session("x", now, null, null)];
  assert.deepEqual(matching(list, " KOSZ ").map((s) => s.id), ["Koszyk"]);
  assert.deepEqual(matching(list, "bez tytułu").map((s) => s.id), ["x"]);
  assert.equal(matching(list, "").length, 2);
});

test("a path is cut before its last folder", () => {
  assert.deepEqual(placeOf("/work/shop/"), { parent: "/work/", folder: "shop" });
  assert.deepEqual(placeOf("/"), { parent: "", folder: "/" });
});

test("a message keeps its key when an older one drops off, and repeated words get their own", () => {
  const say = (text: string) => ({ role: "user", text });
  const before = messageKeys([say("a"), say("dalej"), say("dalej")]);
  assert.equal(new Set(before).size, 3);
  assert.deepEqual(messageKeys([say("dalej"), say("dalej"), say("b")]).slice(0, 2), before.slice(1));
});
