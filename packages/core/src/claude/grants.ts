import { reviewMark } from "@command-center/contracts";

/** Turns written by the app: the check of a result, and in older runs the local model's card check (dropped in ADR-076). Not the owner's words. */
const returnMarkers = [reviewMark, "[Weryfikacja Qwen]"];

/** What the order itself already allows, so that nothing the owner asked for is asked about a second time. */
export interface Grants { rerunCi: boolean; push: boolean }

/** Only the owner's words and task card: no pasted log, no question of the app, no return of a check. */
const ownText = (asked: string) => asked
  .replace(/<log>[\s\S]*<\/log>/g, " ") // to the last closing tag, so a log cannot close itself and speak as the owner
  .split("\n\n").filter((part) => !returnMarkers.some((mark) => part.startsWith(mark))).join("\n\n")
  .replace(/^Pytanie: .*$/gm, " ");
const ownWords = (asked: string) => ownText(asked)
  // "CI" stays as written: in lower case "ci" is a Polish pronoun.
  .split(/\bCI\b/).map((part) => part.toLowerCase()).join("CI");

const ciAsked = /(napraw|uruchom|puść|pusc|odpal|powtórz|czerwon[eay]|rerun|re-run)[^.\n]{0,40}\bCI\b|\bCI\b[^.\n]{0,40}(ponownie|jeszcze raz|na zielono)/;
const ciRefused = /(nie (uruchamiaj|odpalaj|puszczaj|ruszaj)|bez (uruchamiania )?)[^.\n]{0,30}\bCI\b/;
// Only an order: cards speak of "push notifications" and of pushing in passing.
const pushAsked = /(^|[^\p{L}])(wypchnij|zrób push|pushnij|push do (main|origin))(?!\p{L})/u;
const pushRefused = /(nie|bez)\s+(rób\s+|robić\s+)?(wypych|wypchn|push)/;

/**
 * Paths the owner wrote out, from the root or the home folder. In quotes a path may hold spaces, so there both the whole
 * and its first word are given; the caller keeps what exists. A placeholder (`/work/<name>`) ends the path above it.
 */
export function pathsNamedBy(asked: string): string[] {
  const text = ownText(asked);
  const start = String.raw`(?<![\w/~.:*>-])(?:~(?=/)|/(?=\w))`;
  const words = text.match(new RegExp(`${start}[^\\s\`"'„”<>(){}*|;]*`, "g")) ?? [];
  const quoted = [...text.matchAll(/`([^`\n]+)`|"([^"\n]+)"|„([^”\n]+)”/g)].map((m) => (m[1] ?? m[2] ?? m[3])!.trim()).filter((q) => /^(~\/|\/\w)/.test(q) && !/[<>*{}]/.test(q));
  return [...new Set([...words, ...quoted].map((path) => path.replace(/[.,:;!?]+$/, "")))];
}

export function grantsOf(asked: string): Grants {
  const text = ownWords(asked);
  return { rerunCi: ciAsked.test(text) && !ciRefused.test(text), push: pushAsked.test(text) && !pushRefused.test(text) };
}
