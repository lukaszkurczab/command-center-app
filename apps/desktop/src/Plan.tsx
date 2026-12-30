import { locale, type Agenda, type Note, type PlanStatus, planStatuses, tr } from "@command-center/contracts";
import { Fragment, useEffect, useState } from "react";
import { call } from "./api.ts";
import { useVisit } from "./Areas.tsx";
import { type Ask, Calendar, CalendarSettings, DayStrip, hhmm, hoursOn, useCalendar, useReminders } from "./Calendar.tsx";
import { addDays, iso } from "./calendar-layout.ts";
import { RichText } from "./Diagram.tsx";
import { Icon } from "./Icons.tsx";
import { useNow } from "./metrics.ts";
import { NoteEditor } from "./NoteEditor.tsx";
import { planLead, type PlanLead, unasked, unseen, upcoming } from "./plan-lead.ts";
import { Tasks } from "./Tasks.tsx";
import { errorText } from "./texts.ts";
import { ErrorLine, IconButton, type Mood, Screen, Section, useAction } from "./ui.tsx";

const statusText: Record<PlanStatus, string> = { aktywny: tr("Aktywne", "Active"), odroczony: tr("Odroczone", "Postponed"), zakonczony: tr("Zakończone", "Finished") };
const statusOne: Record<PlanStatus, string> = { aktywny: tr("Aktywny", "Active"), odroczony: tr("Odroczony", "Postponed"), zakonczony: tr("Zakończony", "Finished") };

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
        <button type="button" className="link" aria-expanded={open} onClick={() => { if (!open) void load(); setOpen(!open); setEditing(false); }}><Icon name="unfold" />{plan.title}</button>
        {plan.updated && <small>{tr("zmienione ", "changed ")}{plan.updated}</small>}
        <select aria-label={tr(`Status planu ${plan.title}`, `Status of the plan ${plan.title}`)} value={plan.status} onChange={(e) => void move(e.target.value as PlanStatus)}>
          {planStatuses.map((s) => <option key={s} value={s}>{statusOne[s]}</option>)}
        </select>
        <IconButton icon="edit" label={tr(`Edytuj plan ${plan.title}`, `Edit the plan ${plan.title}`)} title={tr("Edytuj", "Edit")} onClick={() => { setOpen(true); setEditing(true); }} />
      </div>
      {error && <p className="error">{error}</p>}
      {open && (editing
        ? <NoteEditor path={plan.path} onSaved={() => { setEditing(false); void load(); onChanged(); }} onClose={() => { setEditing(false); void load(); }} />
        : note && <RichText text={note.text} />)}
    </div>
  );
}

