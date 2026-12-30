import { locale, tr } from "@command-center/contracts";
import type { Automation, Note, NoteRef, Project, Repository, Schedule } from "@command-center/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { useVisit } from "./Areas.tsx";
import { byHour, leadTask, nextOf, repeatText, startFailure, taskState, type TaskState, weekdays, weekStates, whenText } from "./automation-lead.ts";
import { RichText } from "./Diagram.tsx";
import { Icon, type IconName } from "./Icons.tsx";
import { useNow } from "./metrics.ts";
import { errorText, formatRemaining } from "./texts.ts";
import { ErrorLine, IconButton, Scene, Screen } from "./ui.tsx";

const refreshMs = 60_000;
const briefings = "Poranny briefing/Archiwum/";
const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
const taskName = (id: string) => { const text = id.replaceAll("-", " "); return text.charAt(0).toUpperCase() + text.slice(1); };
const stateIcon: Record<TaskState, IconName> = { failed: "alert", on: "automations", off: "pause", none: "question" };
const planText = (a: Automation) => (a.failure ? tr("nie uruchomiło się", "did not start") : !a.schedule ? tr("bez godziny", "no time set") : !a.schedule.enabled ? tr("wyłączone", "turned off") : `${a.schedule.time}, ${repeatText(a.schedule)}`);

type Job = Project["jobs"][number] & { id: string; project: Project };

/** The owner's scheduled Claude tasks, which start by themselves, and the ready orders of his projects, which he starts: the week leads until one of them is open. */
export function AutomationsView({ visible, onDelegate }: { visible: boolean; onDelegate: (draft: { prompt: string; paths: string[] }) => void }) {
  const now = useNow();
  const { data, error, reload } = useVisit<Automation[]>(visible, () => call("automations.list", {}));
  const { data: projects, error: unread, reload: reloadProjects } = useVisit<Project[]>(visible, () => call("projects.list", {}));
  const [picked, setPicked] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // The next start stands in front, so it must not stay there after its time.
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, [visible]);
  const tasks = byHour(data ?? []);
  const jobs: Job[] = (projects ?? []).flatMap((p) => p.jobs.map((j) => ({ ...j, id: `${p.name}: ${j.title}`, project: p })));
  const task = tasks.find((a) => a.id === picked);
  const job = jobs.find((j) => j.id === picked);
  const open = (id: string) => { last.current = id; setPicked(id); };
  const shown = task?.id ?? job?.id;
  // The control that opened a task is gone with the week; then the keyboard goes on from the task.
  useEffect(() => { if (visible && shown && document.activeElement === document.body) title.current?.focus(); }, [shown]);

  if (!task && !job) {
    return (
      <Screen mood={tasks.some((a) => a.failure) ? "wait" : "calm"} scene={<Tide />}>
        <header className="screen-head"><h1>{tr("Automatyzacje", "Automations")}</h1></header>
        <Lead tasks={data && tasks} error={error} now={now} onRetry={reload} onOpen={open} onRun={(a) => onDelegate({ prompt: a.prompt, paths: [] })} />
        {tasks.length > 0 && <Week tasks={tasks} now={now} back={last.current} onOpen={open} />}
        {(jobs.length > 0 || unread) && (
          <>
            <div className="cards-head"><h2>{tr("Zlecenia projektów", "Project tasks")}</h2><small>{tr("ruszają dopiero, gdy je zlecisz", "they start only when you hand them over")}</small></div>
            <ErrorLine text={unread} />
            {unread && <button type="button" onClick={reloadProjects}>{tr("Spróbuj ponownie", "Try again")}</button>}
            <ul className="note-cards">{jobs.map((j) => <li key={j.id}><button type="button" title={j.about} autoFocus={j.id === last.current} onClick={() => open(j.id)}><Icon name="play" /><span>{j.title}</span><small>{j.project.name}</small></button></li>)}</ul>
          </>
        )}
      </Screen>
    );
  }
  const item = (id: string, icon: IconName, label: string, note?: string, state?: TaskState) => (
    <li key={id}><button type="button" data-state={state} aria-current={id === shown ? "true" : undefined} onClick={() => open(id)}><Icon name={icon} /><span>{label}</span>{note && <small>{note}</small>}</button></li>
  );
  return (
    <div className="proj-screen screen autos" data-mood={task?.failure ? "wait" : "calm"}>
      <aside className="proj-nav" aria-label={tr("Automatyzacje", "Automations")}>
        <div className="proj-nav-head"><IconButton icon="back" label={tr("Wróć do tygodnia", "Back to the week")} onClick={() => setPicked(null)} /><strong>{tr("Automatyzacje", "Automations")}</strong></div>
        <ErrorLine text={error} />
        {tasks.length > 0 && <div><h2>{tr("Ruszają same", "Start by themselves")}</h2><ul className="note-cards">{tasks.map((a) => item(a.id, stateIcon[taskState(a)], taskName(a.id), planText(a), taskState(a)))}</ul></div>}
        <ErrorLine text={unread} />
        {jobs.length > 0 && <div><h2>{tr("Na Twoje zlecenie", "At your request")}</h2><ul className="note-cards">{jobs.map((j) => item(j.id, "play", j.title, j.project.name))}</ul></div>}
      </aside>
      <div className="project-body" key={shown} role="region" aria-label={tr("Treść", "Text")} tabIndex={0}>
        <Scene><Tide /></Scene>
        {task && (
          <article className="screen-body">
            <header className="note-top">
              <p className="lead-kind"><TaskKind task={task} now={now} /></p>
              <h1 ref={title} tabIndex={-1} className="headline" title={taskName(task.id)}>{taskName(task.id)}</h1>
              {task.failure && <p className="error">{startFailure(task.failure)}</p>}
              {task.description && <p>{task.description}</p>}
              <div className="buttons"><button type="button" className="primary" onClick={() => onDelegate({ prompt: task.prompt, paths: [] })}>{tr("Uruchom teraz", "Run now")}</button></div>
            </header>
            <div className="project-cards">
              <div><ScheduleForm task={task} onSaved={reload} /></div>
              <div>
                <section className="lift">
                  <dl className="gauges">
                    <div data-zero={task.lastAt ? undefined : ""}><dt><Icon name="check" />{tr("Ostatni start", "Last start")}</dt><dd>{task.lastAt ? whenText(task.lastAt, now) : tr("jeszcze nie było", "not yet")}</dd></div>
                  </dl>
                  <Rules />
                </section>
              </div>
            </div>
            <Instruction task={task} onSaved={reload} />
            {task.id === "morning-briefing" && <BriefingArchive />}
          </article>
        )}
        {job && (
          <article className="screen-body">
            <header className="note-top">
              <p className="lead-kind"><Icon name="projects" /><span>{job.project.name}</span></p>
              <h1 ref={title} tabIndex={-1} className="headline" title={job.title}>{job.title}</h1>
              <p>{job.about}</p>
              <div className="buttons"><button type="button" className="primary" onClick={() => onDelegate({ prompt: job.prompt, paths: job.project.repos.map((r) => r.path) })}>{tr("Zleć Claude", "Hand to Claude")}</button><small>{tr("Poprawisz polecenie, zanim je wyślesz.", "You can edit the prompt before you send it.")}</small></div>
            </header>
            <section className="fold"><details><summary>{tr("Polecenie", "Prompt")}</summary><pre>{job.prompt}</pre></details></section>
          </article>
        )}
      </div>
    </div>
  );
}

