import { tr } from "@command-center/contracts";
import type { AttemptResult, Grade, LearningProgress, LearningView, TestReport } from "@command-center/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { RichText } from "./Diagram.tsx";
import { Icon, type IconName } from "./Icons.tsx";
import { dayAhead, noTask } from "./learn-lead.ts";
import { errorText } from "./texts.ts";
import { ErrorLine, Screen, Section } from "./ui.tsx";

const difficulty = { easy: tr("łatwe", "easy"), medium: tr("średnie", "medium"), hard: tr("trudne", "hard") } as const;
const outcomeText = { passed: tr("Wszystkie testy przeszły.", "All tests passed."), failed: tr("Nie wszystkie testy przechodzą.", "Some tests are failing."), timeout: tr("Przekroczony czas. Sprawdź pętle.", "Time limit exceeded. Check your loops."), memory: tr("Przekroczona pamięć.", "Memory limit exceeded."), error: tr("Kod zgłosił błąd.", "The code threw an error.") } as const;
const gradeText = { solo: tr("Samodzielnie", "On my own"), little_help: tr("Z małą pomocą", "With a little help"), much_help: tr("Z dużą pomocą", "With a lot of help"), failed: tr("Nie udało się", "Failed") } as const;
const gradeTone = { solo: "good", little_help: "info", much_help: "info", failed: "bad" } as const;
/** The shape tells the grades apart without the colour. */
const gradeIcon: Record<Grade, IconName> = { solo: "check", little_help: "check", much_help: "question", failed: "close" };
const marks = [
  { mark: "solved", text: tr("opanowane", "mastered"), label: tr("Opanowane", "Mastered"), icon: "check", tone: "good" },
  { mark: "tried", text: tr("do powtórki", "to review"), label: tr("Do powtórki", "To review"), icon: "refresh", tone: "wait" },
  { mark: "new", text: tr("nowe", "new"), label: tr("Nowe", "New"), icon: "plus", tone: undefined },
] as const;

