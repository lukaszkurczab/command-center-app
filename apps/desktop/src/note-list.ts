import { tr } from "@command-center/contracts";
import type { RpcResult } from "@command-center/contracts";

/** What the list of notes says in place of notes, or beside older ones; empty when the list speaks for itself. `count` is null before the first answer. */
export function listState({ query, vault, count, waiting }: { query: string; vault: string; count: number | null; waiting: boolean }): string {
  const asked = query.trim();
  if (waiting || count === null) return asked ? tr("Szukam…", "Searching…") : tr("Wczytuję notatki…", "Loading notes…");
  if (count > 0) return "";
  if (asked) return tr(`Żadna notatka${vault ? ` w projekcie ${vault}` : ""} nie pasuje do „${asked}”.`, `No note${vault ? ` in the project ${vault}` : ""} matches “${asked}”.`);
  return vault ? tr(`W projekcie ${vault} nie ma jeszcze notatek.`, `There are no notes in the project ${vault} yet.`) : tr("Nie ma jeszcze notatek.", "There are no notes yet.");
}

/** Why the search by meaning may miss a note; null when it covers all of them. */
export function meaningNote({ state, indexed, total }: RpcResult<"notes.meaning">): string | null {
  if (state === "off") return tr("Szukam samymi słowami: Ollama nie odpowiada albo brakuje modelu bge-m3.", "Searching by words only: Ollama is not responding or the bge-m3 model is missing.");
  return state === "working" ? tr(`Szukanie po znaczeniu: gotowe ${indexed} z ${total} notatek, reszta liczy się w tle. Do tego czasu odpowiedzi mogą być słabsze.`, `Search by meaning: ${indexed} of ${total} notes ready, the rest is being processed in the background. Until then answers may be weaker.`) : null;
}

/** The folders a note lies in, without its own name, which is its title. */
export const folderOf = (path: string) => path.split("/").slice(0, -1).join(" › ");