const moodOf: Record<PlanLead["kind"], Mood> = { reminder: "wait", due: "wait", now: "live", next: "calm", day: "calm", free: "calm" };
const kindOf = {
  reminder: { icon: "bell", text: tr("Przypomnienie", "Reminder"), tone: "wait" },
  due: { icon: "tag", text: tr("Termin", "Due"), tone: "wait" },
  now: { icon: "plan", text: tr("Teraz", "Now"), tone: "info" },
  next: { icon: "plan", text: tr("Następne", "Next"), tone: undefined },
  day: { icon: "plan", text: tr("Cały dzień", "All day"), tone: undefined },
  free: { icon: "check", text: tr("Wolne", "Free"), tone: undefined },
} as const;
const count = (minutes: number) => (minutes < 60 ? tr(`${minutes} min`, `${minutes} min`) : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`);
const dayText = (date: Date) => date.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });

export function PlanView({ visible, block, onDelegate }: { visible: boolean; block: { title: string } | null; onDelegate: (prompt: string) => void }) {
  const { data, error, reload } = useVisit<Agenda>(visible, () => call("notes.agenda", {}));
  const [status, setStatus] = useState<PlanStatus>("aktywny");
  const [tab, setTab] = useState<"calendar" | "lists">("calendar");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [limit, setLimit] = useState(8);
  useEffect(() => { if (visible) void call("settings.get", {}).then((s) => setLimit(s.dayLimitHours), () => {}); }, [visible]);
  const now = useNow();
  const today = addDays(new Date(now), 0); // follows the clock, as the app stays open over midnight
  // What leads the screen is read from today on, whatever week the calendar shows.
  const { data: ahead, error: unread, load } = useCalendar(visible, today.getTime(), addDays(today, 8).getTime());
  const reminders = useReminders(visible);
  const { busy, error: failed, run } = useAction();

  const byDue = (a: { due: string | null }, b: { due: string | null }) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
  const active = (data?.sections ?? []).filter((s) => s.status === "aktywny").flatMap((s) => s.tasks).sort(byDue);
  const deadlines = active.filter((t) => t.due).map((t) => ({ date: t.due!, text: t.text.replaceAll("*", "") }));
  const plans = data?.plans.filter((p) => p.status === status) ?? [];
  const tasks = (data?.sections ?? []).filter((s) => s.status === status).flatMap((s) => s.tasks).sort(byDue);
  const show = (next: Ask) => { setAsk(next); setTab("calendar"); };
  useEffect(() => { if (block) show(block); }, [block]);
  const done = (id: string) => void run(() => call("calendar.setReminderDone", { id, done: true }));

  const lead = ahead && planLead(ahead, reminders, deadlines, now);
  // Only a calendar and tasks that were read can say the week is free.
  const notFree = unread ? tr("Nie udało się odczytać kalendarza.", "The calendar could not be read.") : (ahead && unseen(ahead.state)) ?? (data ? null : error ? tr("Nie udało się odczytać zadań.", "The tasks could not be read.") : tr("Czytam zadania…", "Loading tasks…"));
  const after = ahead && lead && upcoming(ahead, now).find((e) => e.startAt > now && !("item" in lead && lead.item === e) && e.startAt < addDays(today, 1).getTime());
  const rung = reminders.filter((r) => r.startAt <= now).length;
  const week = iso(addDays(today, 7));
  const soon = deadlines.filter((d) => d.date <= week).length;
  const hours = hoursOn(ahead, today);
  // With nothing planned, connecting the calendar is what fills the screen, so it stands in front.
  const connect = ahead && lead?.kind === "free" && ahead.state.access !== "granted" && !unasked(ahead.state);
  return (
    <Screen mood={lead ? moodOf[lead.kind] : "calm"} scene={<Daybreak />}>
      <header className="screen-head">
        <h1>{tr("Plan", "Plan")}</h1>
        <p className="date">{today.toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}</p>
        <div className="switch" role="radiogroup" aria-label={tr("Widok", "View")}>
          <button type="button" role="radio" aria-checked={tab === "calendar"} onClick={() => { setAsk(null); setTab("calendar"); }}><Icon name="plan" />{tr("Kalendarz", "Calendar")}</button>
          <button type="button" role="radio" aria-checked={tab === "lists"} onClick={() => setTab("lists")}><Icon name="list" />{tr("Zadania i plany", "Tasks and plans")}</button>
        </div>
      </header>
      <div className="hero">
        <div className="lead" role="region" aria-label={tr("Najważniejsze", "Most important")}>
          {lead && !(lead.kind === "free" && notFree) ? <Lead lead={lead} now={now} busy={busy} onOpen={show} onDone={done} /> : <p className="headline">{notFree ?? tr("Czytam kalendarz…", "Reading the calendar…")}</p>}
          {/* The calendar below says it for itself; here the lead would silently be an old one. */}
          <ErrorLine text={failed ?? (ahead && tab === "lists" ? unread : null)} />
        </div>
        {connect ? <div className="connect"><CalendarSettings state={ahead.state} onChanged={load} /></div> : ahead && (
          <section className="lift" aria-label={tr("Dzisiejszy dzień", "Today")}>
            <header><h2>{tr("Dziś", "Today")}</h2><span className="hint" data-high={hours > limit ? "" : undefined}>{hours.toLocaleString(locale(), { maximumFractionDigits: 1 })} {tr("z", "of")} {limit} h</span></header>
            <DayStrip entries={[...ahead.blocks, ...ahead.events].filter((e) => e.startAt < addDays(today, 1).getTime())} day={today} now={now} />
            <dl className="gauges">
              {after && <div title={after.title}><dt><Icon name="plan" /><span>{after.title}</span></dt><dd>{hhmm(after.startAt)}</dd></div>}
              <div data-tone={rung > 0 ? "wait" : undefined}><dt><Icon name="bell" />{tr("Przypomnienia", "Reminders")}</dt><dd data-zero={rung === 0 ? "" : undefined}>{rung}</dd></div>
              <div><dt><Icon name="tag" />{tr("Terminy w 7 dni", "Due in 7 days")}</dt><dd data-zero={soon === 0 ? "" : undefined}>{data ? soon : "—"}</dd></div>
            </dl>
          </section>
        )}
      </div>
      <ErrorLine text={error} />
      {tab === "calendar" ? <>
        <Calendar visible={visible} deadlines={deadlines} reminders={reminders} limit={limit} ask={ask} calm={lead?.kind !== "reminder"} />
        <div className="project-cards">
          <div>{active.length > 0 && <Section title={tr("Najważniejsze zadania", "Most important tasks")}><Tasks tasks={active} limit={8} onChanged={reload} onDelegate={onDelegate} onBlock={(title) => show({ title })} /></Section>}</div>
          <div>
            {reminders.length > 0 && (
              <Section title={tr("Przypomnienia", "Reminders")}>
                <ul className="plain bells">
                  {reminders.map((r) => (
                    <li key={r.id} data-tone={r.startAt <= now ? "wait" : undefined}>
                      <Icon name="bell" />
                      <button type="button" className="link" title={r.title} onClick={() => show({ block: r })}>{r.title}</button>
                      <IconButton icon="check" label={tr(`Zrobione: ${r.title}`, `Done: ${r.title}`)} title={tr("Zrobione", "Done")} disabled={busy} onClick={() => done(r.id)} />
                      <small>{dayText(new Date(r.startAt))}, {hhmm(r.startAt)}{r.startAt <= now ? tr(", minęło", ", overdue") : ""}{r.published ? tr(", także w kalendarzu", ", also in the calendar") : ""}</small>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {ahead && !connect && <CalendarSettings state={ahead.state} onChanged={load} />}
          </div>
        </div>
      </> : <>
        <div className="switch" role="radiogroup" aria-label={tr("Status", "Status")}>
          {planStatuses.map((s) => <button key={s} type="button" role="radio" aria-checked={s === status} onClick={() => setStatus(s)}>{statusText[s]}</button>)}
        </div>
        {tasks.length > 0 && <Section title={tr("Zadania", "Tasks")}><Tasks tasks={tasks} limit={8} onChanged={reload} onDelegate={onDelegate} onBlock={(title) => show({ title })} /></Section>}
        {plans.length > 0 && <Section title={tr("Plany", "Plans")}>{plans.map((p) => <PlanCard key={p.path} plan={p} onChanged={reload} />)}</Section>}
        {data && tasks.length + plans.length === 0 && <p className="hint">{tr("Nic tu nie ma.", "Nothing here.")}</p>}
      </>}
    </Screen>
  );
}

function Lead({ lead, now, busy, onOpen, onDone }: { lead: PlanLead; now: number; busy: boolean; onOpen: (ask: Ask) => void; onDone: (id: string) => void }) {
  const kind = kindOf[lead.kind];
  const item = "item" in lead ? lead.item : null;
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const sameDay = item && iso(new Date(item.startAt)) === iso(new Date(now));
  const title = lead.kind === "due" ? lead.deadline.text : lead.kind === "day" ? lead.event.title : item ? item.title : tr("Nic nie zaplanowano na najbliższy tydzień.", "Nothing is planned for the coming week.");
  const left = item && minutes(item.endAt - now);
  return (
    <>
      <div className="lead-kind">
        <span className="chip" data-tone={kind.tone}><Icon name={kind.icon} />{kind.text}</span>
        {lead.kind === "due" && <span>{dayText(new Date(`${lead.deadline.date}T12:00:00`))}</span>}
        {lead.kind === "day" && <span>{lead.event.startDate! <= iso(new Date(now)) ? tr("dziś", "today") : dayText(new Date(`${lead.event.startDate}T12:00:00`))}</span>}
        {item && <span>{sameDay ? "" : `${dayText(new Date(item.startAt))}, `}{hhmm(item.startAt)}{lead.kind !== "reminder" && !("reminder" in item && item.reminder) && `–${hhmm(item.endAt)}`}</span>}
        {lead.kind === "next" && sameDay && <strong>{tr("za ", "in ")}{count(minutes(item!.startAt - now))}</strong>}
        {lead.kind === "now" && (
          <>
            <span className="meter" aria-hidden="true"><span style={{ width: `${(100 * (now - item!.startAt)) / (item!.endAt - item!.startAt)}%` }} /></span>
            <strong>{tr("zostało ", "time left: ")}{count(left!)}</strong>
          </>
        )}
      </div>
      <p className="headline" title={title}>{title}</p>
      {(lead.kind === "due" || (item && "id" in item)) && (
        <div className="buttons">
          {lead.kind === "reminder" && <button type="button" className="primary" disabled={busy} onClick={() => onDone(lead.item.id)}><Icon name="check" />{tr("Zrobione", "Done")}</button>}
          {lead.kind === "due" && <button type="button" onClick={() => onOpen({ title: lead.deadline.text.slice(0, 200) })}>{tr("Zaplanuj", "Schedule")}</button>}
          {item && "id" in item && <button type="button" onClick={() => onOpen({ block: item })}>{tr("Otwórz", "Open")}</button>}
        </div>
      )}
    </>
  );
}

/** Banks of cloud with the day coming up behind them, from the far soft one to the near one. */
const banks = [
  { shape: "M840 330 C860 262 930 236 990 256 C1010 168 1120 132 1190 186 C1230 92 1370 78 1430 156 C1490 104 1590 112 1660 170 V400 H840 Z", light: 0.5, blur: 14 },
  { shape: "M700 410 C740 340 820 322 880 344 C920 268 1030 258 1080 312 C1140 236 1270 238 1310 304 C1380 246 1480 250 1520 306 C1570 280 1620 284 1660 306 V470 H700 Z", light: 0.44, blur: 10 },
  { shape: "M560 480 C620 418 710 404 780 424 C840 362 950 366 990 410 C1070 356 1190 364 1230 414 C1310 372 1420 376 1460 418 C1530 394 1610 398 1660 418 V560 H560 Z", light: 0.4, blur: 8 },
];
function Daybreak() {
  return (
    <>
      <defs>
        <radialGradient id="day-light" cx="1400" cy="120" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.6" /><stop offset="0.4" stopColor="currentColor" stopOpacity="0.18" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {banks.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`day-${i}`} x1="0" y1={90 + i * 144} x2="0" y2={270 + i * 124} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <filter id={`day-blur-${i}`}><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#day-light)" />
      {banks.map(({ shape, blur }, i) => (
        <g key={blur} filter={`url(#day-blur-${i})`}>
          <path d={shape} fill="#0a1230" fillOpacity="0.4" />
          <path d={shape} fill={`url(#day-${i})`} />
        </g>
      ))}
    </>
  );
}
