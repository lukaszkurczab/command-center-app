/** The lines the runtime writes into a run that have their own tab; null stays in the conversation. */
export function noteTopic(text: string): "tests" | "git" | null {
  if (/zatwierdzone|[Cc]hanges (in the vault )?(were not )?committed|Pushed branch|Could not push branch|Not merged|There are no changes to commit|The working copy was removed|Wypchnięto gałąź|Nie udało się wypchnąć|Nie scaliłem|Nie ma zmian do zatwierdzenia|Kopię plików usunięto/.test(text)) return "git";
  if (/uruchamiam .+…$|: (nie )?przeszło\.|testy przerwane|testy pominięte|brak skryptu „check”|^Testy się nie uruchomiły|CI (zielone|czerwone)|running .+…$|: (passed|failed)\.|tests interrupted|tests skipped|no “check” or “test” script|^The tests did not start|CI is (green|red)/.test(text)) return "tests";
  return null;
}

/** A message the app sent back to Claude after a check: what it is, the points, and the order to Claude that closes it. */
export function returnParts(text: string): { lead: string; items: string[]; order: string } {
  const [lead = "", ...rest] = text.trim().split("\n");
  const order = rest.pop() ?? "";
  return { lead, items: pointsOf(rest.join("\n")), order };
}

/** The points of a list; a line without a bullet belongs to the point above it. */
export function pointsOf(text: string): string[] {
  return text.split(/^\s*[-*•]\s+/m).map((point) => point.trim()).filter(Boolean);
}

/** A push is good news, a removed copy is only news; anything else may still need the owner. */
export function gitTone(text: string): "good" | "wait" | undefined {
  return /Wypchnięto|Pushed /.test(text) ? "good" : /usunięto|was removed/.test(text) ? undefined : "wait";
}

/** The mark on the tests tab: how the latest of those lines ended. */
export function testsMark(notes: readonly string[]): "none" | "passed" | "failed" | "running" {
  const last = notes.at(-1) ?? "";
  if (/nie przeszło|nie uruchomiły|CI czerwone|: failed\.|did not start|CI is red/.test(last)) return "failed";
  if (/(uruchamiam|running) .+…$/.test(last)) return "running";
  return /: przeszło|CI zielone|: passed\.|CI is green/.test(last) ? "passed" : "none";
}