/** Whether and when a task starts by itself. */
function TaskKind({ task, now }: { task: Automation; now: number }) {
  const left = task.nextAt ? Date.parse(task.nextAt) - now : 0;
  if (task.failure) return <><span className="chip" data-tone="bad"><Icon name="alert" />{tr("Nie uruchomiło się", "Did not start")}</span>{task.nextAt && <span>{tr("kolejna próba ", "next attempt ")}{whenText(task.nextAt, now)}</span>}</>;
  if (!task.nextAt) return <span className="chip"><Icon name={stateIcon[taskState(task)]} />{task.schedule?.enabled ? tr("Bez kolejnego terminu", "No next date") : task.schedule ? tr("Wyłączone", "Turned off") : tr("Bez godziny", "No time set")}</span>;
  return <><span className="chip"><Icon name="automations" />{tr("Ruszy samo", "Will start by itself")}</span><strong>{whenText(task.nextAt, now)}</strong>{left > 0 && left < 86_400_000 && <span>{tr("za ", "in ")}{formatRemaining(left)}</span>}</>;
}

function Lead({ tasks, error, now, onRetry, onOpen, onRun }: { tasks: Automation[] | undefined; error: string | null; now: number; onRetry: () => void; onOpen: (id: string) => void; onRun: (task: Automation) => void }) {
  const lead = leadTask(tasks ?? []);
  const count = (state: TaskState) => (tasks ?? []).filter((a) => taskState(a) === state).length;
  const gauges = ([[tr("Ruszą same", "Start by themselves"), "on"], [tr("Nieudany start", "Failed start"), "failed"], [tr("Wyłączone", "Turned off"), "off"], [tr("Bez godziny", "No time set"), "none"]] as const).map(([label, state]) => ({ label, state, n: count(state) }));
  const [headline, hint] = !tasks ? (error ? [tr("Nie udało się odczytać zadań", "The tasks could not be read")] : [tr("Czytam zadania…", "Loading tasks…")])
    : tasks.length === 0 ? [tr("Nie ma zaplanowanych zadań", "There are no scheduled tasks"), tr("Pojawią się tu zadania zaplanowane w aplikacji Claude.", "Tasks scheduled in the Claude app will show up here.")]
      : [tr("Nic nie ruszy samo", "Nothing will start by itself"), tr("Otwórz zadanie i włącz mu stałą porę.", "Open a task and turn on a fixed time for it.")];
  return (
    <div className="hero">
      <div className="lead" role="region" aria-label={tr("Najbliższe", "Coming up")}>
        {lead ? (
          <>
            <p className="lead-kind"><TaskKind task={lead} now={now} /></p>
            <p className="headline" title={taskName(lead.id)}>{taskName(lead.id)}</p>
            {lead.failure && <p className="error">{startFailure(lead.failure)}</p>}
            <div className="buttons">
              {lead.failure && <button type="button" className="primary" onClick={() => onRun(lead)}>{tr("Uruchom teraz", "Run now")}</button>}
              <button type="button" onClick={() => onOpen(lead.id)}>{tr("Otwórz", "Open")}</button>
            </div>
          </>
        ) : <><p className="headline" role="status">{headline}</p>{hint && <p>{hint}</p>}</>}
        <ErrorLine text={error} />
        {error && <div className="buttons"><button type="button" onClick={onRetry}>{tr("Spróbuj ponownie", "Try again")}</button></div>}
      </div>
      {tasks && tasks.length > 0 && (
        <section className="lift" aria-label={tr("Zadania", "Tasks")}>
          <dl className="gauges">{gauges.map(({ label, state, n }) => <div key={state} data-zero={n ? undefined : ""} data-tone={state === "failed" && n ? "bad" : undefined}><dt><Icon name={stateIcon[state]} />{label}</dt><dd>{n}</dd></div>)}</dl>
        </section>
      )}
    </div>
  );
}

