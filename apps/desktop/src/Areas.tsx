import { type Agenda, type Automation, type Note, type NoteRef, type PlanStatus, planStatuses, type Project, type Repository, type Schedule } from "@command-center/contracts";
import { Fragment, useEffect, useState } from "react";
import { call } from "./api.ts";
import { Calendar } from "./Calendar.tsx";
import { RichText } from "./Diagram.tsx";
import { NoteEditor } from "./NoteEditor.tsx";
import { Tasks } from "./Tasks.tsx";
import { errorText } from "./texts.ts";

/** Read again on every visit, because the notes change while other threads work. */
function useVisit<T>(visible: boolean, read: () => Promise<T>): { data: T | undefined; error: string | null; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const reload = () => void read().then((value) => { setData(value); setError(null); }, (e) => setError(errorText(e)));
  useEffect(() => { if (visible) reload(); }, [visible]);
  return { data, error, reload };
}

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric" });
const statusText: Record<PlanStatus, string> = { aktywny: "Aktywne", odroczony: "Odroczone", zakonczony: "Zakończone" };
const statusOne: Record<PlanStatus, string> = { aktywny: "Aktywny", odroczony: "Odroczony", zakonczony: "Zakończony" };

function PlanCard({ plan, onChanged }: { plan: Agenda["plans"][number]; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => call("notes.read", { path: plan.path }).then(setNote, (e) => setError(errorText(e)));
  const move = (status: PlanStatus) => call("notes.setStatus", { path: plan.path, status }).then(onChanged, (e) => setError(errorText(e)));
  return (
    <div className="plan-card">
      <div className="plan-head">
        <button type="button" className="link" aria-expanded={open} onClick={() => { if (!open) void load(); setOpen(!open); setEditing(false); }}>{plan.title}</button>
        {plan.updated && <small>zmienione {plan.updated}</small>}
        <select aria-label={`Status planu ${plan.title}`} value={plan.status} onChange={(e) => void move(e.target.value as PlanStatus)}>
          {planStatuses.map((s) => <option key={s} value={s}>{statusOne[s]}</option>)}
        </select>
        <button type="button" onClick={() => { setOpen(true); setEditing(true); }}>Edytuj</button>
      </div>
      {error && <p className="error">{error}</p>}
      {open && (editing
        ? <NoteEditor path={plan.path} onSaved={() => { setEditing(false); void load(); onChanged(); }} onClose={() => { setEditing(false); void load(); }} />
        : note && <RichText text={note.text} />)}
    </div>
  );
}

export function PlanView({ visible, onDelegate }: { visible: boolean; onDelegate: (prompt: string) => void }) {
  const { data, error, reload } = useVisit<Agenda>(visible, () => call("notes.agenda", {}));
  const [status, setStatus] = useState<PlanStatus>("aktywny");
  const [tab, setTab] = useState<"calendar" | "lists">("calendar");
  const deadlines = (data?.sections ?? []).filter((s) => s.status === "aktywny").flatMap((s) => s.tasks).filter((t) => t.due).map((t) => ({ date: t.due!, text: t.text.replaceAll("*", "") }));
  const [add, setAdd] = useState<{ title: string } | null>(null);
  const block = (title: string) => { setAdd({ title }); setTab("calendar"); };
  const byDue = (a: { due: string | null }, b: { due: string | null }) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
  const active = (data?.sections ?? []).filter((s) => s.status === "aktywny").flatMap((s) => s.tasks).sort(byDue);
  const sections = data?.sections.filter((s) => s.status === status) ?? [];
  const plans = data?.plans.filter((p) => p.status === status) ?? [];
  const tasks = sections.flatMap((s) => s.tasks).sort(byDue);
  return (
    <div className="home project">
      <header className="home-head">
        <div><h1>Plan</h1></div>
        <div className="switch" role="radiogroup" aria-label="Widok">
          <button type="button" role="radio" aria-checked={tab === "calendar"} onClick={() => setTab("calendar")}>Kalendarz</button>
          <button type="button" role="radio" aria-checked={tab === "lists"} onClick={() => setTab("lists")}>Zadania i plany</button>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {tab === "calendar" ? <>
        <Calendar visible={visible} deadlines={deadlines} add={add} />
        {active.length > 0 && <section><h2>Najważniejsze zadania</h2><Tasks tasks={active} limit={8} onChanged={reload} onDelegate={onDelegate} onBlock={block} /></section>}
      </> : <>
      <div className="switch" role="radiogroup" aria-label="Status">
        {planStatuses.map((s) => <button key={s} type="button" role="radio" aria-checked={s === status} onClick={() => setStatus(s)}>{statusText[s]}</button>)}
      </div>
      {tasks.length > 0 && <section><h2>Zadania</h2><Tasks tasks={tasks} limit={8} onChanged={reload} onDelegate={onDelegate} onBlock={block} /></section>}
      {plans.length > 0 && <section><h2>Plany</h2>{plans.map((p) => <PlanCard key={p.path} plan={p} onChanged={reload} />)}</section>}
      {data && tasks.length + plans.length === 0 && <p className="hint">Nic tu nie ma.</p>}
      </>}
    </div>
  );
}

export function KnowledgeView({ visible, pick }: { visible: boolean; pick: { path: string } | null }) {
  const [query, setQuery] = useState("");
  const [vault, setVault] = useState("");
  const [vaults, setVaults] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteRef[] | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [mode, setMode] = useState<"read" | "edit" | "new">("read");
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [meaning, setMeaning] = useState("");
  useEffect(() => setMore(false), [query, vault]);
  useEffect(() => { if (visible) call("notes.vaults", {}).then(setVaults, (e) => setError(errorText(e))); }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    const timer = setTimeout(() => call("notes.search", { query, limit: more ? 50 : 5, meaning: true, ...(vault ? { vault } : {}) }).then((found) => {
      if (!current) return;
      setNotes(found);
      // Asked after the search: a question is what starts the index.
      if (query.trim()) void call("notes.meaning", {}).then((m) => current && setMeaning(m.state === "off" ? "Szukam samymi słowami: Ollama nie odpowiada albo brakuje modelu bge-m3." : m.state === "working" ? `Szukanie po znaczeniu: gotowe ${m.indexed} z ${m.total} notatek, reszta liczy się w tle.` : ""), () => undefined);
    }, (e) => setError(errorText(e))), query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [visible, query, vault, version, more]);
  const open = (path: string) => call("notes.read", { path }).then((n) => { setNote(n); setMode("read"); setError(null); }, (e) => setError(errorText(e)));
  const changed = () => setVersion((v) => v + 1);
  useEffect(() => { if (pick) void open(pick.path); }, [pick]);
  return (
    <div className="proj-screen">
      <aside className="proj-nav" aria-label="Notatki">
        <div className="proj-nav-head"><strong>Wiedza</strong><button type="button" disabled={vaults.length === 0} onClick={() => setMode("new")}>Dodaj</button></div>
        <select aria-label="Projekt" value={vault} onChange={(e) => setVault(e.target.value)}>
          <option value="">Wszystkie projekty</option>
          {vaults.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <input type="search" aria-label="Szukaj w notatkach" placeholder="Szukaj w notatkach" value={query} onChange={(e) => setQuery(e.target.value)} />
        <p className="hint">{query.trim() ? `Najlepsze wyniki${meaning && `. ${meaning}`}` : "Ostatnio zmienione"}</p>
        <ul>
          {notes?.map((n) => (
            <li key={n.path}>
              <button type="button" aria-current={n.path === note?.path && mode !== "new" ? "true" : undefined} onClick={() => void open(n.path)}>
                <span>{n.title}</span><small>{n.vault}{n.snippet && `: ${n.snippet}`}</small>
              </button>
            </li>
          ))}
        </ul>
        {notes && notes.length === (more ? 50 : 5) && !more && <button type="button" onClick={() => setMore(true)}>Więcej</button>}
      </aside>
      <div className="project-body">
        {error && <p className="error">{error}</p>}
        {mode === "new" ? (
          <article className="home project reader">
            <header className="home-head"><div><h1>Nowa notatka</h1><p className="date">{vault ? `W projekcie: ${vault}` : "W którym projekcie ma się znaleźć?"}</p></div></header>
            {vault ? <section><NoteEditor create path={vault} onSaved={(path) => { changed(); void open(path); }} onClose={() => setMode("read")} /></section>
              : <div className="buttons">{vaults.map((v) => <button key={v} type="button" onClick={() => setVault(v)}>{v}</button>)}<button type="button" className="link" onClick={() => setMode("read")}>Anuluj</button></div>}
          </article>
        ) : note ? (
          <article className="home project reader" key={note.path}>
            <header className="home-head">
              <div><h1>{note.title}</h1><p className="date">{note.path}</p></div>
              {mode === "read" && <span className="buttons">
                <button type="button" onClick={() => void call("notes.openObsidian", { path: note.path }).catch((e) => setError(errorText(e)))}>Otwórz w Obsidianie</button>
                <button type="button" onClick={() => setMode("edit")}>Edytuj lub usuń</button>
              </span>}
            </header>
            <section>
              {mode === "edit"
                ? <NoteEditor path={note.path} onSaved={(path) => { changed(); void open(path); }} onClose={() => setMode("read")} onDeleted={() => { setNote(null); setMode("read"); changed(); }} />
                : <><RichText text={note.text} />{note.truncated && <p className="hint">Dalsza część jest w trybie edycji.</p>}</>}
            </section>
          </article>
        ) : <div className="empty-state"><strong>Wybierz notatkę z listy</strong><span>Albo wyszukaj ją po lewej. Nowa notatka trafia do sejfu wybranego projektu.</span></div>}
      </div>
    </div>
  );
}

const briefings = "Poranny briefing/Archiwum/";

const taskName = (id: string) => { const text = id.replaceAll("-", " "); return text.charAt(0).toUpperCase() + text.slice(1); };

/** The owner's scheduled Claude tasks and the ready orders of his projects: read what each does, set when it runs, change its instruction, start it by hand. */
export function AutomationsView({ visible, onDelegate }: { visible: boolean; onDelegate: (draft: { prompt: string; paths: string[] }) => void }) {
  const { data, error, reload } = useVisit<Automation[]>(visible, () => call("automations.list", {}));
  const [picked, setPicked] = useState<string | null>(null);
  const { data: projects, error: unread } = useVisit<Project[]>(visible, () => call("projects.list", {}));
  const jobs = (projects ?? []).flatMap((p) => p.jobs.map((j) => ({ ...j, id: `${p.name}: ${j.title}`, project: p })));
  const id = picked ?? data?.[0]?.id ?? jobs[0]?.id;
  const task = data?.find((a) => a.id === id);
  const job = jobs.find((j) => j.id === id);
  const item = (key: string, label: string) => <li key={key}><button type="button" aria-current={key === id ? "true" : undefined} onClick={() => setPicked(key)}><span>{label}</span></button></li>;
  return (
    <div className="proj-screen">
      <aside className="proj-nav" aria-label="Automatyzacje">
        <div className="proj-nav-head"><strong>Zaplanowane</strong></div>
        <ul>{data?.map((a) => item(a.id, taskName(a.id)))}</ul>
        {data?.length === 0 && <p className="hint">Nie ma zaplanowanych zadań.</p>}
        {(projects ?? []).filter((p) => p.jobs.length > 0).map((p) => (
          <Fragment key={p.name}>
            <div className="proj-nav-head"><strong>Zlecenia: {p.name}</strong></div>
            <ul>{jobs.filter((j) => j.project === p).map((j) => item(j.id, j.title))}</ul>
          </Fragment>
        ))}
      </aside>
      <div className="project-body">
        {(error ?? unread) && <p className="error" role="alert">{error ?? unread}</p>}
        {task && (
          <article className="home project reader" key={task.id}>
            <header className="home-head">
              <div><h1>{taskName(task.id)}</h1><p className="date">Zaplanowane zadanie Claude, instrukcja zmieniona {day(task.changedAt.slice(0, 10))}</p></div>
              <button type="button" className="primary" onClick={() => onDelegate({ prompt: task.prompt, paths: [] })}>Uruchom teraz</button>
            </header>
            {task.description && <p>{task.description}</p>}
            <ScheduleForm task={task} onSaved={reload} />
            <Instruction task={task} onSaved={reload} />
            {task.id === "morning-briefing" && <BriefingArchive />}
          </article>
        )}
        {job && (
          <article className="home project reader" key={job.id}>
            <header className="home-head">
              <div><h1>{job.title}</h1><p className="date">Praca dla Claude w projekcie {job.project.name}</p></div>
              <button type="button" className="primary" onClick={() => onDelegate({ prompt: job.prompt, paths: job.project.repos.map((r) => r.path) })}>Zleć Claude</button>
            </header>
            <p>{job.about}</p>
            <p className="hint">Polecenie otworzy się w nowym zadaniu. Możesz je poprawić, zanim wyślesz.</p>
            <details><summary>Polecenie</summary><pre className="instruction">{job.prompt}</pre></details>
          </article>
        )}
      </div>
    </div>
  );
}

const weekdays = ["Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd"];
const moment = (iso: string) => new Date(iso).toLocaleString("pl-PL", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** Every change is saved at once; a schedule that names no day waits until one is picked. */
function ScheduleForm({ task, onSaved }: { task: Automation; onSaved: () => void }) {
  const { data: repos, error: unread } = useVisit<Repository[]>(true, async () => (await call("repositories.list", {})).filter((r) => r.disconnectedAt === null));
  const [draft, setDraft] = useState<Schedule | null>(task.schedule);
  const [monthDays, setMonthDays] = useState(task.schedule?.repeat === "month" ? task.schedule.days.join(", ") : "");
  const [error, setError] = useState<string | null>(null);
  // The vaults are the usual place: these tasks read and write notes, not code.
  const place = repos?.find((r) => r.localPath?.endsWith("/Vaults"))?.id ?? repos?.[0]?.id;
  const now = draft ?? (place ? { enabled: false, time: "08:00", repeat: "daily" as const, days: [], repositoryId: place } : null);
  if (!now) return <p className="hint">{unread ?? (repos ? "Żeby ustawić godzinę, podłącz najpierw repozytorium w Ustawieniach: tam zadanie będzie pracować." : "Czytam harmonogram…")}</p>;
  const complete = (s: Schedule) => /^\d\d:\d\d$/.test(s.time) && (s.repeat === "daily" || s.days.length > 0);
  const change = (part: Partial<Schedule>) => {
    const next = { ...now, ...part };
    setDraft(next);
    if (complete(next)) void call("automations.schedule", { id: task.id, schedule: next }).then(() => { setError(null); onSaved(); }, (e) => setError(errorText(e)));
  };
  const flip = (d: number) => change({ days: now.days.includes(d) ? now.days.filter((x) => x !== d) : [...now.days, d].sort((a, b) => a - b) });
  return (
    <section className="schedule" aria-label="Harmonogram">
      <label className="wf-switch"><input type="checkbox" role="switch" checked={now.enabled} onChange={(event) => change({ enabled: event.target.checked })} />Uruchamiaj o stałej porze</label>
      <div className="schedule-when">
        <label>Godzina<input type="time" required value={now.time} onChange={(event) => change({ time: event.target.value })} /></label>
        <label>Powtarzaj
          <select value={now.repeat} onChange={(event) => { setMonthDays(""); change({ repeat: event.target.value as Schedule["repeat"], days: [] }); }}>
            <option value="daily">Codziennie</option><option value="week">W wybrane dni tygodnia</option><option value="month">W wybrane dni miesiąca</option>
          </select>
        </label>
        {now.repeat === "month" && (
          <label>Dni miesiąca
            <input inputMode="numeric" placeholder="1, 15" value={monthDays} onChange={(event) => {
              setMonthDays(event.target.value);
              change({ days: [...new Set(event.target.value.split(/[^\d]+/).filter(Boolean).map(Number).filter((d) => d >= 1 && d <= 31))].sort((a, b) => a - b) });
            }} />
          </label>
        )}
        <label>Pracuje w
          <select value={now.repositoryId} onChange={(event) => change({ repositoryId: event.target.value })}>{repos?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        </label>
      </div>
      {now.repeat === "week" && (
        <div className="schedule-days" role="group" aria-label="Dni tygodnia">
          {weekdays.map((name, i) => <button key={name} type="button" className="toggle" aria-pressed={now.days.includes(i + 1)} onClick={() => flip(i + 1)}>{name}</button>)}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {task.failure && <p className="error">Ostatnie uruchomienie się nie udało: {task.failure}</p>}
      <p className="hint">
        {!complete(now) ? "Wybierz dni, żeby zapisać harmonogram. "
          : now.enabled ? (task.nextAt ? `Następne uruchomienie: ${moment(task.nextAt)}. ` : "")
          : "Wyłączone: zadanie samo się nie uruchomi. "}
        {task.lastAt && `Ostatnio: ${moment(task.lastAt)}. `}
        Command Center uruchamia zadanie, gdy jest otwarty; pominięty termin nadrabia raz po otwarciu. Praca trafia do zakładki Praca i pyta o zgody jak każda inna.
      </p>
    </section>
  );
}

function Instruction({ task, onSaved }: { task: Automation; onSaved: () => void }) {
  const [text, setText] = useState(task.prompt);
  const [error, setError] = useState<string | null>(null);
  const save = () => call("automations.save", { id: task.id, prompt: text }).then(() => { setError(null); onSaved(); }, (e) => setError(errorText(e)));
  return (
    <details>
      <summary>Instrukcja</summary>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <textarea aria-label="Instrukcja zadania" rows={12} value={text} onChange={(event) => setText(event.target.value)} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="buttons">
          <button type="submit" className="primary" disabled={text.trim() === "" || text.trim() === task.prompt}>Zapisz instrukcję</button>
          <button type="button" className="link" disabled={text === task.prompt} onClick={() => setText(task.prompt)}>Cofnij zmiany</button>
        </div>
      </form>
    </details>
  );
}

/** What the morning task wrote, the newest first. */
function BriefingArchive() {
  const { data, error } = useVisit<NoteRef[]>(true, async () =>
    (await call("notes.search", { query: "", vault: "Poranny briefing", limit: 500 })).filter((n) => n.path.startsWith(briefings)).sort((a, b) => b.title.localeCompare(a.title)));
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const path = picked ?? data?.[0]?.path ?? null;
  useEffect(() => { if (path) call("notes.read", { path }).then(setNote, (e) => setFailure(errorText(e))); }, [path]);
  const label = (title: string) => (/^\d{4}-\d{2}-\d{2}$/.test(title) ? day(title) : title);
  return (
    <section className="archive">
      <header>
        <h2>Zapisane briefingi</h2>
        {data && data.length > 0 && <select aria-label="Dzień" value={path ?? ""} onChange={(event) => setPicked(event.target.value)}>{data.map((n) => <option key={n.path} value={n.path}>{label(n.title)}</option>)}</select>}
      </header>
      {(error ?? failure) && <p className="error">{error ?? failure}</p>}
      {path && note ? <RichText text={note.text} /> : <p className="hint">{data ? "Nie ma jeszcze zapisanych briefingów." : "Czytam archiwum…"}</p>}
    </section>
  );
}
