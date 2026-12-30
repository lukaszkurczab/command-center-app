import { tr } from "@command-center/contracts";
import type { RunSummary } from "@command-center/contracts";
import { awaitsOwner, runLabel, runMood, runTone } from "./texts.ts";

/** What stands largest over the course of Claude's work: what is not saved or not readable, otherwise how a run ends with these settings. */
export function courseLead({ unsaved, broken, checked, autoMerge }: { unsaved: string[]; broken: string[]; checked: boolean; /** null: not read */ autoMerge: boolean | null }): { title: string; hint: string } {
  if (unsaved.length > 0) return { title: tr(`Niezapisane zmiany: ${unsaved.join(", ")}`, `Unsaved changes: ${unsaved.join(", ")}`), hint: tr("Zaczną działać, gdy je zapiszesz.", "They take effect once you save them.") };
  if (broken.length > 0) return { title: tr(`Nieczytelne ustawienia: ${broken.join(", ")}`, `Unreadable settings: ${broken.join(", ")}`), hint: tr("Zapisanych ustawień nie da się odczytać, więc działają domyślne.", "The saved settings can't be read, so the defaults are used.") };
  const hint = tr("Kliknij krok, żeby go zmienić.", "Click a step to change it.");
  if (!checked) return { title: tr("Nic nie scala się samo", "Nothing merges by itself"), hint: tr(`Sprawdzenie wyniku jest wyłączone. ${hint}`, `The result check is turned off. ${hint}`) };
  if (autoMerge === null) return { title: tr("Od polecenia do scalenia", "From prompt to merge"), hint };
  return autoMerge ? { title: tr("Praca bez braków scala się sama", "Work without gaps merges by itself"), hint } : { title: tr("Praca czeka na Twoje scalenie", "Work waits for you to merge it"), hint };
}

/** A finished run that left no file. While it asks or its result is checked, it is not over yet. */
const wroteNothing = (run: RunSummary) => run.status === "completed" && !awaitsOwner(run) && run.plan?.review?.state !== "running";
export const writingText = (run: RunSummary) => (wroteNothing(run) ? tr("Skończone bez zapisanego przepływu", "Finished without a saved flow") : runLabel(run));
export const writingTone = (run: RunSummary) => (wroteNothing(run) ? "bad" : runTone(run));
export const writingMood = (run: RunSummary) => (wroteNothing(run) ? "calm" : runMood(run));

/** What the owner must do first, then what failed, then the rest. */
const rank = (run: RunSummary) => (writingMood(run) === "wait" ? 0 : writingTone(run) === "bad" ? 1 : 2);
export const byNeed = (runs: readonly RunSummary[]) => [...runs].sort((a, b) => rank(a) - rank(b));

/** The run in front of the screen. A flow that is shown is only ever led by its own run (`now`), when that one waits or failed; runs of `others` lead only when there is no flow to show. */
export function leadRun(shown: boolean, now: RunSummary | null, others: readonly RunSummary[]): RunSummary | null {
  if (!shown) return byNeed(others)[0] ?? null;
  return now && rank(now) < 2 ? now : null;
}