const rules: [IconName, string][] = [["menu", tr("Rusza, gdy aplikacja jest otwarta", "Starts when the app is open")], ["refresh", tr("Pominięty termin nadrabia raz po otwarciu", "Makes up for a missed time once, after opening")], ["work", tr("Trafia do Pracy i pyta o zgody", "Goes to Work and asks for approvals")]];
const Rules = () => <ul className="auto-rules" aria-label={tr("Jak działają", "How they work")}>{rules.map(([icon, text]) => <li key={icon}><Icon name={icon} />{text}</li>)}</ul>;

const dayText = { off: tr("wyłączone", "turned off"), done: tr("uruchomione", "started"), failed: tr("nie uruchomiło się", "did not start"), past: tr("termin minął", "time passed"), next: tr("następny start", "next start"), due: tr("zaplanowane", "scheduled") } as const;

/** The week as a picture: which task starts on which day, and at what time. */
function Week({ tasks, now, back, onOpen }: { tasks: Automation[]; now: number; back: string | null; onOpen: (id: string) => void }) {
  const today = new Date(now);
  const soonest = Math.min(...tasks.map(nextOf));
  const dates = weekdays.map((_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7) + i));
  const isToday = (date: Date) => (date.toDateString() === today.toDateString() ? "" : undefined);
  return (
    <section className="lift" aria-label={tr("Tydzień", "Week")}>
      <table className="auto-week">
        <thead><tr><th scope="col">{tr("Ten tydzień", "This week")}</th>{dates.map((d, i) => <th key={i} scope="col" data-today={isToday(d)} aria-current={isToday(d) === "" ? "date" : undefined}>{weekdays[i]} <b>{d.getDate()}</b></th>)}</tr></thead>
        <tbody>
          {tasks.map((a) => {
            const cells = weekStates(a, dates, now, soonest);
            const state = taskState(a);
            const note = state === "on" ? (cells.some((c) => c === "next" || c === "due") ? null : a.nextAt && whenText(a.nextAt, now)) : planText(a);
            return (
              <tr key={a.id} data-state={state}>
                <th scope="row"><button type="button" title={taskName(a.id)} autoFocus={a.id === back} onClick={() => onOpen(a.id)}><Icon name={stateIcon[state]} /><span><b>{taskName(a.id)}</b>{note && <small>{note}</small>}</span></button></th>
                {cells.map((cell, i) => (
                  <td key={i} data-today={isToday(dates[i]!)}>{cell && <span className="auto-time" role="img" aria-label={`${a.schedule!.time}, ${dayText[cell]}`} data-day={cell} title={dayText[cell]}>{(cell === "done" || cell === "failed") && <Icon name={cell === "done" ? "check" : "alert"} />}{a.schedule!.time}</span>}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <Rules />
    </section>
  );
}

/** Every change is saved at once; a schedule that names no day waits until one is picked. */
function ScheduleForm({ task, onSaved }: { task: Automation; onSaved: () => void }) {
  const { data: repos, error: unread, reload } = useVisit<Repository[]>(true, async () => (await call("repositories.list", {})).filter((r) => r.disconnectedAt === null));
  const [draft, setDraft] = useState<Schedule | null>(task.schedule);
  const [monthDays, setMonthDays] = useState(task.schedule?.repeat === "month" ? task.schedule.days.join(", ") : "");
  const [error, setError] = useState<string | null>(null);
  // The vaults are the usual place: these tasks read and write notes, not code.
  const place = repos?.find((r) => r.localPath?.endsWith("/Vaults"))?.id ?? repos?.[0]?.id;
  const now = draft ?? (place ? { enabled: false, time: "08:00", repeat: "daily" as const, days: [], repositoryId: place } : null);
  if (!now) {
    return (
      <section className="schedule" aria-label={tr("Harmonogram", "Schedule")}>
        <h2>{tr("Stała pora", "Fixed time")}</h2>
        <ErrorLine text={unread} />
        {unread ? <button type="button" onClick={reload}>{tr("Spróbuj ponownie", "Try again")}</button>
          : <p>{repos ? tr("Żeby ustawić godzinę, podłącz najpierw repozytorium w Ustawieniach: tam zadanie będzie pracować.", "To set a time, first connect a repository in Settings: that is where the task will work.") : tr("Czytam harmonogram…", "Loading the schedule…")}</p>}
      </section>
    );
  }
  const complete = (s: Schedule) => /^\d\d:\d\d$/.test(s.time) && (s.repeat === "daily" || s.days.length > 0);
  const change = (part: Partial<Schedule>) => {
    const next = { ...now, ...part };
    setDraft(next);
    if (complete(next)) void call("automations.schedule", { id: task.id, schedule: next }).then(() => { setError(null); onSaved(); }, (e) => setError(errorText(e)));
  };
  const flip = (d: number) => change({ days: now.days.includes(d) ? now.days.filter((x) => x !== d) : [...now.days, d].sort((a, b) => a - b) });
  return (
    <section className="schedule" aria-label={tr("Harmonogram", "Schedule")} data-off={now.enabled ? undefined : ""}>
      <label className="wf-switch"><input type="checkbox" role="switch" checked={now.enabled} onChange={(event) => change({ enabled: event.target.checked })} />{tr("Uruchamiaj o stałej porze", "Run at a fixed time")}</label>
      <div className="schedule-when">
        <label>{tr("Godzina", "Time")}<input type="time" required value={now.time} onChange={(event) => change({ time: event.target.value })} /></label>
        <label>{tr("Powtarzaj", "Repeat")}
          <select value={now.repeat} onChange={(event) => { setMonthDays(""); change({ repeat: event.target.value as Schedule["repeat"], days: [] }); }}>
            <option value="daily">{tr("Codziennie", "Every day")}</option><option value="week">{tr("W wybrane dni tygodnia", "On chosen days of the week")}</option><option value="month">{tr("W wybrane dni miesiąca", "On chosen days of the month")}</option>
          </select>
        </label>
        {now.repeat === "month" && (
          <label>{tr("Dni miesiąca", "Days of the month")}
            <input inputMode="numeric" placeholder="1, 15" value={monthDays} onChange={(event) => {
              setMonthDays(event.target.value);
              change({ days: [...new Set(event.target.value.split(/[^\d]+/).filter(Boolean).map(Number).filter((d) => d >= 1 && d <= 31))].sort((a, b) => a - b) });
            }} />
          </label>
        )}
        <label>{tr("Pracuje w", "Works in")}
          <select value={now.repositoryId} onChange={(event) => change({ repositoryId: event.target.value })}>{repos?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        </label>
      </div>
      {now.repeat === "week" && (
        <div className="schedule-days" role="group" aria-label={tr("Dni tygodnia", "Days of the week")}>
          {weekdays.map((name, i) => <button key={name} type="button" aria-pressed={now.days.includes(i + 1)} onClick={() => flip(i + 1)}>{name}</button>)}
        </div>
      )}
      {!complete(now) && <p role="status">{now.repeat !== "daily" && now.days.length === 0 ? tr("Jeszcze niezapisane: wybierz dni.", "Not saved yet: choose the days.") : tr("Jeszcze niezapisane: podaj godzinę.", "Not saved yet: enter a time.")}</p>}
      <ErrorLine text={error ?? unread} />
    </section>
  );
}

function Instruction({ task, onSaved }: { task: Automation; onSaved: () => void }) {
  const [text, setText] = useState(task.prompt);
  const [error, setError] = useState<string | null>(null);
  const save = () => call("automations.save", { id: task.id, prompt: text }).then(() => { setError(null); onSaved(); }, (e) => setError(errorText(e)));
  return (
    <section className="fold">
      <details>
        <summary>{tr("Instrukcja", "Instructions")}<small>{text.trim() === task.prompt ? tr(`zmieniona ${day(task.changedAt.slice(0, 10))}`, `changed ${day(task.changedAt.slice(0, 10))}`) : <span className="chip" data-tone="info">{tr("niezapisane zmiany", "unsaved changes")}</span>}</small></summary>
        <form className="stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <textarea aria-label={tr("Instrukcja zadania", "Task instructions")} rows={12} value={text} onChange={(event) => setText(event.target.value)} />
          <ErrorLine text={error} />
          <div className="buttons">
            <button type="submit" disabled={text.trim() === "" || text.trim() === task.prompt}>{tr("Zapisz instrukcję", "Save instructions")}</button>
            <button type="button" className="link" disabled={text === task.prompt} onClick={() => setText(task.prompt)}>{tr("Cofnij zmiany", "Undo changes")}</button>
          </div>
        </form>
      </details>
    </section>
  );
}

/** What the morning task wrote, the newest first. */
function BriefingArchive() {
  const { data, error, reload } = useVisit<NoteRef[]>(true, async () =>
    (await call("notes.search", { query: "", vault: "Poranny briefing", limit: 500 })).filter((n) => n.path.startsWith(briefings)).sort((a, b) => b.title.localeCompare(a.title)));
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const path = picked ?? data?.[0]?.path ?? null;
  useEffect(() => {
    if (!path) return;
    let current = true;
    setNote(null); setFailure(null);
    call("notes.read", { path }).then((n) => { if (current) setNote(n); }, (e) => { if (current) setFailure(errorText(e)); });
    return () => { current = false; };
  }, [path]);
  const label = (title: string) => (/^\d{4}-\d{2}-\d{2}$/.test(title) ? day(title) : title);
  return (
    <section className="page">
      <header>
        <h2>{tr("Zapisane briefingi", "Saved briefings")}</h2>
        {data && data.length > 0 && <select aria-label={tr("Dzień", "Day")} value={path ?? ""} onChange={(event) => setPicked(event.target.value)}>{data.map((n) => <option key={n.path} value={n.path}>{label(n.title)}</option>)}</select>}
      </header>
      <ErrorLine text={error ?? failure} />
      {error ? <button type="button" onClick={reload}>{tr("Spróbuj ponownie", "Try again")}</button>
        : note ? <RichText text={note.text} />
          : !failure && <p className="hint">{data?.length === 0 ? tr("Nie ma jeszcze zapisanych briefingów.", "There are no saved briefings yet.") : tr("Czytam archiwum…", "Loading the archive…")}</p>}
    </section>
  );
}

/** The tide: waves that come in by themselves, one after another, lit from the upper right. */
const swell = "M1100 60 C820 70 560 40 380 -10 C240 -48 150 -92 60 -92 C-20 -92 -50 -40 -120 20 C-210 92 -380 116 -760 124 V640 H1100 Z";
const swells = [
  { at: "translate(1300 150) scale(0.8)", light: 0.36, blur: 10 },
  { at: "translate(1440 250) scale(0.95)", light: 0.46, blur: 7 },
  { at: "translate(1190 370) scale(1.1)", light: 0.62, blur: 4 },
];
function Tide() {
  return (
    <>
      <defs>
        <radialGradient id="tide-light" cx="1470" cy="30" r="620" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.55" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {swells.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`tide-${i}`} x1="180" y1="-90" x2="60" y2="260" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="0.45" stopColor="currentColor" stopOpacity={light / 3} /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <filter id={`tide-blur-${i}`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#tide-light)" />
      {swells.map(({ at, blur }, i) => (
        <g key={blur} transform={at} filter={`url(#tide-blur-${i})`}>
          <path d={swell} fill="#0a1230" fillOpacity="0.66" />
          <path d={swell} fill={`url(#tide-${i})`} />
        </g>
      ))}
    </>
  );
}
