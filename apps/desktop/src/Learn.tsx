import type { AttemptResult, LearningView, TestReport } from "@command-center/contracts";
import { useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { RichText } from "./Diagram.tsx";
import { errorText } from "./texts.ts";

const difficulty = { easy: "łatwe", medium: "średnie", hard: "trudne" } as const;
const outcomeText = { passed: "Wszystkie testy przeszły.", failed: "Nie wszystkie testy przechodzą.", timeout: "Przekroczony czas. Sprawdź pętle.", memory: "Przekroczona pamięć.", error: "Kod zgłosił błąd." } as const;
const gradeText = { solo: "Samodzielnie", little_help: "Z małą pomocą", much_help: "Z dużą pomocą", failed: "Nie udało się" } as const;

/** One problem on the screen: statement, editor, tests, help and the attempt's grade. No rankings, no streaks. */
export function Learn({ visible, onReview }: { visible: boolean; onReview: (prompt: string) => void }) {
  const [view, setView] = useState<LearningView | null>(null);
  const [code, setCode] = useState("");
  const [report, setReport] = useState<TestReport | null>(null);
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [notes, setNotes] = useState({ mistake: "", lesson: "" });
  const [skipped, setSkipped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = useRef<ReturnType<typeof setTimeout>>(undefined);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const load = (skip: string[]) => run(async () => {
    const next = await call("learning.next", { skip });
    setSkipped(skip);
    setView(next);
    setCode(next.code);
    setReport(null);
    setResult(null);
    setNotes({ mistake: "", lesson: "" });
  });
  useEffect(() => { if (visible && !view?.task) void load([]); }, [visible]);

  const task = view?.task;
  const change = (text: string) => {
    setCode(text);
    clearTimeout(draft.current);
    if (task) draft.current = setTimeout(() => void call("learning.draft", { id: task.id, code: text }).catch((e) => setError(errorText(e))), 500);
  };
  const test = () => task && void run(async () => setReport(await call("learning.run", { id: task.id, code })));

  return (
    <div className="home learn">
      <header className="home-head">
        <div>
          <h1>{task?.title ?? "Nauka"}</h1>
          {task && <p className="date">{task.topic}, {difficulty[task.difficulty]}, ok. {task.estimatedMinutes} min{view.attempts > 0 && `, próby: ${view.attempts}`}</p>}
        </div>
        {task && <button type="button" disabled={busy} onClick={() => void load([...skipped, task.id])}>Inne zadanie</button>}
      </header>
      {error && <p className="error">{error}</p>}
      {view?.problems.map((p) => <p key={p} className="error">{p}</p>)}
      {view && !task && (
        <section>
          <p>{view.upcoming ? `Na dziś nie ma nic do zrobienia. Najbliższa powtórka: ${view.upcoming}.` : skipped.length > 0 ? "Nie ma innego zadania." : "Nie ma jeszcze zadań. Opublikujesz je poleceniem pnpm learning:install."}</p>
          {skipped.length > 0 && <button type="button" onClick={() => void load([])}>Wróć do pominiętych</button>}
        </section>
      )}
      {task && view && (
        <div className="learn-columns">
          <div className="learn-side">
            <section><RichText text={task.statement} /></section>
            <section aria-label="Pomoc">
              {view.hints.map((hint, i) => <div key={i}><h3>Poziom {i + 1}</h3><RichText text={hint} /></div>)}
              <button type="button" disabled={busy || view.hints.length >= view.hintCount} onClick={() => void run(async () => { const next = await call("learning.hint", { id: task.id }); setView(next); })}>
                Podpowiedź {Math.min(view.hints.length + 1, view.hintCount)} z {view.hintCount}
              </button>
              <p className="hint">Poziom pomocy wpływa na ocenę i termin powtórki.</p>
            </section>
          </div>
          <div className="learn-main">
            <CodeEditor id={task.id} value={view.code} onChange={change} onRun={test} />
            <div className="buttons">
              <button type="button" className="primary" disabled={busy} onClick={test}>Uruchom testy (⌘↵)</button>
              <button type="button" disabled={busy || result !== null} onClick={() => void run(async () => { clearTimeout(draft.current); const done = await call("learning.finish", { id: task.id, code, ...notes }); setResult(done); setReport(done.report); })}>Zakończ próbę</button>
              <button type="button" title="Uruchamia pracę Claude z treścią zadania i Twoim kodem. Zużywa limit." onClick={() => onReview(`Oceń moje rozwiązanie zadania algorytmicznego: złożoność czasową i pamięciową, czytelność i dobór podejścia. Nie zmieniaj żadnych plików i nie pisz rozwiązania za mnie.\n\n# ${task.title}\n\n${task.statement}\n\n\`\`\`js\n${code}\n\`\`\``)}>Review od Claude (limit)</button>
            </div>
            {!result && (
              <details>
                <summary>Notatka do próby</summary>
                <label className="stack">Najważniejszy błąd<textarea rows={2} value={notes.mistake} onChange={(e) => setNotes({ ...notes, mistake: e.target.value })} /></label>
                <label className="stack">Wniosek<textarea rows={2} value={notes.lesson} onChange={(e) => setNotes({ ...notes, lesson: e.target.value })} /></label>
              </details>
            )}
            {result && (
              <p className="status" data-tone={result.grade === "failed" ? "bad" : "good"} role="status">
                {gradeText[result.grade]}. Zapisane w sejfie, powtórka {result.nextReviewOn}. <button type="button" className="link" onClick={() => void load([])}>Następne zadanie</button>
              </p>
            )}
            {report && (
              <section aria-label="Wynik testów">
                <p className="status" data-tone={report.outcome === "passed" ? "good" : "bad"} role="status">{outcomeText[report.outcome]}</p>
                <ul className="plain">
                  {report.cases.map((c) => <li key={c.name}><span className="chip" data-tone={c.passed ? "good" : "bad"}>{c.passed ? "ok" : "błąd"}</span> {c.name}{c.message && <small> {c.message}</small>}</li>)}
                </ul>
                {report.output && <pre>{report.output.slice(0, 4_000)}</pre>}
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
