/** The lines the runtime writes into a run that have their own tab; null stays in the conversation. */
export function noteTopic(text: string): "tests" | "git" | null {
  if (/zatwierdzone|Wypchnięto gałąź|Nie udało się wypchnąć|Nie scaliłem|Nie ma zmian do zatwierdzenia|Kopię plików usunięto/.test(text)) return "git";
  if (/uruchamiam .+…$|: (nie )?przeszło\.|testy przerwane|brak skryptu „check”|^Testy się nie uruchomiły|CI (zielone|czerwone)/.test(text)) return "tests";
  return null;
}

/** The mark on the tests tab: how the latest of those lines ended. */
export function testsMark(notes: readonly string[]): "" | " · OK" | " · błąd" | " · trwają" {
  const last = notes.at(-1) ?? "";
  if (/nie przeszło|nie uruchomiły|CI czerwone/.test(last)) return " · błąd";
  if (/uruchamiam .+…$/.test(last)) return " · trwają";
  return /: przeszło|CI zielone/.test(last) ? " · OK" : "";
}