/** Where the owner stands, as pictures: a segment for each task of a topic, and the reviews of the next two weeks. */
function Progress({ data }: { data: LearningProgress }) {
  const today = new Date();
  // "sv" writes a date as YYYY-MM-DD in local time, which is how the runtime names its days. A review past its day waits today.
  const days = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const key = date.toLocaleDateString("sv");
    return { name: date.getDate(), count: data.reviews.filter((on) => (i === 0 ? on <= key : on === key)).length };
  });
  const most = Math.max(1, ...days.map((d) => d.count));
  return (
    <div className="learn-progress">
      <Section title={tr("Tematy", "Topics")} action={<span className="legend">{marks.map((m) => <small key={m.mark} data-status={m.mark}>{m.text}</small>)}</span>}>
        <ul className="plain">
          {data.topics.map((t) => {
            const solved = t.tasks.filter((m) => m === "solved").length;
            return (
              <li key={t.topic}>
                <span title={t.topic}>{t.topic}</span>
                <div className="segs" role="img" aria-label={tr(`Opanowane ${solved} z ${t.tasks.length}`, `Mastered: ${solved} of ${t.tasks.length}`)}>
                  {t.tasks.map((m, i) => <i key={i} data-status={m === "solved" ? "done" : m} title={marks.find((x) => x.mark === m)!.text} />)}
                </div>
                <small>{solved}/{t.tasks.length}</small>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title={tr("Powtórki, 14 dni", "Reviews, 14 days")}>
        <div className="days" role="img" aria-label={tr(`Powtórki w najbliższych 14 dniach: ${days.reduce((n, d) => n + d.count, 0)}, z tego dziś ${days[0]!.count}`, `Reviews in the next 14 days: ${days.reduce((n, d) => n + d.count, 0)}, of which today ${days[0]!.count}`)}>
          {days.map((d, i) => <div key={i} aria-current={i === 0 ? "date" : undefined} title={tr(`Do powtórki: ${d.count}`, `To review: ${d.count}`)}>{d.count > 0 && <b>{d.count}</b>}<i style={{ height: `${Math.round((48 * d.count) / most)}px` }} />{d.name}</div>)}
        </div>
      </Section>
    </div>
  );
}

/** How many tasks are in each state, beside the headline when there is no task to open. */
function Standing({ data }: { data: LearningProgress }) {
  const all = data.topics.flatMap((t) => t.tasks);
  return (
    <section className="lift" aria-label={tr("Zadania", "Exercises")}>
      <header><h2>{tr("Zadania", "Exercises")}</h2><span className="hint">{all.length}</span></header>
      <dl className="gauges">
        {marks.map(({ mark, label, icon, tone }) => {
          const n = all.filter((m) => m === mark).length;
          return <div key={mark} data-tone={n > 0 ? tone : undefined}><dt><Icon name={icon} />{label}</dt><dd data-zero={n === 0 ? "" : undefined}>{n}</dd></div>;
        })}
      </dl>
    </section>
  );
}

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
  const [progress, setProgress] = useState<LearningProgress | "unread" | null>(null);
  const lead = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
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

  // What stands in the vault changes only with a finished attempt, or with what another visit reads.
  useEffect(() => { if (view) void call("learning.progress", {}).then(setProgress, () => setProgress("unread")); }, [view, result]);
  // The button that ended the attempt or asked for another task is off or gone now, so the keyboard goes on from the top.
  useEffect(() => { if (result || (view && document.activeElement === document.body)) lead.current?.focus(); }, [result, view?.task?.id]);

  // The text scrolls in its own card, so a hint just asked for could land out of sight.
  const hints = view?.hints.length ?? 0;
  useEffect(() => { if (hints > 0) text.current?.lastElementChild?.scrollIntoView({ block: "nearest" }); }, [hints]);

  const task = view?.task;
  const change = (text: string) => {
    setCode(text);
    clearTimeout(draft.current);
    if (task) draft.current = setTimeout(() => void call("learning.draft", { id: task.id, code: text }).catch((e) => setError(errorText(e))), 500);
  };
  const test = () => task && void run(async () => setReport(await call("learning.run", { id: task.id, code })));

  const known = progress !== "unread" && progress && progress.topics.length > 0 ? progress : null;
  const attempts = [...(view?.attempts ?? []), ...(result ? [result.grade] : [])];
  return (
    <Screen mood={task && !result ? "live" : "calm"} scene={<Leaves />}>
      <header className="screen-head learn-head">
        <h1>{tr("Nauka", "Learning")}</h1>
        {task && <p className="date">{task.topic}</p>}
        {task && <button type="button" disabled={busy} onClick={() => void load([...skipped, task.id])}>{tr("Inne zadanie", "Another exercise")}</button>}
      </header>
      <div className="hero learn-hero" data-task={task ? "" : undefined}>
        <div className="lead" role="region" aria-label={tr("Teraz", "Now")} ref={lead} tabIndex={-1}>
          {result && task ? <>
            <div className="lead-kind" role="status"><span className="chip" data-tone={gradeTone[result.grade]}><Icon name={gradeIcon[result.grade]} />{tr("Próba zakończona", "Attempt finished")}</span><span>{task.title}</span></div>
            <div className="learn-result">
              <p className="headline">{gradeText[result.grade]}</p>
              <button type="button" className="primary" disabled={busy} onClick={() => void load([])}>{tr("Następne zadanie", "Next exercise")}</button>
            </div>
            <div className="facts"><span>{tr("Powtórka ", "Review ")}{dayAhead(result.nextReviewOn, new Date())}</span><span>{tr("Zapisane w sejfie", "Saved in the vault")}</span><Tries attempts={attempts} /></div>
          </> : task ? <>
            <div className="lead-kind learn-facts">
              {/* The runtime gives a task that was tried before only when its review is due. */}
              <span className="chip" data-tone="info"><Icon name={attempts.length > 0 ? "refresh" : "learn"} />{attempts.length > 0 ? tr("Powtórka", "Review") : tr("Nowe zadanie", "New exercise")}</span>
              <span className="level" data-level={task.difficulty}><i /><i /><i />{difficulty[task.difficulty]}</span>
              <span><Icon name="automations" />{tr("ok. ", "about ")}{task.estimatedMinutes} min</span>
              <Tries attempts={attempts} />
            </div>
            <p className="headline" title={task.title}>{task.title}</p>
          </> : view ? <>
            <p className="headline">{noTask(view, skipped.length)}</p>
            {view.upcoming && <div className="facts"><span>{tr("Najbliższa powtórka: ", "Next review: ")}<strong>{dayAhead(view.upcoming, new Date())}</strong></span></div>}
            {skipped.length > 0 ? <div className="buttons"><button type="button" className="primary" disabled={busy} onClick={() => void load([])}>{tr("Wróć do pominiętych", "Go back to the skipped ones")}</button></div>
              : !view.upcoming && view.problems.length === 0 && <div className="facts"><span>{tr("Zadania opublikujesz poleceniem ", "Publish exercises with the command ")}<code>pnpm learning:install</code>.</span></div>}
          </> : error ? <>
            <p className="headline">{tr("Nie udało się odczytać zadania.", "The exercise could not be read.")}</p>
            <div className="buttons"><button type="button" className="primary" disabled={busy} onClick={() => void load([])}>{tr("Spróbuj ponownie", "Try again")}</button></div>
          </> : <p className="headline">{tr("Czytam zadanie…", "Loading the exercise…")}</p>}
          <ErrorLine text={error} />
          {view?.problems.map((p) => <p key={p} className="error">{p}</p>)}
        </div>
        {view && !task && known && <Standing data={known} />}
      </div>
      {task && view && (
        <div className="learn-work">
          <section className="lift learn-task" aria-label={tr("Zadanie", "Exercise")}>
            {/* A long text scrolls here, so the editor beside it stays where it is; the keyboard can scroll it too. */}
            <div className="learn-text" ref={text} tabIndex={0} role="region" aria-label={tr("Treść i podpowiedzi", "Exercise and hints")}>
              <RichText text={task.statement} />
              {view.hints.map((hint, i) => <div key={i} className="learn-hint"><h3>{tr("Poziom ", "Level ")}{i + 1}</h3><RichText text={hint} /></div>)}
            </div>
            <div className="learn-help" role="group" aria-label={tr("Pomoc", "Help")}>
              <button type="button" disabled={busy || view.hints.length >= view.hintCount} onClick={() => void run(async () => { const next = await call("learning.hint", { id: task.id }); setView(next); })}>
                {tr("Podpowiedź ", "Hint ")}{Math.min(view.hints.length + 1, view.hintCount)} {tr("z", "of")} {view.hintCount}
              </button>
              <div className="segs" role="img" aria-label={tr(`Użyte podpowiedzi: ${view.hints.length} z ${view.hintCount}`, `Hints used: ${view.hints.length} of ${view.hintCount}`)}>{Array.from({ length: view.hintCount }, (_, i) => <i key={i} data-status={i < view.hints.length ? "used" : undefined} />)}</div>
              <small>{tr("Poziom pomocy wpływa na ocenę i termin powtórki.", "The level of help affects the grade and the date of the next review.")}</small>
            </div>
          </section>
          <section className="lift learn-solve" aria-label={tr("Twoje rozwiązanie", "Your solution")}>
            <CodeEditor id={task.id} value={view.code} onChange={change} onRun={test} />
            {/* Under the editor, so the results and the note never push them out of the window. */}
            <div className="buttons">
              <button type="button" className={result ? undefined : "primary"} disabled={busy} onClick={test}>{tr("Uruchom testy (⌘↵)", "Run tests (⌘↵)")}</button>
              <button type="button" disabled={busy || result !== null} onClick={() => void run(async () => { clearTimeout(draft.current); const done = await call("learning.finish", { id: task.id, code, ...notes }); setResult(done); setReport(done.report); })}>{tr("Zakończ próbę", "Finish attempt")}</button>
              <button type="button" title={tr("Uruchamia pracę Claude z treścią zadania i Twoim kodem. Zużywa limit.", "Starts a Claude task with the exercise and your code. Uses the Claude limit.")} onClick={() => onReview(`Oceń moje rozwiązanie zadania algorytmicznego: złożoność czasową i pamięciową, czytelność i dobór podejścia. Nie zmieniaj żadnych plików i nie pisz rozwiązania za mnie.\n\n# ${task.title}\n\n${task.statement}\n\n\`\`\`js\n${code}\n\`\`\``)}>{tr("Review od Claude (limit)", "Review by Claude (uses limit)")}</button>
            </div>
            {report && <Report report={report} />}
            {!result && (
              <details>
                <summary>{tr("Notatka do próby", "Notes on this attempt")}</summary>
                <div className="learn-notes">
                  <label>{tr("Najważniejszy błąd", "Main mistake")}<textarea rows={2} value={notes.mistake} onChange={(e) => setNotes({ ...notes, mistake: e.target.value })} /></label>
                  <label>{tr("Wniosek", "Takeaway")}<textarea rows={2} value={notes.lesson} onChange={(e) => setNotes({ ...notes, lesson: e.target.value })} /></label>
                </div>
              </details>
            )}
          </section>
        </div>
      )}
      {progress === "unread" && <p className="hint">{tr("Nie udało się odczytać postępu.", "Your progress could not be read.")}</p>}
      {view && known && <Progress data={known} />}
    </Screen>
  );
}

/** How the earlier attempts went, oldest first. */
const Tries = ({ attempts }: { attempts: Grade[] }) => attempts.length > 0 && (
  <span className="tries" role="img" aria-label={tr(`Próby: ${attempts.map((g) => gradeText[g]).join(", ")}`, `Attempts: ${attempts.map((g) => gradeText[g]).join(", ")}`)}>{tr("Próby", "Attempts")}{attempts.map((g, i) => <span key={i} data-tone={gradeTone[g]} title={gradeText[g]}><Icon name={gradeIcon[g]} /></span>)}</span>
);

function Report({ report }: { report: TestReport }) {
  const passed = report.cases.filter((c) => c.passed).length;
  return (
    <div className="learn-report" role="region" aria-label={tr("Wynik testów", "Test results")} tabIndex={0}>
      <div className="learn-verdict">
        <p className="status" data-tone={report.outcome === "passed" ? "good" : "bad"} role="status">{outcomeText[report.outcome]}</p>
        {report.cases.length > 0 && <>
          <div className="segs" aria-hidden="true">{report.cases.map((c) => <i key={c.name} data-status={c.passed ? "done" : "bad"} title={c.name} />)}</div>
          <small>{passed}/{report.cases.length}</small>
        </>}
      </div>
      <ul className="plain">
        {report.cases.map((c) => <li key={c.name} data-passed={c.passed}><span className="mark" role="img" aria-label={c.passed ? "ok" : tr("błąd", "error")}><Icon name={c.passed ? "check" : "close"} /></span><div>{c.name}{c.message && <small>{c.message}</small>}</div></li>)}
      </ul>
      {report.output && <pre>{report.output.slice(0, 4_000)}</pre>}
    </div>
  );
}

/** Leaves from the far soft one to the near one: what is practised grows. Each is a blade in two halves, one of them turned to the light. */
const leaves = [
  { at: "translate(1640 330) rotate(-128)", size: 1.5, light: 0.3, blur: 10 },
  { at: "translate(1660 350) rotate(-152)", size: 1.75, light: 0.42, blur: 6 },
  { at: "translate(1660 380) rotate(-178)", size: 1.6, light: 0.5, blur: 3 },
];
function Leaves() {
  return (
    <>
      <defs>
        <radialGradient id="leaf-sun" cx="1480" cy="20" r="560" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.6" /><stop offset="0.4" stopColor="currentColor" stopOpacity="0.18" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {leaves.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`leaf-${i}`} x1="0" y1="0" x2="340" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light / 3} /><stop offset="1" stopColor="currentColor" stopOpacity={light} /></linearGradient>
            <filter id={`leaf-blur-${i}`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#leaf-sun)" />
      {leaves.map(({ at, size, blur }, i) => (
        <g key={blur} transform={`${at} scale(${size})`} filter={`url(#leaf-blur-${i})`}>
          <path d="M0 0 C70 -78 210 -84 340 0 C210 84 70 78 0 0 Z" fill="#0a1230" fillOpacity="0.6" />
          <path d="M0 0 C70 78 210 84 340 0 C220 14 110 14 0 0 Z" fill={`url(#leaf-${i})`} />
          <path d="M0 0 C70 -78 210 -84 340 0 C220 14 110 14 0 0 Z" fill={`url(#leaf-${i})`} fillOpacity="0.4" />
        </g>
      ))}
    </>
  );
}
